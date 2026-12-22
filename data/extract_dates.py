#!/usr/bin/env python3
"""
Extract normalized dates from timeline entry titles (deterministic, no LLM).

Reads  data/timeline_data.json
Writes data/event_dates.json    (id -> date fields)
"""

import json
import os
import re
import calendar
from typing import Dict, Optional, Tuple

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
INPUT_FILE = os.path.join(BASE_DIR, "timeline_data.json")
OUTPUT_FILE = os.path.join(BASE_DIR, "event_dates.json")

MONTHS = {
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10, "november": 11,
    "december": 12,
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "jun": 6, "jul": 7, "aug": 8,
    "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}
MONTH_RE = "(?:" + "|".join(sorted(MONTHS, key=len, reverse=True)) + ")"
SEASONS = {"spring": 3, "summer": 6, "autumn": 9, "fall": 9, "winter": 12}
PRECISION_ORDER = {"decade": 0, "year": 1, "month": 2, "day": 3}
CONFIDENCE = {"day": 0.95, "month": 0.8, "year": 0.65, "decade": 0.4}

TIME_RE = re.compile(r"\b(\d{1,2})[:.](\d{2})\s*(a\.m\.|p\.m\.|am|pm)", re.I)
YEAR_RE = re.compile(r"\b((?:19|20)\d{2})\b")
TIME_PREFIX_RE = re.compile(r"\d{1,2}[:.]\d{2}")
TIME_QUALIFIER_RE = re.compile(r"\b(morning|afternoon|evening|noon|midday|night|a\.?m\.?|p\.?m\.?)\b", re.I)


def _month(name: str) -> int:
    return MONTHS[name.lower().rstrip(".")]


def strip_leading_time_prefix(text: str) -> str:
    """Drop a leading time-of-day qualifier that precedes the actual date.

    Examples:
      "(Between 5:45 a.m. and 5:53 a.m.) September 11, 2001"
      "(Early Morning) September 11, 2001"
      "8:38 a.m. and After September 11, 2001"
    """
    while True:
        m = re.match(r"^\(([^)]*)\)\s*", text)
        if not m:
            break
        inner = m.group(1)
        has_time = TIME_PREFIX_RE.search(inner) or TIME_QUALIFIER_RE.search(inner)
        has_date = re.search(r"\b(?:%s)\b|\b(?:19|20)\d{2}\b" % MONTH_RE, inner, re.I)
        if has_time and not has_date:
            text = text[m.end():]
        else:
            break
    date_m = re.search(r"\b(?:%s)\b|\b(?:19|20)\d{2}\b" % MONTH_RE, text, re.I)
    if date_m and date_m.start() > 0:
        prefix = text[:date_m.start()]
        if TIME_PREFIX_RE.search(prefix) or TIME_QUALIFIER_RE.search(prefix):
            text = text[date_m.start():]
    return text


def iso(year: int, month: Optional[int], day: Optional[int]) -> str:
    if month and day:
        return f"{year:04d}-{month:02d}-{day:02d}"
    if month:
        return f"{year:04d}-{month:02d}"
    return f"{year:04d}"


def end_iso(p: dict) -> str:
    """Return the inclusive end of a point's period (useful for range filters)."""
    if p["precision"] == "day":
        return iso(p["y"], p["m"], p["d"])
    if p["precision"] == "month" and p["m"]:
        return iso(p["y"], p["m"], calendar.monthrange(p["y"], p["m"])[1])
    if p["precision"] == "year":
        return iso(p["y"], 12, 31)
    if p["precision"] == "decade":
        return iso(p["y"] + 9, 12, 31)
    return iso(p["y"], p["m"], p["d"])


def point(year: int, month: Optional[int], day: Optional[int],
          precision: str, approx: bool = False) -> dict:
    return {"y": year, "m": month, "d": day, "precision": precision, "approx": approx}


def split_date_part(title: str) -> str:
    """Return the date portion of a title (before the ' description')."""
    if ": " in title:
        return title.split(": ", 1)[0].strip()
    return title.strip()


def clean_text(text: str) -> str:
    """Normalize the date expression: parens, dashes, leading times and day parts."""
    text = text.strip().replace("–", "-").replace("—", "-")
    text = re.sub(r"\b(%s)(\d)" % MONTH_RE, r"\1 \2", text, flags=re.I)
    text = re.sub(r"(\d{1,2})\.\s*(\d{4})\b", r"\1, \2", text)
    text = re.sub(r"\s+and\s+around\s*$", "", text, flags=re.I)
    text = strip_leading_time_prefix(text)
    text = re.sub(r"[()]", " ", text)
    text = TIME_RE.sub(" ", text)
    text = re.sub(r"^(?:early|late|mid)?[-\s]*(?:morning|afternoon|evening|noon|midday|night)\b[,\s]*",
                  "", text, flags=re.I)
    text = re.sub(r"\s+", " ", text)
    return text.strip(" ,.-:")


def apply_leading_relation(text: str) -> Tuple[str, str]:
    """Strip relation prefixes such as 'Shortly After' / 'Between' / 'From'."""
    low = text.lower()
    prefixes = [
        ("shortly after ", "after"),
        ("shortly before ", "before"),
        ("immediately after ", "after"),
        ("immediately before ", "before"),
        ("just after ", "after"),
        ("just before ", "before"),
        ("right after ", "after"),
        ("right before ", "before"),
        ("before before ", "before"),
        ("after after ", "after"),
        ("no later than ", "before"),
        ("between ", "between"),
        ("from ", "between"),
        ("after ", "after"),
        ("before ", "before"),
        ("around ", "circa"),
        ("about ", "circa"),
        ("circa ", "circa"),
    ]
    for prefix, relation in prefixes:
        if low.startswith(prefix):
            return relation, text[len(prefix):].strip(" ,.")
    return "exact", text


def apply_trailing_relation(text: str) -> Tuple[str, str]:
    """Strip suffixes such as 'and After', 'or Shortly Thereafter'."""
    m = re.search(r"\s+(?:and|or)\s+(?:shortly\s+)?"
                  r"(after|before|thereafter|afterwards?)\s*$", text, re.I)
    if not m:
        return "exact", text
    word = m.group(1).lower()
    relation = "before" if word == "before" else "after"
    return relation, text[:m.start()].strip(" ,.")


def normalize_qualifiers(text: str) -> str:
    """Collapse combined qualifiers like 'Early-Mid' and 'Mid- to Late-'."""
    text = re.sub(r"\bearly\s*-\s*mid\b", "mid", text, flags=re.I)
    text = re.sub(r"\bmid\s*-\s*(?:to\s*)?late\b", "late", text, flags=re.I)
    text = re.sub(r"\blate\s*-\s*mid\b", "mid", text, flags=re.I)
    text = re.sub(r"\s+", " ", text)
    return text.strip(" ,.")


def parse_point(text: str, default_year: Optional[int] = None) -> Optional[dict]:
    """Parse a single date expression into a point."""
    text = strip_leading_time_prefix(text.strip())
    text = re.sub(r"^(?:early|late|mid)?[-\s]*(?:morning|afternoon|evening|noon|midday|night)\b[,\s]*",
                  "", text, flags=re.I)
    text = text.strip().strip("()").strip(" ,.-:")
    if not text:
        return None
    low = text.lower()

    m = re.fullmatch(r"(late|early|mid)[-\s]+(?:(%s)[-\s]+)?(\d{4})(s?)" % MONTH_RE, low)
    if m:
        qualifier, month_name, year, plural = m.groups()
        month = _month(month_name) if month_name else {"early": 1, "mid": 6, "late": 11}[qualifier]
        precision = "decade" if plural else "month"
        return point(int(year), month if month_name else (None if plural else month),
                     None, precision, approx=True)

    m = re.fullmatch(r"(spring|summer|autumn|fall|winter)[-\s]+(\d{4})", low)
    if m:
        return point(int(m.group(2)), SEASONS[m.group(1)], None, "month", approx=True)

    m = re.fullmatch(r"(late|early|mid)[-\s]+(spring|summer|autumn|fall|winter)[-\s]+(\d{4})", low)
    if m:
        return point(int(m.group(3)), SEASONS[m.group(2)], None, "month", approx=True)

    m = re.fullmatch(r"(spring|summer|autumn|fall|winter)", low)
    if m and default_year:
        return point(default_year, SEASONS[m.group(1)], None, "month", approx=True)

    m = re.fullmatch(r"(\d{4})s", low)
    if m:
        return point(int(m.group(1)), None, None, "decade", approx=True)

    m = re.fullmatch(r"(?:end of|late)[-\s]+(\d{4})", low)
    if m:
        return point(int(m.group(1)), 11, None, "month", approx=True)

    m = re.fullmatch(r"(%s)[-\s]+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{4})" % MONTH_RE, low)
    if m:
        return point(int(m.group(3)), _month(m.group(1)), int(m.group(2)), "day")

    m = re.fullmatch(r"(late|early|mid)[-\s]+(%s),?\s+(\d{4})" % MONTH_RE, low)
    if m:
        return point(int(m.group(3)), _month(m.group(2)), None, "month", approx=True)

    m = re.fullmatch(r"(%s),?\s+(\d{4})" % MONTH_RE, low)
    if m:
        return point(int(m.group(2)), _month(m.group(1)), None, "month")

    m = re.fullmatch(r"(%s)[-\s]+(\d{1,2})(?:st|nd|rd|th)?" % MONTH_RE, low)
    if m and default_year:
        return point(default_year, _month(m.group(1)), int(m.group(2)), "day")

    m = re.fullmatch(r"(late|early|mid)[-\s]+(%s)" % MONTH_RE, low)
    if m and default_year:
        return point(default_year, _month(m.group(2)), None, "month", approx=True)

    m = re.fullmatch(r"(%s)" % MONTH_RE, low)
    if m and default_year:
        return point(default_year, _month(m.group(1)), None, "month")

    m = re.fullmatch(r"(\d{4})", low)
    if m:
        return point(int(m.group(1)), None, None, "year")

    return None


def parse_range(text: str, default_year: Optional[int] = None) -> Optional[dict]:
    """Parse an expression that may be a single date, a range, or an 'or' set."""
    text = text.strip().strip("()").strip(" ,.")
    if not text:
        return None
    years = YEAR_RE.findall(text)
    if years:
        default_year = int(years[0])

    # Abbreviated year range: "1989-90"
    m = re.fullmatch(r"(\d{4})\s*-\s*(\d{2})", text)
    if m:
        start_year = int(m.group(1))
        end_year = (start_year // 100) * 100 + int(m.group(2))
        return {"start": point(start_year, None, None, "year"),
                "end": point(end_year, None, None, "year"), "relation": "between"}

    # "Between X and Y" / "From X to Y"
    if re.match(r"^(between|from)\b", text, re.I):
        body = re.sub(r"^(between|from)\s+", "", text, flags=re.I)
        body = re.sub(r"\s+to\s+", " and ", body, flags=re.I)
        left, sep, right = body.partition(" and ")
        if sep:
            start = parse_point(left, default_year)
            end = parse_point(right, start["y"] if start else default_year)
            if start:
                return {"start": start, "end": end or start, "relation": "between"}

    # "X and Y" / "X or Y" (both parse as points)
    for sep in (" and ", " or "):
        if sep in text:
            left, _, right = text.partition(sep)
            start = parse_point(left, default_year)
            end = parse_point(right, start["y"] if start else default_year)
            if start and end:
                return {"start": start, "end": end, "relation": "between"}

    # Day range within a month/year: "September 12-14, 2001"
    m = re.fullmatch(r"(%s)\s+(\d{1,2})\s*-\s*(\d{1,2}),?\s*(\d{4})" % MONTH_RE, text, re.I)
    if m:
        mon, d1, d2, year = m.group(1), int(m.group(2)), int(m.group(3)), int(m.group(4))
        return {"start": point(year, _month(mon), d1, "day"),
                "end": point(year, _month(mon), d2, "day"), "relation": "between"}

    # Month day - month day, year: "September 12-October 30, 2001"
    m = re.fullmatch(r"(%s)\s+(\d{1,2}),?\s*-\s*(%s)\s+(\d{1,2}),?\s+(\d{4})"
                     % (MONTH_RE, MONTH_RE), text, re.I)
    if m:
        mon1, d1, mon2, d2, year = m.groups()
        year = int(year)
        return {"start": point(year, _month(mon1), int(d1), "day"),
                "end": point(year, _month(mon2), int(d2), "day"), "relation": "between"}

    # Month-Month year: "May-December 2002"
    m = re.fullmatch(r"(%s)\s*-\s*(%s)\s+(\d{4})" % (MONTH_RE, MONTH_RE), text, re.I)
    if m:
        mon1, mon2, year = m.group(1), m.group(2), int(m.group(3))
        return {"start": point(year, _month(mon1), None, "month"),
                "end": point(year, _month(mon2), None, "month"), "relation": "between"}

    # Two hyphen-separated parts
    parts = re.split(r"\s*-\s*", text)
    if len(parts) == 2:
        start = parse_point(parts[0], default_year)
        end = parse_point(parts[1], start["y"] if start else default_year)
        if start and end:
            return {"start": start, "end": end, "relation": "between"}

    single = parse_point(text, default_year)
    if single:
        return {"start": single, "end": single, "relation": "exact"}
    return None


def year_fallback(text: str) -> Optional[dict]:
    """Last resort: derive a year/range from any years present in the text."""
    years = sorted({int(y) for y in YEAR_RE.findall(text)})
    if not years:
        return None
    start = point(years[0], None, None, "year")
    end = point(years[-1], None, None, "year")
    relation = "exact" if len(years) == 1 else "between"
    return {"start": start, "end": end, "relation": relation, "fallback": True}


def extract_time(raw: str) -> Optional[str]:
    m = TIME_RE.search(raw)
    if not m:
        return None
    hour, minute = int(m.group(1)), int(m.group(2))
    ampm = m.group(3).lower().replace(".", "")
    if ampm == "pm" and hour != 12:
        hour += 12
    if ampm == "am" and hour == 12:
        hour = 0
    return f"{hour:02d}:{minute:02d}:00"


def extract_dates(title: str, default_year: Optional[int] = None) -> Optional[dict]:
    raw = split_date_part(title)
    text = clean_text(raw)
    relation, text = apply_leading_relation(text)
    suffix_relation, text = apply_trailing_relation(text)
    if relation == "exact":
        relation = suffix_relation
    text = normalize_qualifiers(text)

    parsed = parse_range(text, default_year)
    fallback = False
    if not parsed:
        parsed = year_fallback(text)
        fallback = True
    if not parsed:
        return None

    start, end = parsed["start"], parsed["end"]
    if relation == "exact":
        relation = parsed["relation"]
    precision = min((start["precision"], end["precision"]),
                    key=lambda p: PRECISION_ORDER.get(p, 0))

    confidence = CONFIDENCE.get(precision, 0.5)
    if fallback or relation in ("before", "after", "circa") or start.get("approx"):
        confidence = min(confidence, 0.5)

    date_start = iso(start["y"], start["m"], start["d"])
    date_end = end_iso(end) if relation == "between" else iso(end["y"], end["m"], end["d"])

    return {
        "date_start": date_start,
        "date_end": date_end,
        "date_precision": precision,
        "date_relation": relation,
        "time_start": extract_time(raw),
        "date_text": raw,
        "date_confidence": round(confidence, 2),
    }


def main():
    with open(INPUT_FILE, "r", encoding="utf-8") as f:
        events = json.load(f)

    results: Dict[str, dict] = {}
    unparsed = []
    fallbacks = 0
    inferred = 0

    for event in events:
        entry_id = event.get("id", "")
        parsed = extract_dates(event.get("title", ""))
        if parsed:
            results[entry_id] = parsed
            if parsed["date_confidence"] <= 0.5 and parsed["date_precision"] in ("year", "decade"):
                fallbacks += 1
        else:
            unparsed.append(entry_id)

    # Backfill entries with no date from their chronological neighbours
    if unparsed:
        index = {event.get("id", ""): i for i, event in enumerate(events)}
        still_unparsed = []
        for entry_id in unparsed:
            i = index[entry_id]
            title = events[i].get("title", "")
            prev_d = next_d = None
            for j in range(i - 1, -1, -1):
                if events[j]["id"] in results:
                    prev_d = results[events[j]["id"]]
                    break
            for j in range(i + 1, len(events)):
                if events[j]["id"] in results:
                    next_d = results[events[j]["id"]]
                    break

            year = None
            if prev_d:
                year = int(prev_d["date_start"][:4])
            elif next_d:
                year = int(next_d["date_start"][:4])

            parsed = extract_dates(title, default_year=year)
            if parsed:
                parsed["date_confidence"] = min(parsed["date_confidence"], 0.4)
                parsed["date_inferred"] = True
                results[entry_id] = parsed
                inferred += 1
            elif prev_d:
                # No date info at all (e.g. time-only title): inherit the day
                day = prev_d["date_start"][:10]
                relation = "after" if re.match(r"^\s*\(?\s*shortly after", title, re.I) else "exact"
                results[entry_id] = {
                    "date_start": day,
                    "date_end": day,
                    "date_precision": "day",
                    "date_relation": relation,
                    "time_start": extract_time(split_date_part(title)),
                    "date_text": split_date_part(title),
                    "date_confidence": 0.3,
                    "date_inferred": True,
                }
                inferred += 1
            else:
                still_unparsed.append((entry_id, title))
        unparsed = still_unparsed

    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        json.dump(results, f, indent=2, ensure_ascii=False)

    total = len(events)
    print(f"Eventos: {total}")
    print(f"Con fecha: {len(results)} ({len(results) / total * 100:.1f}%)")
    print(f"  aprox. año/decena (baja confianza): {fallbacks}")
    print(f"  inferidas de vecinos: {inferred}")
    print(f"Sin fecha: {len(unparsed)}")
    print(f"Datos guardados en {OUTPUT_FILE}")


if __name__ == "__main__":
    main()
