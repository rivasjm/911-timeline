#!/usr/bin/env python3
"""
Build the browser-ready data for the static 911-timeline web app.

Reads:
  data/timeline_data.json
  data/event_dates.json
  data/img/*

Writes (default: web/data):
  index.json          Lightweight per-event index (metadata, tags, excerpt)
  shards/N*.json      Full bodies, references and image details (on demand)
  search-index.json   Full-text inverted index (title + body, prefix-searchable)
  indices.json        Inverted indices: entity/category/timeline/domain -> events
  stats.json          Aggregated statistics
  manifest.json       Build metadata & output summary
  img/*               Copy of the images that exist on disk (optional)

No third-party Python package is required (Python 3.9+ stdlib only). The
original images are already web-sized, so they are copied as-is at build time
instead of being duplicated in git.

Usage:
  python3 data/build_web_data.py
  python3 data/build_web_data.py --out web/data --no-images
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import shutil
import subprocess
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from datetime import datetime, timezone
from typing import Dict, Iterable, List, Optional, Tuple
from urllib.parse import urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_DIR = os.path.dirname(BASE_DIR)
INPUT_DATA = os.path.join(BASE_DIR, "timeline_data.json")
INPUT_DATES = os.path.join(BASE_DIR, "event_dates.json")
IMG_DIR = os.path.join(BASE_DIR, "img")
DEFAULT_OUT = os.path.join(REPO_DIR, "web", "data")

PRECISIONS = ["day", "month", "year", "decade"]
RELATIONS = ["exact", "between", "before", "after", "circa"]
PRECISION_ID = {v: i for i, v in enumerate(PRECISIONS)}
RELATION_ID = {v: i for i, v in enumerate(RELATIONS)}

SHARD_MAX_EVENTS = 300
EXCERPT_CHARS = 190
TOKEN_RE = re.compile(r"[a-z0-9]+")
URL_RE = re.compile(r"https?://[^\s<>\"']+")
ARCHIVE_ORIGINAL_RE = re.compile(r"https?://.+$")


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------

def tokenize(text: str) -> List[str]:
    """Lowercase, strip accents, split into alphanumeric tokens."""
    if not text:
        return []
    s = unicodedata.normalize("NFKD", text.lower())
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    return [t for t in TOKEN_RE.findall(s) if len(t) >= 2 or t.isdigit()]


def clean_ws(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip()


def excerpt_of(body: str, limit: int = EXCERPT_CHARS) -> str:
    text = clean_ws(body)
    if len(text) <= limit:
        return text
    cut = text[:limit]
    sp = cut.rfind(" ")
    if sp > limit * 0.6:
        cut = cut[:sp]
    cut = cut.rstrip(" ,.;:-")
    return cut + "…"


def pad_start(value: str) -> str:
    value = (value or "").strip()
    if len(value) == 4:
        return value + "-01-01"
    if len(value) == 7:
        return value + "-01"
    return value or "9999-12-31"


def pad_end(value: str) -> str:
    value = (value or "").strip()
    if len(value) == 4:
        return value + "-12-31"
    if len(value) == 7:
        y, m = int(value[:4]), int(value[5:7])
        if not 1 <= m <= 12:
            return value + "-28"
        if m == 2:
            leap = (y % 4 == 0 and y % 100 != 0) or y % 400 == 0
            d = 29 if leap else 28
        elif m in (4, 6, 9, 11):
            d = 30
        else:
            d = 31
        return f"{value}-{d:02d}"
    return value or "9999-12-31"


def original_domain(ref: str) -> Optional[str]:
    """Extract the original source domain from a reference string.

    Most references are Wayback Machine URLs; nested archive URLs are
    unwrapped until the underlying source host is found.
    """
    m = URL_RE.search(ref or "")
    if not m:
        return None
    url = m.group(0).rstrip(".,;)")
    for _ in range(6):
        try:
            parsed = urlparse(url)
        except Exception:
            return None
        host = (parsed.hostname or "").lower()
        if host.endswith("web.archive.org") or host == "archive.org":
            m2 = ARCHIVE_ORIGINAL_RE.search(parsed.path)
            if not m2:
                break
            url = m2.group(0)
            # Some scraped archive URLs have the typo "hhttp://".
            url = re.sub(r"^hhttp://", "http://", url)
            continue
        if host:
            host = host.removeprefix("www.")
            return host
        break
    try:
        host = (urlparse(url).hostname or "").lower().removeprefix("www.")
        return host or None
    except Exception:
        return None


def varint_bytes(values: Iterable[int]) -> bytes:
    """Delta-encoded unsigned varints for sorted event indices."""
    out = bytearray()
    prev = 0
    for value in values:
        delta = value - prev
        prev = value
        while delta >= 0x80:
            out.append((delta & 0x7F) | 0x80)
            delta >>= 7
        out.append(delta)
    return bytes(out)


def b64_varint(values: Iterable[int]) -> str:
    return base64.b64encode(varint_bytes(values)).decode("ascii")


def write_json(path: str, data, pretty: bool = False) -> int:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if pretty:
        text = json.dumps(data, ensure_ascii=False, indent=1)
    else:
        text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)
    return len(text.encode("utf-8"))


# --------------------------------------------------------------------------
# Images
# --------------------------------------------------------------------------

def build_images(out_data_dir: str, image_files: List[str]) -> Tuple[int, int]:
    """Copy the referenced images that exist on disk into the web build.

    The source images are already web-sized (median ~25 KB, max ~190 KB), so
    copying them as-is is cheaper and better than upscaling/re-encoding them.
    Returns (copied_count, missing_count).
    """
    img_out = os.path.join(out_data_dir, "img")
    os.makedirs(img_out, exist_ok=True)
    copied = 0
    missing = 0
    for name in image_files:
        src = os.path.join(IMG_DIR, name)
        if not os.path.isfile(src):
            missing += 1
            continue
        dst = os.path.join(img_out, name)
        if os.path.isfile(dst) and os.path.getsize(dst) == os.path.getsize(src):
            copied += 1
            continue
        shutil.copy2(src, dst)
        copied += 1
    return copied, missing


# --------------------------------------------------------------------------
# Main build
# --------------------------------------------------------------------------

def build(out_dir: str, make_images: bool = True) -> None:
    t0 = time.time()
    print("Loading source data…")
    with open(INPUT_DATA, "r", encoding="utf-8") as fh:
        timeline = json.load(fh)
    with open(INPUT_DATES, "r", encoding="utf-8") as fh:
        dates = json.load(fh)

    if not isinstance(timeline, list) or not timeline:
        raise SystemExit("timeline_data.json is empty or invalid")
    if not isinstance(dates, dict):
        raise SystemExit("event_dates.json is invalid")

    # Validate ids and dates.
    ids = [e["id"] for e in timeline]
    if len(ids) != len(set(ids)):
        dup = [k for k, v in Counter(ids).items() if v > 1][:5]
        raise SystemExit(f"Duplicate event ids in timeline_data.json: {dup}")
    missing_dates = [i for i in ids if i not in dates]
    if missing_dates:
        raise SystemExit(f"{len(missing_dates)} events have no date: {missing_dates[:5]}")

    # ------------------------------------------------------------------
    # Extract tags, domains and image references.
    # ------------------------------------------------------------------
    entity_counter: Counter = Counter()
    category_counter: Counter = Counter()
    timeline_counter: Counter = Counter()
    domain_counter: Counter = Counter()
    domain_event_counter: Counter = Counter()

    per_event = []
    for src_idx, event in enumerate(timeline):
        d = dates[event["id"]]
        entity_tags = sorted(set(t for t in event.get("entity_tags", []) if t))
        category_tags = sorted(set(t for t in event.get("category_tags", []) if t))
        timeline_tags = sorted(set(t for t in event.get("timeline_tags", []) if t))
        entity_counter.update(entity_tags)
        category_counter.update(category_tags)
        timeline_counter.update(timeline_tags)

        refs = event.get("references", []) or []
        ref_domains = []
        for ref in refs:
            dom = original_domain(ref)
            if dom:
                domain_counter[dom] += 1
                ref_domains.append(dom)
        unique_domains = sorted(set(ref_domains))
        domain_event_counter.update(unique_domains)

        image = event.get("image")
        img_file = None
        img_ok = False
        if isinstance(image, dict) and image.get("src"):
            img_file = os.path.basename(image["src"])
            img_ok = os.path.isfile(os.path.join(IMG_DIR, img_file))

        per_event.append(
            {
                "event": event,
                "date": d,
                "src_idx": src_idx,
                "entity_tags": entity_tags,
                "category_tags": category_tags,
                "timeline_tags": timeline_tags,
                "domains": unique_domains,
                "refs": refs,
                "img_file": img_file,
                "img_ok": img_ok,
            }
        )

    # Sort reference tags: frequency desc then alphabetical, but the index
    # itself is alphabetical so ids are stable and easy to inspect.
    entities = sorted(entity_counter)
    categories = sorted(category_counter)
    timelines = sorted(timeline_counter)
    domains = sorted(domain_counter)
    entity_id = {v: i for i, v in enumerate(entities)}
    category_id = {v: i for i, v in enumerate(categories)}
    timeline_id = {v: i for i, v in enumerate(timelines)}
    domain_id = {v: i for i, v in enumerate(domains)}

    # ------------------------------------------------------------------
    # Chronological ordering.
    # ------------------------------------------------------------------
    per_event.sort(
        key=lambda x: (
            str(x["date"].get("date_start") or "9999"),
            str(x["date"].get("time_start") or "99:99:99"),
            str(x["date"].get("date_end") or "9999"),
            x["src_idx"],
        )
    )

    # ------------------------------------------------------------------
    # Event index arrays + shards.
    # ------------------------------------------------------------------
    events_index = []
    shard_payloads: List[Dict[str, dict]] = []
    current_shard: Dict[str, dict] = {}
    shard_no = 0

    reverse_entities = [[] for _ in entities]
    reverse_categories = [[] for _ in categories]
    reverse_timelines = [[] for _ in timelines]
    reverse_domains = [[] for _ in domains]

    precision_counts = Counter()
    relation_counts = Counter()
    year_counts = Counter()
    month_counts = Counter()
    year_month_counts: Dict[str, Counter] = defaultdict(Counter)
    tokens_per_doc: List[List[str]] = []
    token_df: Counter = Counter()

    image_files = set()
    with_image = 0
    with_image_ok = 0
    with_time = 0
    inferred_count = 0
    reference_total = 0
    with_references = 0
    body_chars = 0

    for idx, item in enumerate(per_event):
        event = item["event"]
        d = item["date"]
        eid = event["id"]
        start_raw = str(d.get("date_start") or "")
        end_raw = str(d.get("date_end") or start_raw)
        precision = d.get("date_precision") or "day"
        relation = d.get("date_relation") or "exact"
        if precision not in PRECISION_ID:
            precision = "day"
        if relation not in RELATION_ID:
            relation = "exact"

        # Normalize the comparison keys to the declared precision so that
        # partial dates (year/month) do not get pinned to an arbitrary day.
        if precision == "day":
            start_key = pad_start(start_raw)
            end_key = pad_end(end_raw) if end_raw else start_key
        elif precision == "month":
            start_key = pad_start(start_raw)
            end_key = pad_end(end_raw) if end_raw else pad_end(start_key[:7])
        else:  # year or decade: only the year is meaningful
            start_year = (start_raw[:4] if len(start_raw) >= 4 else "0000")
            end_year = (end_raw[:4] if len(end_raw) >= 4 else start_year)
            start_key = f"{start_year}-01-01"
            end_key = f"{end_year}-12-31"
        if end_key < start_key:
            end_key = start_key

        p_idx = PRECISION_ID[precision]
        r_idx = RELATION_ID[relation]
        precision_counts[precision] += 1
        relation_counts[relation] += 1
        year = start_key[:4]
        year_counts[year] += 1
        # Only day/month precision events have a meaningful calendar month;
        # year/decade events are kept at year level and not assigned to January.
        if p_idx <= 1:
            month = start_key[:7]
            month_counts[month] += 1
            year_month_counts[year][month] += 1

        body = clean_ws(event.get("body") or "")
        title = clean_ws(event.get("title") or "")
        excerpt = excerpt_of(body)
        body_chars += len(body)

        refs = item["refs"]
        reference_total += len(refs)
        if refs:
            with_references += 1

        time_start = d.get("time_start") or None
        if time_start:
            with_time += 1
        if d.get("date_inferred"):
            inferred_count += 1

        img_file = item["img_file"]
        img_ok = item["img_ok"]
        if img_file:
            with_image += 1
            if img_ok:
                with_image_ok += 1
                image_files.add(img_file)

        ent_ids = sorted(entity_id[t] for t in item["entity_tags"])
        cat_ids = sorted(category_id[t] for t in item["category_tags"])
        tl_ids = sorted(timeline_id[t] for t in item["timeline_tags"])
        dom_ids = sorted(domain_id[t] for t in item["domains"])
        for i in ent_ids:
            reverse_entities[i].append(idx)
        for i in cat_ids:
            reverse_categories[i].append(idx)
        for i in tl_ids:
            reverse_timelines[i].append(idx)
        for i in dom_ids:
            reverse_domains[i].append(idx)

        # Shard packing: consecutive chronological events.
        if len(current_shard) >= SHARD_MAX_EVENTS:
            shard_payloads.append(current_shard)
            current_shard = {}
            shard_no += 1
        image_payload = None
        if isinstance(event.get("image"), dict) and img_file:
            image_payload = {
                "src": img_file,
                "alt": clean_ws(event["image"].get("alt") or ""),
                "caption": clean_ws(event["image"].get("caption") or ""),
                "ok": bool(img_ok),
            }
        current_shard[eid] = {
            "body": body,
            "references": refs,
            "image": image_payload,
        }

        row = [
            eid,
            title,
            start_key,
            end_key,
            p_idx,
            r_idx,
            time_start,
            str(d.get("date_text") or ""),
            round(float(d.get("date_confidence") or 0), 2),
            1 if d.get("date_inferred") else 0,
            excerpt,
            img_file,
            1 if img_ok else 0,
            ent_ids,
            cat_ids,
            tl_ids,
            dom_ids,
            shard_no,
        ]
        events_index.append(row)

        # Full-text tokens for title + body.
        doc_tokens = tokenize(title + " " + body)
        tokens_per_doc.append(doc_tokens)
        token_df.update(set(doc_tokens))

    if current_shard:
        shard_payloads.append(current_shard)
    num_shards = len(shard_payloads)

    # ------------------------------------------------------------------
    # Write output directories.
    # ------------------------------------------------------------------
    if os.path.isdir(out_dir):
        # Remove generated subdirectories so old shards don't linger.
        for sub in ("shards",):
            p = os.path.join(out_dir, sub)
            if os.path.isdir(p):
                shutil.rmtree(p)
    os.makedirs(os.path.join(out_dir, "shards"), exist_ok=True)

    for i, payload in enumerate(shard_payloads):
        write_json(os.path.join(out_dir, "shards", f"{i}.json"), payload)
    print(f"  wrote {num_shards} shards")

    # ------------------------------------------------------------------
    # Search index (sorted vocabulary + base64 delta-varint postings).
    # ------------------------------------------------------------------
    print("Building full-text index…")
    postings: Dict[str, List[int]] = defaultdict(list)
    for idx, doc_tokens in enumerate(tokens_per_doc):
        for term in set(doc_tokens):
            postings[term].append(idx)
    terms = sorted(postings)
    encoded_postings = [b64_varint(postings[t]) for t in terms]
    search_payload = {
        "version": 1,
        "docs": len(events_index),
        "terms": terms,
        "postings": encoded_postings,
    }
    search_size = write_json(os.path.join(out_dir, "search-index.json"), search_payload)
    print(f"  {len(terms)} terms ({search_size/1024/1024:.2f} MB)")

    # ------------------------------------------------------------------
    # Images.
    # ------------------------------------------------------------------
    copied_images = 0
    missing_image_files = 0
    image_files_sorted = sorted(image_files)
    if make_images:
        print(f"Copying {len(image_files_sorted)} images…")
        copied_images, missing_image_files = build_images(out_dir, image_files_sorted)
        print(f"  copied {copied_images} images ({missing_image_files} missing)")

    # ------------------------------------------------------------------
    # Indices (tag -> event indices).
    # ------------------------------------------------------------------
    indices_payload = {
        "entities": reverse_entities,
        "categories": reverse_categories,
        "timelines": reverse_timelines,
        "domains": reverse_domains,
    }
    indices_size = write_json(os.path.join(out_dir, "indices.json"), indices_payload)
    print(f"  indices.json: {indices_size/1024:.0f} KB")

    # ------------------------------------------------------------------
    # Stats.
    # ------------------------------------------------------------------
    top_entities = sorted(entity_counter.items(), key=lambda kv: (-kv[1], kv[0]))
    top_categories = sorted(category_counter.items(), key=lambda kv: (-kv[1], kv[0]))
    top_timelines = sorted(timeline_counter.items(), key=lambda kv: (-kv[1], kv[0]))
    top_domains = sorted(domain_counter.items(), key=lambda kv: (-kv[1], kv[0]))

    stats_payload = {
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totals": {
            "events": len(events_index),
            "withImage": with_image,
            "withImageFile": with_image_ok,
            "withTime": with_time,
            "withReferences": with_references,
            "references": reference_total,
            "inferredDates": inferred_count,
            "bodyChars": body_chars,
            "entities": len(entities),
            "categories": len(categories),
            "timelines": len(timelines),
            "domains": len(domains),
        },
        "precision": [[p, precision_counts[p]] for p in PRECISIONS],
        "relation": [[r, relation_counts[r]] for r in RELATIONS],
        "years": [[y, year_counts[y]] for y in sorted(year_counts)],
        "months": [[m, month_counts[m]] for m in sorted(month_counts)],
        "monthsByYear": {
            y: [[m, c] for m, c in sorted(cnt.items())]
            for y, cnt in sorted(year_month_counts.items())
        },
        "topEntities": [[t, c] for t, c in top_entities[:60]],
        "topCategories": [[t, c] for t, c in top_categories[:60]],
        "topTimelines": [[t, c] for t, c in top_timelines],
        "topDomains": [[t, c] for t, c in top_domains[:40]],
        "domainEvents": [[t, domain_event_counter[t]] for t, _ in top_domains[:40]],
        "entityCount": len(entities),
        "categoryCount": len(categories),
        "timelineCount": len(timelines),
        "domainCount": len(domains),
    }
    stats_size = write_json(os.path.join(out_dir, "stats.json"), stats_payload)

    # ------------------------------------------------------------------
    # Main index.
    # ------------------------------------------------------------------
    index_payload = {
        "v": 1,
        "generated": stats_payload["generated"],
        "count": len(events_index),
        "shardSize": SHARD_MAX_EVENTS,
        "shards": [f"shards/{i}.json" for i in range(num_shards)],
        "imageBase": "img/",
        "precision": PRECISIONS,
        "relation": RELATIONS,
        "entities": entities,
        "categories": categories,
        "timelines": timelines,
        "domains": domains,
        "events": events_index,
    }
    index_size = write_json(os.path.join(out_dir, "index.json"), index_payload)

    manifest = {
        "generated": stats_payload["generated"],
        "events": len(events_index),
        "shards": num_shards,
        "imagesCopied": copied_images,
        "sizes": {
            "index": index_size,
            "searchIndex": search_size,
            "indices": indices_size,
            "stats": stats_size,
        },
        "missingImageFiles": sorted(
            {
                item["img_file"]
                for item in per_event
                if item["img_file"] and not item["img_ok"]
            }
        ),
    }
    write_json(os.path.join(out_dir, "manifest.json"), manifest, pretty=True)

    elapsed = time.time() - t0
    print("\nBuild summary:")
    print(f"  events: {len(events_index)}")
    print(f"  index.json: {index_size/1024/1024:.2f} MB")
    print(f"  search-index.json: {search_size/1024/1024:.2f} MB")
    print(f"  shards: {num_shards}")
    print(f"  images: {len(image_files_sorted)} referenced existing, {len(manifest['missingImageFiles'])} missing files")
    print(f"  done in {elapsed:.1f}s -> {out_dir}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default=DEFAULT_OUT, help="Output directory (default: web/data)")
    parser.add_argument("--no-images", action="store_true", help="Do not copy images into the web build")
    args = parser.parse_args()
    build(args.out, make_images=not args.no_images)


if __name__ == "__main__":
    main()
