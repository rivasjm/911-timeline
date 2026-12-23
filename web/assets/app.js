/* 9/11 Timeline — static JavaScript application (no dependencies) */
(function () {
  'use strict';

  const DATA_DIR = 'data/';
  const DATA_VERSION = '20261222-22';
  const dataUrl = (path) => DATA_DIR + path + '?v=' + DATA_VERSION;
  const PRECISION_CODES = ['day', 'month', 'year', 'decade'];
  const RELATION_CODES = ['exact', 'between', 'before', 'after', 'circa'];
  const PRECISION_LABELS = { day: 'Day', month: 'Month', year: 'Year', decade: 'Decade' };
  const RELATION_LABELS = {
    exact: 'Exact',
    between: 'Between',
    before: 'Before',
    after: 'After',
    circa: 'Circa'
  };
  const MONTHS_EN = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const MONTHS_SHORT = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ];
  const CHUNK_FIRST = 24;
  const CHUNK_MORE = 60;
  const NUMBER_FMT = new Intl.NumberFormat('en-US');
  const REDUCED_MOTION = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    data: null,
    events: [],
    eventById: new Map(),
    stats: null,
    filters: {
      from: '',
      to: '',
      category: '',
      entity: '',
      domain: ''
    },
    query: '',
    searchIndex: null,
    searchPromise: null,
    searchSet: null,
    searchForQuery: null,
    searchStatus: '',
    searchLoading: false,
    searchError: false,
    activeSearchTokens: [],
    filtered: [],
    detailId: null,
    dialogCleanupToken: 0,
    indices: null,
    indicesPromise: null,
    entityStats: null,
    entitySelectedId: null,
    entityShowCount: 30,
    entityListCache: null,
    shardCache: new Map(),
    allYears: [],
    currentGroups: [],
    yearJump: null,
    entityNameToId: new Map(),
    entityNameLowerToId: new Map(),
    normalizedEntityNames: null,
    keyboardEventId: null
  };

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const el = {};
  let sentinelObserver = null;
  let entityObserver = null;
  const sentinelGroups = new WeakMap();
  let toastTimer = null;
  let entityFilterTimer = null;
  let searchTimer = null;
  let entitySearchTimer = null;
  let urlLock = false;

  // ------------------------------------------------------------------
  // Utilities
  // ------------------------------------------------------------------
  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
  const escapeAttr = escapeHtml;

  function normalizeFold(text) {
    return String(text || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function tokenize(text) {
    const folded = normalizeFold(text);
    const matches = folded.match(/[a-z0-9]+/g) || [];
    return matches.filter((t) => t.length >= 2 || /^[0-9]$/.test(t));
  }

  function queryTokens(query) {
    return tokenize(query);
  }

  function highlightHTML(text, tokens) {
    const raw = String(text == null ? '' : text);
    if (!tokens || !tokens.length) return escapeHtml(raw);
    const foldedTokens = tokens.map(normalizeFold);
    let out = '';
    let last = 0;
    const re = /[A-Za-z0-9À-ÖØ-öø-ÿĀ-ſ\u0100-\u024f]+/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      const wordFold = normalizeFold(m[0]);
      const hit = foldedTokens.some((t) => wordFold.startsWith(t));
      if (hit) {
        out += escapeHtml(raw.slice(last, m.index));
        out += '<mark>' + escapeHtml(m[0]) + '</mark>';
        last = m.index + m[0].length;
      }
    }
    out += escapeHtml(raw.slice(last));
    return out;
  }

  function fmtNumber(n) {
    return NUMBER_FMT.format(n);
  }

  function imgUrl(file) {
    return DATA_DIR + 'img/' + encodeURIComponent(file);
  }

  function parseIsoParts(iso) {
    const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(iso || '');
    if (!m) return null;
    return { y: Number(m[1]), m: m[2] ? Number(m[2]) : null, d: m[3] ? Number(m[3]) : null };
  }

  function pointLabel(iso, pIdx, short) {
    const parts = parseIsoParts(iso);
    if (!parts) return iso || '';
    if (pIdx === 3) return Math.floor(parts.y / 10) * 10 + 's';
    if (pIdx === 2 || !parts.m) return String(parts.y);
    const month = short ? MONTHS_SHORT[parts.m - 1] : MONTHS_EN[parts.m - 1];
    if (pIdx === 0 && parts.d) {
      return short ? `${month} ${parts.d}, ${parts.y}` : `${MONTHS_EN[parts.m - 1]} ${parts.d}, ${parts.y}`;
    }
    return `${month} ${parts.y}`;
  }

  function formatNormalizedDate(ev, opts) {
    const options = opts || {};
    const short = options.short !== false;
    const withTime = options.withTime === true;
    const p = ev.p;
    const rel = ev.r;
    const start = pointLabel(ev.start, p, short);
    const end = pointLabel(ev.end, p, short);
    let text;
    if (rel === 1 && end !== start) {
      text = `between ${start} and ${end}`;
    } else if (rel === 2) {
      text = `before ${start}`;
    } else if (rel === 3) {
      text = `after ${start}`;
    } else if (rel === 4) {
      text = `circa ${start}`;
    } else if (end !== start) {
      text = `${start} – ${end}`;
    } else {
      text = start;
    }
    if (withTime && ev.time) {
      text += ', ' + ev.time.slice(0, 5);
    }
    return text;
  }

  function dayHeaderLabel(iso) {
    const parts = parseIsoParts(iso);
    if (!parts || !parts.m || !parts.d) return '';
    const dt = new Date(Date.UTC(parts.y, parts.m - 1, parts.d));
    try {
      const fmt = new Intl.DateTimeFormat('en-US', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        timeZone: 'UTC'
      });
      const s = fmt.format(dt);
      return s.charAt(0).toUpperCase() + s.slice(1);
    } catch (e) {
      return `${MONTHS_EN[parts.m - 1]} ${parts.d}`;
    }
  }

  function monthKeyInfo(ev) {
    const parts = parseIsoParts(ev.start);
    const year = parts ? parts.y : 0;
    if (ev.p <= 1 && parts && parts.m) {
      return {
        key: `${year}-${String(parts.m).padStart(2, '0')}`,
        label: `${MONTHS_EN[parts.m - 1]} ${year}`
      };
    }
    return {
      key: `${year}-00`,
      label: ev.p === 3 ? `Decade approximation (${year})` : `During ${year}`
    };
  }

  function toast(message) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('is-visible'), 2600);
  }

  function scrollToElement(target, instant) {
    if (!target) return;
    if (instant || REDUCED_MOTION) {
      const root = document.documentElement;
      const prev = root.style.scrollBehavior;
      root.style.scrollBehavior = 'auto';
      target.scrollIntoView({ behavior: 'auto', block: 'start' });
      root.style.scrollBehavior = prev;
      return;
    }
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  // ------------------------------------------------------------------
  // URL state
  // ------------------------------------------------------------------
  function paramsFromState(includeEvent) {
    const p = new URLSearchParams();
    const f = state.filters;
    if (state.query.trim()) p.set('q', state.query.trim());
    if (f.from) p.set('from', f.from);
    if (f.to) p.set('to', f.to);
    if (f.category) p.set('category', f.category);
    if (f.entity) p.set('entity', f.entity);
    if (f.domain) p.set('domain', f.domain);
    if (includeEvent !== false && state.detailId) p.set('event', state.detailId);
    return p;
  }

  function eventHref(id) {
    const p = paramsFromState(false);
    p.set('event', id);
    return '?' + p.toString();
  }

  function syncUrl(push) {
    if (urlLock) return;
    const p = paramsFromState(true);
    const qs = p.toString();
    const url = qs ? '?' + qs : location.pathname;
    try {
      if (push) history.pushState({}, '', url);
      else history.replaceState({}, '', url);
    } catch (e) {
      /* ignore */
    }
  }

  function applyParamsToState(params) {
    const f = state.filters;
    state.query = params.get('q') || '';
    f.from = params.get('from') || '';
    f.to = params.get('to') || '';
    f.category = params.get('category') || '';
    f.entity = params.get('entity') || '';
    f.domain = params.get('domain') || '';
    return params.get('event') || null;
  }

  // ------------------------------------------------------------------
  // Search index
  // ------------------------------------------------------------------
  function decodePostings(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const out = [];
    let i = 0;
    let prev = 0;
    while (i < bytes.length) {
      let shift = 0;
      let val = 0;
      let b;
      do {
        b = bytes[i++];
        val |= (b & 0x7f) << shift;
        shift += 7;
      } while (b & 0x80);
      prev += val;
      out.push(prev);
    }
    return out;
  }

  function loadSearchIndex() {
    if (state.searchIndex) return Promise.resolve(state.searchIndex);
    if (state.searchPromise) return state.searchPromise;
    state.searchPromise = fetch(dataUrl('search-index.json'))
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then((data) => {
        state.searchIndex = {
          terms: data.terms,
          postings: data.postings,
          cache: new Map()
        };
        return state.searchIndex;
      })
      .catch((err) => {
        state.searchPromise = null;
        throw err;
      });
    return state.searchPromise;
  }

  function lowerBound(arr, value) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function termPostings(termIndex) {
    const cache = state.searchIndex.cache;
    let arr = cache.get(termIndex);
    if (!arr) {
      arr = decodePostings(state.searchIndex.postings[termIndex]);
      cache.set(termIndex, arr);
    }
    return arr;
  }

  function buildSearchSet(tokens) {
    const terms = state.searchIndex.terms;
    let result = null;
    for (const qt of tokens) {
      let ti = lowerBound(terms, qt);
      const candidate = new Set();
      let matched = 0;
      while (ti < terms.length && terms[ti].startsWith(qt)) {
        const arr = termPostings(ti);
        for (let j = 0; j < arr.length; j++) candidate.add(arr[j]);
        matched++;
        ti++;
        if (matched > 2500) break;
      }
      if (!result) {
        result = candidate;
      } else {
        const next = new Set();
        const smaller = result.size <= candidate.size ? result : candidate;
        const larger = result.size <= candidate.size ? candidate : result;
        for (const x of smaller) if (larger.has(x)) next.add(x);
        result = next;
      }
      if (result.size === 0) break;
    }
    return result || new Set();
  }

  async function performSearch(rawQuery, options) {
    const q = String(rawQuery || '').trim();
    const tokens = queryTokens(q);
    state.searchStatus = '';
    state.searchError = false;
    if (!q) {
      state.searchSet = null;
      state.searchForQuery = null;
      state.activeSearchTokens = [];
      state.searchLoading = false;
      return;
    }
    if (!tokens.length) {
      state.searchSet = null;
      state.searchForQuery = null;
      state.activeSearchTokens = [];
      state.searchStatus = 'Type at least 2 letters (or a number) to search.';
      state.searchLoading = false;
      return;
    }
    state.searchLoading = true;
    setSearchStatus('Loading search index…');
    try {
      await loadSearchIndex();
    } catch (err) {
      state.searchLoading = false;
      state.searchError = true;
      state.searchStatus = 'Could not load the search index.';
      setSearchStatus(state.searchStatus);
      if (!options || !options.skipApply) applyFilters();
      return;
    }
    if (state.query.trim() !== q) return; // query changed while loading
    const set = buildSearchSet(tokens);
    state.searchSet = set;
    state.searchForQuery = q;
    state.activeSearchTokens = tokens;
    state.searchLoading = false;
    state.searchStatus = `${fmtNumber(set.size)} result${set.size === 1 ? '' : 's'} for “${q}”`;
    setSearchStatus(state.searchStatus);
    if (!options || !options.skipApply) applyFilters();
  }

  function setSearchStatus(text) {
    if (el.searchStatus) el.searchStatus.textContent = text || '';
  }

  function updateQueryNote() {
    const tokens = state.activeSearchTokens;
    const q = state.query.trim();
    if (!q) {
      el.queryHighlight.hidden = true;
      el.queryHighlight.innerHTML = '';
      return;
    }
    if (state.searchLoading) {
      el.queryHighlight.hidden = false;
      el.queryHighlight.textContent = 'Loading search index…';
      return;
    }
    if (state.searchError) {
      el.queryHighlight.hidden = false;
      el.queryHighlight.textContent = 'Could not load the search index.';
      return;
    }
    if (state.searchForQuery !== q) {
      el.queryHighlight.hidden = true;
      return;
    }
    el.queryHighlight.hidden = false;
    const tok = tokens.length ? ` (${tokens.map((t) => escapeHtml(t)).join(', ')})` : '';
    el.queryHighlight.innerHTML =
      `Full-text search: <strong>“${escapeHtml(q)}”</strong>${tok}. ` +
      'Matches are highlighted in titles and excerpts; open an event to see the full body. ' +
      '<button type="button" class="btn-link" id="query-clear">Clear search</button>';
    const btn = $('query-clear');
    if (btn) btn.addEventListener('click', clearSearch);
  }

  // ------------------------------------------------------------------
  // Data mapping / entity helpers
  // ------------------------------------------------------------------
  function mapEvent(row, idx) {
    return {
      idx,
      id: row[0],
      title: row[1],
      start: row[2],
      end: row[3],
      p: row[4],
      r: row[5],
      time: row[6],
      dateText: row[7],
      confidence: row[8],
      inferred: row[9] === 1,
      excerpt: row[10],
      img: row[11],
      imgOk: row[12] === 1,
      entities: row[13],
      categories: row[14],
      timelines: row[15],
      domains: row[16],
      shard: row[17]
    };
  }

  function canonicalEntityName(raw) {
    const name = String(raw || '').trim();
    if (!name) return '';
    return state.entityNameLowerToId.has(name.toLowerCase()) ? name : name;
  }

  function resolveEntityIds(raw) {
    const q = String(raw || '').trim();
    if (!q) return null;
    const exact = state.entityNameLowerToId.get(q.toLowerCase());
    if (exact != null) return [exact];
    const folded = normalizeFold(q);
    const ids = [];
    if (!state.normalizedEntityNames) {
      state.normalizedEntityNames = state.data.entities.map((name) => normalizeFold(name));
    }
    const names = state.normalizedEntityNames;
    for (let i = 0; i < names.length; i++) {
      if (names[i].includes(folded)) ids.push(i);
      if (ids.length > 400) break;
    }
    return ids;
  }

  // ------------------------------------------------------------------
  // Filters & rendering
  // ------------------------------------------------------------------
  function effectiveSearchSet() {
    const q = state.query.trim();
    if (!q) return null;
    if (state.searchForQuery === q && state.searchSet) return state.searchSet;
    return null;
  }

  function applyFilters(options) {
    const opts = options || {};
    const f = state.filters;
    const from = f.from || '';
    const to = f.to || '';
    const categoryId = f.category ? state.data.categories.indexOf(f.category) : -1;
    const domainId = f.domain ? state.data.domains.indexOf(f.domain) : -1;
    let entityIds = null;
    if (f.entity) {
      entityIds = resolveEntityIds(f.entity);
      if (entityIds && entityIds.length === 0) {
        // no matching entity
      }
    }
    const entityIdSet = entityIds ? new Set(entityIds) : null;
    const searchSet = effectiveSearchSet();

    const filtered = [];
    for (let i = 0; i < state.events.length; i++) {
      const ev = state.events[i];
      if (from && ev.start < from) continue;
      if (to && ev.start > to) continue;
      if (categoryId >= 0 && !ev.categories.includes(categoryId)) continue;
      if (domainId >= 0 && !ev.domains.includes(domainId)) continue;
      if (f.entity) {
        if (!entityIdSet || !entityIds.length) continue;
        let hit = false;
        for (let j = 0; j < ev.entities.length; j++) {
          if (entityIdSet.has(ev.entities[j])) { hit = true; break; }
        }
        if (!hit) continue;
      }
      if (searchSet && !searchSet.has(ev.idx)) continue;
      filtered.push(ev);
    }

    state.filtered = filtered;
    updateSearchMeta();
    syncControls();
    renderActiveFilters();
    updateResultCount();
    renderTimeline(filtered);
    renderStats(filtered);
    if (!opts.skipUrl) syncUrl(false);
  }

  function updateSearchMeta() {
    updateQueryNote();
    const hasQuery = !!state.query.trim();
    if (el.searchClear) el.searchClear.hidden = !el.searchInput.value;
    if (hasQuery) {
      if (state.searchLoading) setSearchStatus('Loading search index…');
      else if (state.searchError) setSearchStatus(state.searchError ? 'Could not load the index' : '');
      else if (state.searchForQuery === state.query.trim() && state.searchSet) {
        const n = state.searchSet.size;
        setSearchStatus(`${fmtNumber(n)} result${n === 1 ? '' : 's'} for “${state.query.trim()}”`);
      } else if (state.searchStatus) setSearchStatus(state.searchStatus);
    } else {
      setSearchStatus('');
    }
  }

  function updateResultCount() {
    const n = state.filtered.length;
    const total = state.events.length;
    const f = state.filters;
    const active = countActiveFilters();
    let text = `Showing ${fmtNumber(n)} of ${fmtNumber(total)} events`;
    if (active) text += ` · ${active} filter${active === 1 ? '' : 's'} active`;
    if (state.searchForQuery === state.query.trim() && state.query.trim() && state.searchSet) {
      text += ` · search “${state.query.trim()}”`;
    } else if (state.searchLoading) {
      text += ' · loading search…';
    }
    el.resultCount.textContent = text;
    const noResults = n === 0 && !state.searchLoading;
    el.emptyState.hidden = !noResults;
    el.timeline.hidden = noResults;
    if (el.yearNav) el.yearNav.hidden = noResults;
  }

  function countActiveFilters() {
    const f = state.filters;
    let n = 0;
    if (f.from || f.to) n++;
    if (f.category) n++;
    if (f.entity) n++;
    if (f.domain) n++;
    return n;
  }

  function syncControls() {
    const f = state.filters;
    if (el.filterFrom.value !== f.from) el.filterFrom.value = f.from;
    if (el.filterTo.value !== f.to) el.filterTo.value = f.to;
    el.filterCategory.value = f.category || '';
    if (el.filterEntity.value !== f.entity) el.filterEntity.value = f.entity;
    if (el.searchInput.value !== state.query) el.searchInput.value = state.query;
    el.searchClear.hidden = !el.searchInput.value;
    if (el.filtersCount) {
      const n = countActiveFilters();
      el.filtersCount.textContent = n ? `${n} active` : '';
    }
  }

  function renderActiveFilters() {
    const f = state.filters;
    const chips = [];
    const add = (label, removeAction) => {
      chips.push(
        `<span class="chip"><span>${escapeHtml(label)}</span>` +
        `<button type="button" data-remove-filter="${escapeAttr(removeAction)}" aria-label="Remove filter: ${escapeAttr(label)}">×</button></span>`
      );
    };
    if (f.from || f.to) {
      const label = f.from && f.to
        ? `${f.from} → ${f.to}`
        : f.from ? `From ${f.from}` : `Until ${f.to}`;
      add(label, 'dates');
    }
    if (f.category) add('Category: ' + f.category, 'category');
    if (f.entity) add('Entity: ' + f.entity, 'entity');
    if (f.domain) add('Source: ' + f.domain, 'domain');
    el.activeFilters.innerHTML = chips.join('');
  }

  function removeFilter(which) {
    const f = state.filters;
    if (which === 'dates') { f.from = ''; f.to = ''; }
    else if (which === 'category') f.category = '';
    else if (which === 'entity') f.entity = '';
    else if (which === 'domain') f.domain = '';
    applyFilters();
  }

  function clearSearch() {
    state.query = '';
    state.searchSet = null;
    state.searchForQuery = null;
    state.activeSearchTokens = [];
    state.searchStatus = '';
    state.searchLoading = false;
    state.searchError = false;
    el.searchInput.value = '';
    el.searchClear.hidden = true;
    clearTimeout(searchTimer);
    applyFilters();
  }

  function clearAllFilters() {
    const f = state.filters;
    f.from = '';
    f.to = '';
    f.category = '';
    f.entity = '';
    f.domain = '';
    clearTimeout(entityFilterTimer);
    clearSearch();
  }

  // ------------------------------------------------------------------
  // Timeline rendering
  // ------------------------------------------------------------------
  function buildYearGroups(filtered) {
    const map = new Map();
    for (const ev of filtered) {
      const year = ev.start.slice(0, 4);
      if (!map.has(year)) map.set(year, []);
      map.get(year).push(ev);
    }
    const maxCount = filtered.reduce((best, ev) => {
      const count = map.get(ev.start.slice(0, 4)).length;
      return Math.max(best, count);
    }, 0);
    return { map, maxCount: Math.max(1, maxCount) };
  }

  function buildCard(ev) {
    const tokens = state.activeSearchTokens;
    const href = eventHref(ev.id);
    const dateText = formatNormalizedDate(ev, { short: true, withTime: false });
    const pCode = PRECISION_CODES[ev.p];
    const rCode = RELATION_CODES[ev.r];
    const badges = [];
    if (ev.p !== 0) badges.push(`<span class="badge badge-precision">${PRECISION_LABELS[pCode]}</span>`);
    if (ev.r !== 0) badges.push(`<span class="badge">${RELATION_LABELS[rCode]}</span>`);
    if (ev.inferred) badges.push('<span class="badge badge-warn" title="Inferred date from neighbouring events">Inferred date</span>');
    if (ev.time) badges.push(`<span class="badge badge-time" title="Time in the original title">${escapeHtml(ev.time.slice(0, 5))}</span>`);

    let thumb = '';
    if (ev.img) {
      if (ev.imgOk) {
        thumb = `<a class="event-thumb" href="${escapeAttr(href)}" aria-label="Open event" tabindex="-1">` +
          `<img src="${imgUrl(ev.img)}" alt="" loading="lazy" decoding="async" data-fallback>` +
          '</a>';
      } else {
        thumb = `<a class="event-thumb is-broken" href="${escapeAttr(href)}" aria-label="Open event; image unavailable" tabindex="-1">` +
          '<span class="thumb-missing">Image unavailable</span></a>';
      }
    }
    const kicker = ev.categories.length
      ? state.data.categories[ev.categories[0]]
      : '';
    const hasThumb = !!ev.img;
    const card = document.createElement('article');
    card.className = 'event-card' + (hasThumb ? ' has-thumb' : '');
    card.dataset.id = ev.id;
    card.innerHTML =
      thumb +
      '<div class="event-main">' +
        '<div class="event-meta">' +
          `<span class="event-date">${escapeHtml(dateText)}</span>` +
          badges.join('') +
        '</div>' +
        `<h4 class="event-card-title"><a class="event-link" href="${escapeAttr(href)}">${highlightHTML(ev.title, tokens)}</a></h4>` +
        `<p class="event-excerpt">${highlightHTML(ev.excerpt, tokens)}</p>` +
        (kicker ? `<div class="event-kicker">${escapeHtml(kicker)}</div>` : '') +
      '</div>';
    return card;
  }

  function ensureGroupChunk(group, limit) {
    if (group.next >= group.events.length) {
      updateGroupSentinel(group);
      return;
    }
    const end = Math.min(group.events.length, group.next + limit);
    const frag = document.createDocumentFragment();
    for (let i = group.next; i < end; i++) {
      const ev = group.events[i];
      const mInfo = monthKeyInfo(ev);
      if (mInfo.key !== group.lastMonth) {
        const mh = document.createElement('div');
        mh.className = 'month-header';
        mh.textContent = mInfo.label;
        frag.appendChild(mh);
        group.lastMonth = mInfo.key;
        group.lastDay = null;
      }
      if (ev.p === 0) {
        const dayKey = ev.start.slice(0, 10);
        if (dayKey !== group.lastDay) {
          const dh = document.createElement('div');
          dh.className = 'day-header';
          dh.dataset.date = dayKey;
          dh.textContent = dayHeaderLabel(ev.start);
          frag.appendChild(dh);
          group.lastDay = dayKey;
        }
      }
      frag.appendChild(buildCard(ev));
    }
    group.next = end;
    group.contentEl.appendChild(frag);
    updateGroupSentinel(group);
  }

  function updateGroupSentinel(group) {
    const remaining = group.events.length - group.next;
    if (!group.loadBtn) return;
    if (remaining <= 0) {
      group.loadBtn.hidden = true;
      group.sentinelEl.hidden = true;
      group.loadBtn.removeAttribute('data-remaining');
      if (sentinelObserver) sentinelObserver.unobserve(group.sentinelEl);
    } else {
      group.loadBtn.hidden = false;
      group.sentinelEl.hidden = false;
      group.loadBtn.dataset.remaining = String(remaining);
      group.loadBtn.textContent = `Load more events (${fmtNumber(remaining)} remaining)`;
      if (sentinelObserver && group.open) sentinelObserver.observe(group.sentinelEl);
    }
  }

  function toggleYear(group, forceOpen) {
    const open = typeof forceOpen === 'boolean' ? forceOpen : !group.open;
    group.open = open;
    group.sectionEl.dataset.open = open ? 'true' : 'false';
    group.headerBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      if (group.next === 0) ensureGroupChunk(group, CHUNK_FIRST);
      updateGroupSentinel(group);
    } else if (sentinelObserver) {
      sentinelObserver.unobserve(group.sentinelEl);
    }
  }

  function getStickyChromeHeight() {
    const topbar = $('topbar');
    const sticky = $('timeline-sticky');
    return (topbar ? topbar.offsetHeight : 0) + (sticky ? sticky.offsetHeight : 0);
  }

  function jumpToSeptember11() {
    const target = state.filtered.find((ev) => ev.start.slice(0, 10) === '2001-09-11');
    if (!target) {
      toast('No September 11, 2001 events match the current filters');
      return;
    }
    const group = state.currentGroups.find((g) => g.year === '2001');
    if (!group) return;
    if (!group.open) toggleYear(group, true);
    const targetIdx = group.events.findIndex((ev) => ev.id === target.id);
    if (targetIdx < 0) return;
    const needed = Math.min(group.events.length, targetIdx + 6);
    while (group.next < needed) {
      ensureGroupChunk(group, Math.min(CHUNK_MORE, needed - group.next));
    }
    const dayHeader = el.timeline.querySelector('.day-header[data-date="2001-09-11"]');
    const targetEl = dayHeader || Array.from(el.timeline.querySelectorAll('.event-card'))
      .find((card) => card.dataset.id === target.id);
    if (!targetEl) return;
    const jump = { group, until: performance.now() + 700 };
    state.yearJump = jump;
    scrollToElement(targetEl, true);
    const pin = () => {
      if (state.yearJump !== jump) return;
      const desired = parseFloat(getComputedStyle(targetEl).scrollMarginTop) || 0;
      const current = targetEl.getBoundingClientRect().top;
      if (Math.abs(current - desired) > 1) scrollToElement(targetEl, true);
      updateActiveYear();
      if (performance.now() < jump.until) requestAnimationFrame(pin);
      else state.yearJump = null;
    };
    requestAnimationFrame(pin);
  }

  function ensureEventRendered(ev) {
    const group = state.currentGroups.find((g) => g.year === ev.start.slice(0, 4));
    if (!group) return null;
    if (!group.open) toggleYear(group, true);
    const idx = group.events.findIndex((e) => e.id === ev.id);
    if (idx < 0) return null;
    const needed = Math.min(group.events.length, idx + 1);
    while (group.next < needed) {
      ensureGroupChunk(group, Math.min(CHUNK_MORE, needed - group.next));
    }
    return Array.from(el.timeline.querySelectorAll('.event-card'))
      .find((card) => card.dataset.id === ev.id) || null;
  }

  function currentTimelineEventIndex() {
    if (!state.filtered.length) return -1;
    const limit = getStickyChromeHeight() + 30;
    const cards = el.timeline.querySelectorAll('.event-card');
    for (const card of cards) {
      if (card.getBoundingClientRect().bottom > limit) {
        const idx = state.filtered.findIndex((ev) => ev.id === card.dataset.id);
        if (idx >= 0) return idx;
        break;
      }
    }
    if (state.keyboardEventId) {
      const idx = state.filtered.findIndex((ev) => ev.id === state.keyboardEventId);
      if (idx >= 0) return idx;
    }
    return -1;
  }

  function focusEventByDelta(delta) {
    if (!state.filtered.length) return;
    const current = currentTimelineEventIndex();
    let next = current < 0 ? (delta > 0 ? 0 : state.filtered.length - 1) : current + delta;
    next = Math.max(0, Math.min(state.filtered.length - 1, next));
    if (next === current) return;
    const ev = state.filtered[next];
    const card = ensureEventRendered(ev);
    if (!card) return;
    el.timeline.querySelectorAll('.event-card.is-current')
      .forEach((c) => c.classList.remove('is-current'));
    card.classList.add('is-current');
    state.keyboardEventId = ev.id;
    scrollToElement(card, true);
  }

  function updateActiveYear() {
    if (!el.yearNav) return;
    const groups = state.currentGroups;
    if (!groups.length) return;
    const offset = getStickyChromeHeight() + 20;
    let active = groups[0].year;
    for (const g of groups) {
      if (g.sectionEl.getBoundingClientRect().top <= offset) active = g.year;
      else break;
    }
    el.yearNav.querySelectorAll('button[data-year]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.year === active);
    });
  }

  function openYear(year) {
    const group = state.currentGroups.find((g) => g.year === year);
    if (!group) return;
    if (!group.open) toggleYear(group, true);
    // Jump instantly so that lazy loading of intermediate years cannot shift
    // the target while a smooth scroll is in progress, and pin the section
    // while any remaining layout work settles.
    const jump = { group, until: performance.now() + 700 };
    state.yearJump = jump;
    scrollToElement(group.sectionEl, true);
    const pin = () => {
      if (state.yearJump !== jump) return;
      const desired = parseFloat(getComputedStyle(group.sectionEl).scrollMarginTop) || 0;
      const current = group.sectionEl.getBoundingClientRect().top;
      if (Math.abs(current - desired) > 1) scrollToElement(group.sectionEl, true);
      updateActiveYear();
      if (performance.now() < jump.until) requestAnimationFrame(pin);
      else state.yearJump = null;
    };
    requestAnimationFrame(pin);
  }

  function renderTimeline(filtered) {
    el.timeline.innerHTML = '';
    if (sentinelObserver) sentinelObserver.disconnect();
    state.currentGroups = [];
    state.yearJump = null;
    const { map, maxCount } = buildYearGroups(filtered);
    const years = Array.from(map.keys()).sort();

    el.yearNav.innerHTML = '';
    if (!years.length) {
      el.yearNav.hidden = true;
      return;
    }
    el.yearNav.hidden = false;
    const navFrag = document.createDocumentFragment();
    years.forEach((year) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.year = year;
      btn.textContent = year;
      btn.title = `Go to year ${year} (${fmtNumber(map.get(year).length)} events)`;
      navFrag.appendChild(btn);
    });
    el.yearNav.appendChild(navFrag);

    const frag = document.createDocumentFragment();
    years.forEach((year) => {
      const events = map.get(year);
      const count = events.length;
      const section = document.createElement('section');
      section.className = 'year-section';
      section.dataset.year = year;
      section.dataset.open = 'true';
      section.id = 'year-' + year;

      const headerBtn = document.createElement('button');
      headerBtn.type = 'button';
      headerBtn.className = 'year-header';
      headerBtn.setAttribute('aria-expanded', 'true');
      headerBtn.setAttribute('aria-controls', 'year-content-' + year);
      const pct = Math.max(2, Math.round((count / maxCount) * 100));
      headerBtn.innerHTML =
        '<span class="year-chevron" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>' +
        `<span class="year-label">${escapeHtml(year)}</span>` +
        `<span class="year-count">${fmtNumber(count)} event${count === 1 ? '' : 's'}</span>` +
        `<span class="year-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>`;

      const contentEl = document.createElement('div');
      contentEl.className = 'year-content';
      contentEl.id = 'year-content-' + year;

      const sentinelEl = document.createElement('div');
      sentinelEl.className = 'year-sentinel';
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = 'load-more';
      loadBtn.hidden = true;
      sentinelEl.appendChild(loadBtn);

      section.appendChild(headerBtn);
      section.appendChild(contentEl);
      section.appendChild(sentinelEl);

      const group = {
        year,
        events,
        next: 0,
        open: true,
        lastMonth: null,
        lastDay: null,
        sectionEl: section,
        headerBtn,
        contentEl,
        sentinelEl,
        loadBtn
      };
      headerBtn.addEventListener('click', () => toggleYear(group));
      loadBtn.addEventListener('click', () => ensureGroupChunk(group, CHUNK_MORE));
      sentinelGroups.set(sentinelEl, group);
      state.currentGroups.push(group);
      ensureGroupChunk(group, CHUNK_FIRST);
      frag.appendChild(section);
    });
    el.timeline.appendChild(frag);

    if (!sentinelObserver) {
      sentinelObserver = new IntersectionObserver(
        (entries) => {
          if (state.yearJump) return;
          const topLimit = getStickyChromeHeight();
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            // Do not expand a previous year whose sentinel is hidden above or
            // behind the sticky header: that would push the current view down.
            if (entry.boundingClientRect.top < topLimit) continue;
            const group = sentinelGroups.get(entry.target);
            if (group && group.open && group.next < group.events.length) {
              ensureGroupChunk(group, CHUNK_MORE);
            }
          }
        },
        { rootMargin: '700px 0px' }
      );
    }
    state.currentGroups.forEach((group) => {
      if (group.open && group.next < group.events.length) {
        sentinelObserver.observe(group.sentinelEl);
      }
    });
    updateActiveYear();
  }

  // ------------------------------------------------------------------
  // Stats
  // ------------------------------------------------------------------
  function renderStats(filtered) {
    const f = state.filters;
    const n = filtered.length;

    // Metrics
    const withImage = filtered.reduce((acc, ev) => acc + (ev.imgOk ? 1 : 0), 0);
    const withTime = filtered.reduce((acc, ev) => acc + (ev.time ? 1 : 0), 0);
    const inferred = filtered.reduce((acc, ev) => acc + (ev.inferred ? 1 : 0), 0);
    const yearSet = new Set(filtered.map((ev) => ev.start.slice(0, 4)));
    el.metricRow.innerHTML = [
      ['Events', fmtNumber(n), `of ${fmtNumber(state.events.length)} · ${fmtNumber(yearSet.size)} years`],
      ['With image', fmtNumber(withImage), 'image available'],
      ['With time', fmtNumber(withTime), 'time in title'],
      ['Inferred dates', fmtNumber(inferred), 'no explicit date']
    ].map(([label, value, sub]) =>
      `<div class="metric"><span class="value">${value}</span><span class="label">${label}</span>` +
      `<span class="hint">${sub}</span></div>`
    ).join('');

    // Year histogram
    const yearCounts = new Map();
    for (const ev of filtered) {
      const y = ev.start.slice(0, 4);
      yearCounts.set(y, (yearCounts.get(y) || 0) + 1);
    }
    const maxYear = Math.max(1, ...Array.from(yearCounts.values()));
    const activeYear = f.from && f.to && f.from.slice(0, 4) === f.to.slice(0, 4) &&
      f.from === `${f.from.slice(0, 4)}-01-01` && f.to === `${f.to.slice(0, 4)}-12-31`
      ? f.from.slice(0, 4) : null;
    el.yearChart.innerHTML = state.allYears.map((year) => {
      const count = yearCounts.get(year) || 0;
      const h = count ? Math.max(2, Math.round(Math.sqrt(count / maxYear) * 100)) : 2;
      const active = activeYear === year;
      return `<button type="button" class="bar-btn${active ? ' is-active' : ''}" data-stat-action="year" data-value="${year}" ` +
        `aria-pressed="${active}" aria-label="${year}: ${fmtNumber(count)} events. Filter by year" title="${year}: ${fmtNumber(count)} events">` +
        `<span class="bar-count">${count ? fmtNumber(count) : ''}</span>` +
        `<span class="bar-fill${count ? '' : ' is-zero'}" style="height:${h}px"></span>` +
        `<span class="bar-label">${year}</span></button>`;
    }).join('');

    // Month histogram
    let focusYear = null;
    if (f.from && f.to && f.from.slice(0, 4) === f.to.slice(0, 4)) {
      focusYear = f.from.slice(0, 4);
    } else if (state.events.length) {
      const filteredYearCounts = new Map();
      for (const ev of filtered) {
        const y = ev.start.slice(0, 4);
        filteredYearCounts.set(y, (filteredYearCounts.get(y) || 0) + 1);
      }
      let bestCount = -1;
      for (const [y, c] of filteredYearCounts) {
        if (c > bestCount || (c === bestCount && y > focusYear)) {
          bestCount = c;
          focusYear = y;
        }
      }
    }
    const monthCounts = new Map();
    if (focusYear) {
      for (const ev of filtered) {
        if (ev.p > 1) continue;
        const m = ev.start.slice(0, 7);
        if (m.startsWith(focusYear + '-')) monthCounts.set(m, (monthCounts.get(m) || 0) + 1);
      }
    }
    const maxMonth = Math.max(1, ...Array.from(monthCounts.values()));
    el.monthChartTitle.textContent = focusYear ? `Months of ${focusYear}` : 'Months';
    el.monthChartNote.textContent = focusYear
      ? 'Only events with day or month precision are assigned to months; year and decade events are grouped under “During the year”. Click a month to filter by it.'
      : 'No events to show by month.';
    if (focusYear) {
      el.monthChart.innerHTML = MONTHS_SHORT.map((name, i) => {
        const mm = String(i + 1).padStart(2, '0');
        const key = `${focusYear}-${mm}`;
        const count = monthCounts.get(key) || 0;
        const h = count ? Math.max(2, Math.round(Math.sqrt(count / maxMonth) * 100)) : 2;
        const fromKey = `${key}-01`;
        const toKey = `${key}-${String(daysInMonth(Number(focusYear), i + 1)).padStart(2, '0')}`;
        const active = f.from === fromKey && f.to === toKey;
        return `<button type="button" class="bar-btn${active ? ' is-active' : ''}" data-stat-action="month" data-value="${key}" ` +
          `aria-pressed="${active}" aria-label="${MONTHS_EN[i]} ${focusYear}: ${fmtNumber(count)} events. Filter by month" title="${MONTHS_EN[i]} ${focusYear}: ${fmtNumber(count)} events">` +
          `<span class="bar-count">${count ? fmtNumber(count) : ''}</span>` +
          `<span class="bar-fill${count ? '' : ' is-zero'}" style="height:${h}px"></span>` +
          `<span class="bar-label">${name}</span></button>`;
      }).join('');
    } else {
      el.monthChart.innerHTML = '';
    }

    // Precision / relation distributions
    const pCounts = new Array(4).fill(0);
    const rCounts = new Array(5).fill(0);
    for (const ev of filtered) {
      pCounts[ev.p]++;
      rCounts[ev.r]++;
    }
    const maxP = Math.max(1, ...pCounts);
    el.precisionChart.innerHTML = PRECISION_CODES.map((code, i) => {
      const count = pCounts[i];
      return `<div class="hbar is-static" aria-label="Precision ${PRECISION_LABELS[code]}: ${fmtNumber(count)} events">` +
        `<span>${PRECISION_LABELS[code]}</span>` +
        `<span class="hbar-track"><span class="hbar-fill" style="width:${Math.round((count / maxP) * 100)}%"></span></span>` +
        `<span class="hbar-n">${fmtNumber(count)}</span></div>`;
    }).join('');
    const maxR = Math.max(1, ...rCounts);
    el.relationChart.innerHTML = RELATION_CODES.map((code, i) => {
      const count = rCounts[i];
      return `<div class="hbar is-static" aria-label="Relation ${RELATION_LABELS[code]}: ${fmtNumber(count)} events">` +
        `<span>${RELATION_LABELS[code]}</span>` +
        `<span class="hbar-track"><span class="hbar-fill" style="width:${Math.round((count / maxR) * 100)}%"></span></span>` +
        `<span class="hbar-n">${fmtNumber(count)}</span></div>`;
    }).join('');

    // Top lists
    const entCounts = new Map();
    const catCounts = new Map();
    const tlCounts = new Map();
    const domCounts = new Map();
    for (const ev of filtered) {
      for (const id of ev.entities) entCounts.set(id, (entCounts.get(id) || 0) + 1);
      for (const id of ev.categories) catCounts.set(id, (catCounts.get(id) || 0) + 1);
      for (const id of ev.timelines) tlCounts.set(id, (tlCounts.get(id) || 0) + 1);
      for (const id of ev.domains) domCounts.set(id, (domCounts.get(id) || 0) + 1);
    }
    const sortedTop = (map, names, limit) =>
      Array.from(map.entries())
        .sort((a, b) => b[1] - a[1] || names[a[0]].localeCompare(names[b[0]]))
        .slice(0, limit);

    function listHTML(items, names, action, activeValue) {
      if (!items.length) return '<li class="muted">No data</li>';
      return items.map(([id, count]) => {
        const name = names[id];
        if (!action) {
          return `<li><span class="top-static">${escapeHtml(name)}</span>` +
            `<span class="n">${fmtNumber(count)}</span></li>`;
        }
        const active = activeValue && activeValue === name;
        return `<li><button type="button" class="${active ? 'is-active' : ''}" data-stat-action="${action}" data-value="${escapeAttr(name)}" ` +
          `aria-pressed="${active}" title="${escapeAttr(name)}: ${fmtNumber(count)} events">${escapeHtml(name)}</button>` +
          `<span class="n">${fmtNumber(count)}</span></li>`;
      }).join('');
    }
    el.topEntities.innerHTML = listHTML(sortedTop(entCounts, state.data.entities, 12), state.data.entities, 'entity', f.entity);
    el.topCategories.innerHTML = listHTML(sortedTop(catCounts, state.data.categories, 12), state.data.categories, 'category', f.category);
    el.topTimelines.innerHTML = listHTML(sortedTop(tlCounts, state.data.timelines, 12), state.data.timelines, null, null);
    el.topDomains.innerHTML = listHTML(sortedTop(domCounts, state.data.domains, 12), state.data.domains, 'domain', f.domain);
  }

  function handleStatClick(action, value) {
    const f = state.filters;
    if (action === 'year') {
      const from = `${value}-01-01`;
      const to = `${value}-12-31`;
      if (f.from === from && f.to === to) { f.from = ''; f.to = ''; }
      else { f.from = from; f.to = to; }
      applyFilters();
    } else if (action === 'month') {
      const [year, month] = value.split('-').map(Number);
      const from = `${value}-01`;
      const to = `${value}-${String(daysInMonth(year, month)).padStart(2, '0')}`;
      if (f.from === from && f.to === to) { f.from = ''; f.to = ''; }
      else { f.from = from; f.to = to; }
      applyFilters();
    } else if (action === 'entity') {
      f.entity = f.entity === value ? '' : value;
      applyFilters();
    } else if (action === 'category') {
      f.category = f.category === value ? '' : value;
      applyFilters();
    } else if (action === 'domain') {
      f.domain = f.domain === value ? '' : value;
      applyFilters();
    }
  }

  // ------------------------------------------------------------------
  // Detail dialog
  // ------------------------------------------------------------------
  function fetchShard(shardIdx) {
    if (state.shardCache.has(shardIdx)) return state.shardCache.get(shardIdx);
    const path = dataUrl(state.data.shards[shardIdx]);
    const promise = fetch(path)
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .catch((err) => {
        state.shardCache.delete(shardIdx);
        throw err;
      });
    state.shardCache.set(shardIdx, promise);
    return promise;
  }

  function updateBodyLock() {
    const anyOpen = !!document.querySelector('dialog[open]');
    document.body.classList.toggle('no-scroll', anyOpen);
  }

  function renderDetailLoading() {
    el.detailContent.innerHTML =
      '<p class="muted">Loading event…</p>';
  }

  function cleanReferenceUrl(url) {
    let current = String(url || '');
    let timestamp = null;
    for (let i = 0; i < 5; i++) {
      const m = current.match(/^https?:\/\/web\.archive\.org\/web\/(\d+)(?:[a-z_]+)?\/(.+)$/i);
      if (!m) break;
      if (!timestamp) timestamp = m[1];
      let target = m[2].replace(/^(https?):\/(?!\/)/i, '$1://');
      if (!/^https?:\/\//i.test(target)) target = 'http://' + target;
      current = target;
    }
    const original = current;
    const link = timestamp ? `https://web.archive.org/web/${timestamp}/${original}` : original;
    return { original, link, timestamp };
  }

  function formatReference(ref) {
    const raw = String(ref || '');
    const m = raw.match(/https?:\/\/[^\s<>"']+/);
    if (!m) return `<span class="ref-label">${escapeHtml(raw)}</span>`;
    const found = m[0].replace(/[.,;)]+$/, '');
    const trailingPunct = m[0].slice(found.length);
    const before = raw.slice(0, m.index).replace(/\s*[-–—]\s*$/, '').trim();
    const after = raw.slice(m.index + m[0].length);
    const cleaned = cleanReferenceUrl(found);
    let host = '';
    try { host = new URL(cleaned.original).hostname.replace(/^www\./, ''); } catch (e) {}
    const linkText = (host || 'source') + ' ↗';
    return (
      (before ? `<span class="ref-label">${escapeHtml(before)}</span> ` : '') +
      `<a class="ref-link" href="${escapeAttr(cleaned.link)}" target="_blank" rel="noopener noreferrer" ` +
      `title="${escapeAttr(cleaned.original)}">${escapeHtml(linkText)}</a>` +
      (after || trailingPunct ? escapeHtml((after || '') + trailingPunct) : '')
    );
  }

  function buildDetailHTML(ev, shardData) {
    const names = state.data;
    const tokens = state.activeSearchTokens;
    const dateNorm = formatNormalizedDate(ev, { short: false, withTime: true });
    const badges = [];
    if (ev.inferred) {
      badges.push('<span class="badge badge-warn">Inferred date (the title contained no explicit date)</span>');
    }
    if (ev.time) badges.push(`<span class="badge badge-time">Time: ${escapeHtml(ev.time.slice(0, 5))}</span>`);

    let imageHtml = '';
    const img = shardData.image;
    if (img) {
      if (img.ok) {
        imageHtml = '<div class="detail-image"><figure>' +
          `<img src="${imgUrl(img.src)}" alt="${escapeAttr(img.alt || ev.title)}" data-detail-img>` +
          (img.caption ? `<figcaption>${escapeHtml(img.caption)}</figcaption>` : '') +
          '</figure></div>';
      } else {
        imageHtml = '<div class="detail-image"><div class="detail-image-missing">' +
          `Referenced image not available in the downloaded archive (<code>${escapeHtml(img.src || '')}</code>).` +
          (img.caption ? `<br>${escapeHtml(img.caption)}` : '') +
          '</div></div>';
      }
    }

    const tagSection = (title, ids, namesArr, type) => {
      if (!ids || !ids.length) return '';
      const clickable = type !== 'timeline';
      const btns = ids.map((id) => {
        const name = namesArr[id];
        if (!clickable) {
          return `<span class="tag-btn tag-static">${escapeHtml(name)}</span>`;
        }
        return `<button type="button" class="tag-btn${type === 'entity' ? ' tag-entity' : ''}" ` +
          `data-tag-type="${type}" data-tag-value="${escapeAttr(name)}" ` +
          `title="Filter by ${type === 'entity' ? 'entity' : 'category'}">` +
          `${escapeHtml(name)}</button>`;
      }).join('');
      return `<section class="detail-section"><h3>${title}</h3><div class="tag-list">${btns}</div></section>`;
    };

    const refs = shardData.references || [];
    const refsHtml = refs.length
      ? `<p class="ref-help">Links open Internet Archive snapshots of the original sources when available.</p>` +
        `<ol class="ref-list">${refs.map((r) => `<li>${formatReference(r)}</li>`).join('')}</ol>`
      : '<p class="muted small">No references.</p>';

    const shareUrl = location.origin + location.pathname + eventHref(ev.id);
    const bodyHTML = String(shardData.body || '')
      .split(/\n+/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => `<p>${highlightHTML(p, tokens)}</p>`)
      .join('') || '<p class="muted">No text.</p>';

    return (
      `<h2 id="detail-title">${escapeHtml(ev.title)}</h2>` +
      '<div class="detail-dates">' +
        `<span class="detail-date-normalized">${escapeHtml(dateNorm)}</span>` +
        (ev.dateText ? `<span class="detail-date-original">Original date: ${escapeHtml(ev.dateText)}</span>` : '') +
      '</div>' +
      `<div class="detail-badges">${badges.join('')}</div>` +
      imageHtml +
      `<div class="detail-body">${bodyHTML}</div>` +
      tagSection('Entities', ev.entities, names.entities, 'entity') +
      tagSection('Categories', ev.categories, names.categories, 'category') +
      tagSection('Timelines', ev.timelines, names.timelines, 'timeline') +
      `<section class="detail-section"><h3>References (${refs.length})</h3>${refsHtml}</section>` +
      `<div class="share-url">Permalink: <a href="${escapeAttr(eventHref(ev.id))}" id="detail-permalink-link">${escapeHtml(shareUrl)}</a></div>`
    );
  }

  function updateDetailNav() {
    const ctx = state.detailContext || state.events;
    const idx = ctx.findIndex((e) => e.id === state.detailId);
    el.detailPrev.disabled = idx <= 0;
    el.detailNext.disabled = idx < 0 || idx >= ctx.length - 1;
    if (idx >= 0) {
      const label = state.detailContextIsFiltered ? 'filtered view' : 'all events';
      el.detailPosition.textContent = `${fmtNumber(idx + 1)} / ${fmtNumber(ctx.length)} · ${label}`;
    } else {
      el.detailPosition.textContent = '';
    }
  }

  function openEvent(id, options) {
    const opts = options || {};
    const ev = state.eventById.get(id);
    if (!ev) {
      toast('Event not found');
      return;
    }
    const wasOpen = state.detailId != null;
    state.detailId = id;
    state.keyboardEventId = id;
    const inFiltered = state.filtered.some((e) => e.id === id);
    if (inFiltered) {
      state.detailContext = state.filtered;
      state.detailContextIsFiltered = true;
    } else {
      state.detailContext = state.events;
      state.detailContextIsFiltered = false;
    }
    const token = ++state.dialogCleanupToken;
    updateDetailNav();
    renderDetailLoading();
    el.detailContent.scrollTop = 0;
    const dialogInner = el.detailDialog.querySelector('.dialog-inner');
    if (dialogInner) dialogInner.scrollTop = 0;
    if (!el.detailDialog.open) {
      el.detailDialog.showModal();
      updateBodyLock();
    }
    syncUrl(opts.push === true && !wasOpen);
    fetchShard(ev.shard)
      .then((shard) => {
        if (token !== state.dialogCleanupToken || state.detailId !== id) return;
        const shardData = shard[ev.id];
        if (!shardData) throw new Error('Event missing from shard');
        el.detailContent.innerHTML = buildDetailHTML(ev, shardData);
      })
      .catch((err) => {
        if (token !== state.dialogCleanupToken) return;
        el.detailContent.innerHTML =
          `<h2 id="detail-title">${escapeHtml(ev.title)}</h2>` +
          '<p class="muted">Could not load the full body of this event. ' +
          'Check that the data pipeline has been run (<code>python3 data/build_web_data.py</code>).</p>';
      });
  }

  function closeDetail() {
    if (el.detailDialog.open) el.detailDialog.close();
  }

  function navigateDetail(delta) {
    if (!state.detailId) return;
    const ctx = state.detailContext || state.events;
    const idx = ctx.findIndex((e) => e.id === state.detailId);
    if (idx < 0) return;
    const next = ctx[idx + delta];
    if (next) openEvent(next.id, { push: false });
  }

  // ------------------------------------------------------------------
  // Entity explorer
  // ------------------------------------------------------------------
  function loadIndices() {
    if (state.indices) return Promise.resolve(state.indices);
    if (state.indicesPromise) return state.indicesPromise;
    state.indicesPromise = fetch(dataUrl('indices.json'))
      .then((res) => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then((data) => {
        state.indices = data;
        const stats = state.data.entities.map((name, id) => ({
          id,
          name,
          count: data.entities[id] ? data.entities[id].length : 0
        }));
        stats.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
        state.entityStats = stats;
        return data;
      })
      .catch((err) => {
        state.indicesPromise = null;
        throw err;
      });
    return state.indicesPromise;
  }

  function renderEntityList(query) {
    if (!state.entityStats) return;
    const q = normalizeFold(String(query || '').trim());
    const matches = q
      ? state.entityStats.filter((e) => normalizeFold(e.name).includes(q))
      : state.entityStats;
    const limit = 100;
    const shown = matches.slice(0, limit);
    el.entityListStatus.textContent = q
      ? `${fmtNumber(matches.length)} ${matches.length === 1 ? 'entity' : 'entities'}` +
        (matches.length > limit ? ` (showing ${limit})` : '')
      : `${fmtNumber(state.entityStats.length)} entities sorted by number of events`;
    el.entityList.innerHTML = shown.map((e) =>
      `<button type="button" class="entity-item${e.id === state.entitySelectedId ? ' is-active' : ''}" ` +
      `data-entity-id="${e.id}" title="${escapeAttr(e.name)}: ${fmtNumber(e.count)} events">` +
      `<span>${escapeHtml(e.name)}</span><span class="n">${fmtNumber(e.count)}</span></button>`
    ).join('');
    if (!shown.length) {
      el.entityList.innerHTML = '<p class="muted small">No matches.</p>';
    }
  }

  function selectEntity(entityId, options) {
    if (!state.indices) return;
    const opts = options || {};
    state.entitySelectedId = entityId;
    if (!opts.keepShowCount) state.entityShowCount = 30;
    const items = el.entityList.querySelectorAll('.entity-item');
    items.forEach((b) => b.classList.toggle('is-active', Number(b.dataset.entityId) === entityId));
    renderEntityDetail(entityId);
  }

  function renderEntityDetail(entityId) {
    const data = state.indices;
    if (!data) return;
    const name = state.data.entities[entityId];
    const eventIds = data.entities[entityId] || [];
    const events = eventIds.map((idx) => state.events[idx]).filter(Boolean);
    const catCounts = new Map();
    const tlCounts = new Map();
    const related = new Map();
    for (const ev of events) {
      for (const c of ev.categories) catCounts.set(c, (catCounts.get(c) || 0) + 1);
      for (const t of ev.timelines) tlCounts.set(t, (tlCounts.get(t) || 0) + 1);
      for (const eid of ev.entities) {
        if (eid === entityId) continue;
        related.set(eid, (related.get(eid) || 0) + 1);
      }
    }
    const topRelated = Array.from(related.entries())
      .sort((a, b) => b[1] - a[1] || state.data.entities[a[0]].localeCompare(state.data.entities[b[0]]))
      .slice(0, 18);
    const topCats = Array.from(catCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const topTls = Array.from(tlCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const shown = events.slice(0, state.entityShowCount);
    const relatedHtml = topRelated.length
      ? topRelated.map(([id, n]) =>
          `<button type="button" class="related-btn" data-related-entity="${id}" ` +
          `title="${escapeAttr(state.data.entities[id])}: ${fmtNumber(n)} shared events with ${escapeAttr(name)}">` +
          `${escapeHtml(state.data.entities[id])}<b>${fmtNumber(n)}</b></button>`
        ).join('')
      : '<p class="muted small">No related entities.</p>';
    const catHtml = topCats.length
      ? topCats.map(([id, n]) =>
          `<button type="button" class="related-btn" data-related-category="${escapeAttr(state.data.categories[id])}" ` +
          `title="Filter by category">${escapeHtml(state.data.categories[id])}<b>${fmtNumber(n)}</b></button>`
        ).join('')
      : '<p class="muted small">No categories.</p>';
    const eventsHtml = shown.map((ev) => {
      const date = formatNormalizedDate(ev, { short: true, withTime: false });
      return `<button type="button" class="entity-event" data-entity-event="${escapeAttr(ev.id)}" title="${escapeAttr(ev.title)}">` +
        `<span class="d">${escapeHtml(date)}</span><span>${escapeHtml(ev.title)}</span></button>`;
    }).join('');
    el.entityDetail.innerHTML =
      `<h3>${escapeHtml(name)}</h3>` +
      `<p class="muted small">${fmtNumber(events.length)} event${events.length === 1 ? '' : 's'} · entity #${entityId + 1} in the index</p>` +
      '<div class="entity-actions">' +
        `<button type="button" class="btn btn-small btn-primary" data-entity-filter="${escapeAttr(name)}">Filter timeline by this entity</button>` +
      '</div>' +
      `<h4>Related entities (shared events)</h4><div class="related-list">${relatedHtml}</div>` +
      `<h4>Top categories</h4><div class="related-list">${catHtml}</div>` +
      (topTls.length ? `<h4>Timelines</h4><div class="related-list">${topTls.map(([id, n]) => `<span class="related-btn" style="cursor:default">${escapeHtml(state.data.timelines[id])}<b>${fmtNumber(n)}</b></span>`).join('')}</div>` : '') +
      `<h4>Events for this entity (${fmtNumber(events.length)})</h4>` +
      `<div class="entity-events">${eventsHtml || '<p class="muted small">No events.</p>'}</div>` +
      (events.length > state.entityShowCount
        ? `<div style="margin-top:.6rem"><button type="button" class="btn btn-small" id="entity-show-more">Show more events (${fmtNumber(events.length - state.entityShowCount)} remaining)</button></div>`
        : '');
  }

  async function openEntities(preferredName) {
    if (!el.entitiesDialog.open) {
      el.entitiesDialog.showModal();
      updateBodyLock();
    }
    el.entityDetail.innerHTML = '<p class="muted">Loading entity index…</p>';
    try {
      await loadIndices();
    } catch (err) {
      el.entityDetail.innerHTML = '<p class="muted">Could not load the entity index.</p>';
      return;
    }
    const pref = preferredName || state.filters.entity || '';
    let selectedName = pref;
    if (!selectedName && state.entityStats && state.entityStats.length) selectedName = state.entityStats[0].name;
    let selectedId = null;
    if (selectedName) {
      const exact = state.entityNameLowerToId.get(selectedName.toLowerCase());
      if (exact != null) selectedId = exact;
      else if (state.entityStats.length) selectedId = state.entityStats[0].id;
    }
    state.entitySelectedId = selectedId;
    renderEntityList(el.entitySearch.value);
    if (selectedId != null) {
      selectEntity(selectedId);
      const item = el.entityList.querySelector(`[data-entity-id="${selectedId}"]`);
      if (item) item.scrollIntoView({ block: 'nearest' });
    } else {
      el.entityDetail.innerHTML = '<p class="muted">Select an entity to see its events and related entities.</p>';
    }
  }

  function handleEntityEventClick(ev) {
    if (!state.indices) return;
    if (ev.target.closest('#entity-show-more')) {
      state.entityShowCount += 30;
      if (state.entitySelectedId != null) renderEntityDetail(state.entitySelectedId);
      return;
    }
    const filterBtn = ev.target.closest('[data-entity-filter]');
    if (filterBtn) {
      const name = filterBtn.dataset.entityFilter;
      state.filters.entity = name;
      state.entitySelectedId = state.entityNameLowerToId.get(name.toLowerCase());
      el.entitiesDialog.close();
      updateBodyLock();
      applyFilters();
      scrollToElement($('timeline-section'));
      return;
    }
    const related = ev.target.closest('[data-related-entity]');
    if (related) {
      selectEntity(Number(related.dataset.relatedEntity));
      return;
    }
    const relatedCat = ev.target.closest('[data-related-category]');
    if (relatedCat) {
      state.filters.category = relatedCat.dataset.relatedCategory;
      el.entitiesDialog.close();
      updateBodyLock();
      applyFilters();
      scrollToElement($('timeline-section'));
      return;
    }
    const item = ev.target.closest('[data-entity-event]');
    if (item) {
      openEvent(item.dataset.entityEvent, { push: true });
    }
  }

  // ------------------------------------------------------------------
  // Export
  // ------------------------------------------------------------------
  function exportRow(ev) {
    const names = state.data;
    const joinNames = (ids, arr) => ids.map((id) => arr[id]).join('; ');
    return {
      id: ev.id,
      title: ev.title,
      date_start: ev.start,
      date_end: ev.end,
      date_precision: PRECISION_CODES[ev.p],
      date_relation: RELATION_CODES[ev.r],
      time_start: ev.time || '',
      date_text: ev.dateText,
      date_confidence: ev.confidence,
      date_inferred: ev.inferred,
      excerpt: ev.excerpt,
      image: ev.img || '',
      image_available: !!ev.imgOk,
      entities: joinNames(ev.entities, names.entities),
      categories: joinNames(ev.categories, names.categories),
      timelines: joinNames(ev.timelines, names.timelines),
      sources: joinNames(ev.domains, names.domains)
    };
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function csvEscape(value) {
    const s = String(value == null ? '' : value);
    return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportFiltered(format) {
    const rows = state.filtered;
    if (!rows.length) {
      toast('No events to export with the current filters');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const rowsOut = rows.map(exportRow);
    if (format === 'json') {
      const payload = {
        exported_at: new Date().toISOString(),
        count: rowsOut.length,
        total_events: state.events.length,
        query: state.query.trim() || null,
        filters: {
          from: state.filters.from || null,
          to: state.filters.to || null,
          category: state.filters.category || null,
          entity: state.filters.entity || null,
          domain: state.filters.domain || null
        },
        events: rowsOut
      };
      downloadBlob(
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' }),
        `911-timeline-${stamp}.json`
      );
    } else {
      const headers = [
        'id', 'title', 'date_start', 'date_end', 'date_precision', 'date_relation',
        'time_start', 'date_text', 'date_confidence', 'date_inferred', 'excerpt',
        'image', 'image_available', 'entities', 'categories', 'timelines', 'sources'
      ];
      const lines = [headers.join(',')];
      for (const row of rowsOut) {
        lines.push(headers.map((h) => csvEscape(typeof row[h] === 'boolean' ? (row[h] ? 'true' : 'false') : row[h])).join(','));
      }
      downloadBlob(
        new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
        `911-timeline-${stamp}.csv`
      );
    }
    toast(`${fmtNumber(rowsOut.length)} event${rowsOut.length === 1 ? '' : 's'} exported (${format.toUpperCase()})`);
  }

  // ------------------------------------------------------------------
  // Theme & keyboard
  // ------------------------------------------------------------------
  function updateThemeButton() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    el.themeToggle.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    el.themeToggle.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  }

  function toggleTheme() {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('911-theme', next); } catch (e) {}
    updateThemeButton();
  }

  function isTypingTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
  }

  // ------------------------------------------------------------------
  // Initialization & events
  // ------------------------------------------------------------------
  function bindElements() {
    const ids = [
      'topbar', 'theme-toggle', 'theme-icon', 'open-stats', 'open-entities', 'open-about', 'open-license', 'random-btn', 'toggle-filters',
      'search-input', 'search-clear', 'search-status', 'filters-count',
      'clear-filters', 'filter-from', 'filter-to',
      'filter-category', 'filter-entity', 'entity-datalist',
      'entity-explore-link', 'active-filters',
      'metric-row', 'stats-subtitle', 'global-totals', 'year-chart', 'month-chart',
      'month-chart-title', 'month-chart-note', 'precision-chart', 'relation-chart',
      'top-entities', 'top-categories', 'top-timelines', 'top-domains',
      'result-count', 'query-highlight', 'year-nav', 'timeline', 'empty-state',
      'empty-clear', 'expand-all', 'collapse-all', 'export-json', 'export-csv',
      'detail-dialog', 'detail-content', 'detail-prev', 'detail-next',
      'detail-position', 'detail-permalink', 'detail-close',
      'entities-dialog', 'entities-close', 'entity-search', 'entity-list-status',
      'entity-list', 'entity-detail',
      'stats-dialog', 'stats-close', 'license-dialog', 'license-close',
      'about-dialog', 'about-close', 'about-stats', 'toast'
    ];
    ids.forEach((id) => { el[id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = $(id); });
    // aliases with explicit names used above
    el.filterFrom = $('filter-from');
    el.filterTo = $('filter-to');
    el.filterCategory = $('filter-category');
    el.filterEntity = $('filter-entity');
    el.searchInput = $('search-input');
    el.searchClear = $('search-clear');
    el.searchStatus = $('search-status');
    el.moreStats = $('more-stats');
    el.activeFilters = $('active-filters');
    el.emptyState = $('empty-state');
    el.resultCount = $('result-count');
    el.queryHighlight = $('query-highlight');
    el.yearNav = $('year-nav');
    el.timeline = $('timeline');
    el.yearChart = $('year-chart');
    el.monthChart = $('month-chart');
    el.monthChartTitle = $('month-chart-title');
    el.monthChartNote = $('month-chart-note');
    el.precisionChart = $('precision-chart');
    el.relationChart = $('relation-chart');
    el.topEntities = $('top-entities');
    el.topCategories = $('top-categories');
    el.topTimelines = $('top-timelines');
    el.topDomains = $('top-domains');
    el.metricRow = $('metric-row');
    el.globalTotals = $('global-totals');
    el.filtersCount = $('filters-count');
    el.aboutStats = $('about-stats');
    el.detailDialog = $('detail-dialog');
    el.detailContent = $('detail-content');
    el.detailPrev = $('detail-prev');
    el.detailNext = $('detail-next');
    el.detailPosition = $('detail-position');
    el.detailPermalink = $('detail-permalink');
    el.detailClose = $('detail-close');
    el.entitiesDialog = $('entities-dialog');
    el.entitiesClose = $('entities-close');
    el.entitySearch = $('entity-search');
    el.entityListStatus = $('entity-list-status');
    el.entityList = $('entity-list');
    el.entityDetail = $('entity-detail');
    el.aboutDialog = $('about-dialog');
    el.aboutClose = $('about-close');
    el.statsDialog = $('stats-dialog');
    el.statsClose = $('stats-close');
    el.openStats = $('open-stats');
    el.jump911 = $('jump-911');
    el.licenseDialog = $('license-dialog');
    el.licenseClose = $('license-close');
    el.openLicense = $('open-license');
    el.toast = $('toast');
    el.themeToggle = $('theme-toggle');
    el.themeIcon = $('theme-icon');
  }

  function populateFilterOptions() {
    const stats = state.stats || {};
    const orderMap = (list, items) => {
      const freq = new Map((list || []).map(([name, count]) => [name, count]));
      return items.slice().sort((a, b) => (freq.get(b) || 0) - (freq.get(a) || 0) || a.localeCompare(b));
    };
    const categories = orderMap(stats.topCategories, state.data.categories);

    el.filterCategory.innerHTML = '<option value="">All categories</option>' +
      categories.map((c) => `<option value="${escapeAttr(c)}">${escapeHtml(c)}</option>`).join('');

    const datalistFrag = document.createDocumentFragment();
    state.data.entities.forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      datalistFrag.appendChild(opt);
    });
    el.entityDatalist.appendChild(datalistFrag);

    state.entityNameToId = new Map();
    state.entityNameLowerToId = new Map();
    state.data.entities.forEach((name, i) => {
      state.entityNameToId.set(name, i);
      state.entityNameLowerToId.set(name.toLowerCase(), i);
    });
    state.normalizedEntityNames = null;
  }

  function attachEvents() {
    // Theme
    el.themeToggle.addEventListener('click', toggleTheme);
    updateThemeButton();

    // Collapsible filter panel
    const layoutEl = document.querySelector('.layout');
    const setFiltersHidden = (hidden, persist) => {
      if (!layoutEl || !el.toggleFilters) return;
      layoutEl.classList.toggle('filters-hidden', hidden);
      const label = hidden ? 'Show filters' : 'Hide filters';
      el.toggleFilters.setAttribute('aria-label', label);
      el.toggleFilters.title = label;
      el.toggleFilters.setAttribute('aria-expanded', hidden ? 'false' : 'true');
      if (persist) {
        try { localStorage.setItem('911-filters-hidden', hidden ? '1' : '0'); } catch (e) {}
      }
    };
    let filtersHidden = false;
    try { filtersHidden = localStorage.getItem('911-filters-hidden') === '1'; } catch (e) {}
    setFiltersHidden(filtersHidden, false);
    if (el.toggleFilters) {
      el.toggleFilters.addEventListener('click', () => {
        setFiltersHidden(!layoutEl.classList.contains('filters-hidden'), true);
      });
    }

    // Dialogs open/close
    el.openEntities = $('open-entities');
    el.openAbout = $('open-about');
    if (el.openStats) el.openStats.addEventListener('click', () => {
      if (!el.statsDialog.open) { el.statsDialog.showModal(); updateBodyLock(); }
    });
    if (el.statsClose) el.statsClose.addEventListener('click', () => el.statsDialog.close());
    if (el.openEntities) el.openEntities.addEventListener('click', () => openEntities());
    if (el.openAbout) el.openAbout.addEventListener('click', () => {
      if (!el.aboutDialog.open) { el.aboutDialog.showModal(); updateBodyLock(); }
    });
    if (el.openLicense) el.openLicense.addEventListener('click', () => {
      if (!el.licenseDialog.open) { el.licenseDialog.showModal(); updateBodyLock(); }
    });
    if (el.licenseClose) el.licenseClose.addEventListener('click', () => el.licenseDialog.close());
    document.querySelectorAll('[data-open-about]').forEach((b) =>
      b.addEventListener('click', () => {
        if (!el.aboutDialog.open) { el.aboutDialog.showModal(); updateBodyLock(); }
      })
    );
    el.aboutClose.addEventListener('click', () => el.aboutDialog.close());
    el.entitiesClose.addEventListener('click', () => el.entitiesDialog.close());
    el.entityExploreLink = $('entity-explore-link');
    if (el.entityExploreLink) el.entityExploreLink.addEventListener('click', () => openEntities());

    [el.detailDialog, el.entitiesDialog, el.aboutDialog, el.statsDialog, el.licenseDialog].forEach((dialog) => {
      dialog.addEventListener('click', (e) => {
        if (e.target === dialog) dialog.close();
      });
      dialog.addEventListener('close', updateBodyLock);
    });

    el.detailClose.addEventListener('click', closeDetail);
    el.detailDialog.addEventListener('close', () => {
      if (state.detailId) {
        state.detailId = null;
        state.detailContext = null;
        state.detailContextIsFiltered = false;
        syncUrl(false);
      }
    });
    el.detailPrev.addEventListener('click', () => navigateDetail(-1));
    el.detailNext.addEventListener('click', () => navigateDetail(1));
    el.detailPermalink.addEventListener('click', () => {
      if (!state.detailId) return;
      const p = paramsFromState(false);
      p.set('event', state.detailId);
      const url = location.origin + location.pathname + '?' + p.toString();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(
          () => toast('Permalink copied'),
          () => toast(url)
        );
      } else {
        window.prompt('Permalink', url);
      }
    });

    // Detail image error fallback
    el.detailContent.addEventListener('error', (e) => {
      const target = e.target;
      if (target && target.matches && target.matches('img[data-detail-img]')) {
        const fig = target.closest('figure');
        if (fig) {
          const box = document.createElement('div');
          box.className = 'detail-image-missing';
          box.textContent = 'Could not load the image; the file may be missing from the build.';
          fig.replaceWith(box);
        }
      }
    }, true);

    // Detail tag clicks
    el.detailContent.addEventListener('click', (e) => {
      const btn = e.target.closest('.tag-btn');
      if (!btn) return;
      const type = btn.dataset.tagType;
      const value = btn.dataset.tagValue;
      if (!type || !value) return;
      if (type === 'entity') state.filters.entity = value;
      else if (type === 'category') state.filters.category = value;
      if (el.entitiesDialog.open) el.entitiesDialog.close();
      closeDetail();
      applyFilters();
      scrollToElement($('timeline-section'));
    });

    // Timeline card image fallback (capture because error doesn't bubble)
    el.timeline.addEventListener('error', (e) => {
      const target = e.target;
      if (target && target.matches && target.matches('img[data-fallback]')) {
        const thumb = target.closest('.event-thumb');
        if (thumb) {
          thumb.classList.add('is-broken');
          let missing = thumb.querySelector('.thumb-missing');
          if (!missing) {
            missing = document.createElement('span');
            missing.className = 'thumb-missing';
            missing.textContent = 'Image unavailable';
            thumb.appendChild(missing);
          }
        }
      }
    }, true);

    // Timeline delegation
    el.timeline.addEventListener('click', (e) => {
      const link = e.target.closest('a.event-link, a.event-thumb');
      if (link) {
        e.preventDefault();
        const card = link.closest('.event-card');
        const id = card && card.dataset.id;
        if (id) openEvent(id, { push: true });
      }
    });
    el.yearNav.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-year]');
      if (btn) openYear(btn.dataset.year);
    });
    if (el.jump911) el.jump911.addEventListener('click', jumpToSeptember11);
    let activeYearRaf = null;
    window.addEventListener('scroll', () => {
      if (activeYearRaf) return;
      activeYearRaf = requestAnimationFrame(() => {
        activeYearRaf = null;
        updateActiveYear();
      });
    }, { passive: true });

    el.yearNav.addEventListener('wheel', (e) => {
      // Only the horizontal mobile variant scrolls sideways with the wheel.
      if (!window.matchMedia || !window.matchMedia('(max-width: 1020px)').matches) return;
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (el.yearNav.scrollWidth <= el.yearNav.clientWidth) return;
      e.preventDefault();
      el.yearNav.scrollLeft += e.deltaY;
    }, { passive: false });
    el.expandAll.addEventListener('click', () => {
      state.currentGroups.forEach((g) => toggleYear(g, true));
    });
    el.collapseAll.addEventListener('click', () => {
      state.currentGroups.forEach((g) => toggleYear(g, false));
    });

    // Search
    el.searchInput.addEventListener('focus', () => {
      loadSearchIndex().catch(() => {});
    });
    el.searchInput.addEventListener('input', () => {
      state.query = el.searchInput.value;
      el.searchClear.hidden = !el.searchInput.value;
      state.searchSet = null;
      state.searchForQuery = null;
      state.activeSearchTokens = [];
      state.searchLoading = false;
      state.searchError = false;
      state.searchStatus = '';
      updateQueryNote();
      clearTimeout(searchTimer);
      const raw = el.searchInput.value;
      if (!raw.trim()) {
        el.searchClear.hidden = true;
        state.searchStatus = '';
        setSearchStatus('');
        applyFilters();
        return;
      }
      const tokens = queryTokens(raw);
      if (!tokens.length) {
        state.searchStatus = 'Type at least 2 letters (or a number) to search.';
        setSearchStatus(state.searchStatus);
        updateQueryNote();
        applyFilters();
        return;
      }
      setSearchStatus('Typing…');
      searchTimer = setTimeout(() => {
        performSearch(raw);
      }, 220);
    });
    el.searchClear.addEventListener('click', clearSearch);

    // Filters
    el.filterFrom.addEventListener('change', () => { state.filters.from = el.filterFrom.value; applyFilters(); });
    el.filterTo.addEventListener('change', () => { state.filters.to = el.filterTo.value; applyFilters(); });
    el.filterCategory.addEventListener('change', () => { state.filters.category = el.filterCategory.value; applyFilters(); });
    el.filterEntity.addEventListener('input', () => {
      clearTimeout(entityFilterTimer);
      const value = el.filterEntity.value;
      entityFilterTimer = setTimeout(() => {
        state.filters.entity = value.trim();
        applyFilters();
      }, 220);
    });
    el.filterEntity.addEventListener('change', () => {
      clearTimeout(entityFilterTimer);
      state.filters.entity = el.filterEntity.value.trim();
      applyFilters();
    });
    el.clearFilters.addEventListener('click', clearAllFilters);
    el.emptyClear.addEventListener('click', clearAllFilters);

    el.activeFilters.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-filter]');
      if (btn) removeFilter(btn.dataset.removeFilter);
    });

    // Stats click delegation
    $('stats-panel').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-stat-action]');
      if (!btn) return;
      handleStatClick(btn.dataset.statAction, btn.dataset.value);
      if (el.statsDialog && el.statsDialog.open) {
        el.statsDialog.close();
        updateBodyLock();
      }
      scrollToElement($('timeline-section'));
    });

    // Export / random
    el.exportJson = $('export-json');
    el.exportCsv = $('export-csv');
    if (el.exportJson) el.exportJson.addEventListener('click', () => exportFiltered('json'));
    if (el.exportCsv) el.exportCsv.addEventListener('click', () => exportFiltered('csv'));
    $('random-btn').addEventListener('click', () => {
      const pool = state.filtered.length ? state.filtered : [];
      if (!pool.length) {
        toast('No events in the current view');
        return;
      }
      const pick = pool[Math.floor(Math.random() * pool.length)];
      openEvent(pick.id, { push: true });
    });

    // Entity dialog
    el.entitySearch.addEventListener('input', () => {
      clearTimeout(entitySearchTimer);
      entitySearchTimer = setTimeout(() => renderEntityList(el.entitySearch.value), 120);
    });
    el.entityList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-entity-id]');
      if (!btn) return;
      selectEntity(Number(btn.dataset.entityId));
    });
    el.entityDetail.addEventListener('click', handleEntityEventClick);

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(e.target) && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        el.searchInput.focus();
        el.searchInput.select();
        return;
      }
      if (e.key === 'Escape' && document.activeElement === el.searchInput && el.searchInput.value) {
        e.preventDefault();
        clearSearch();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      const next = e.key === 'ArrowDown' || e.key === 'j';
      const prev = e.key === 'ArrowUp' || e.key === 'k';
      if (!next && !prev) return;
      const openDialog = document.querySelector('dialog[open]');
      if (openDialog) {
        if (openDialog === el.detailDialog) {
          e.preventDefault();
          navigateDetail(next ? 1 : -1);
        }
        return;
      }
      e.preventDefault();
      focusEventByDelta(next ? 1 : -1);
    });

    // Popstate (back/forward)
    window.addEventListener('popstate', async () => {
      urlLock = true;
      const params = new URLSearchParams(location.search);
      const eventId = applyParamsToState(params);
      syncControls();
      if (state.query.trim()) {
        const tokens = queryTokens(state.query.trim());
        if (tokens.length) {
          try {
            await loadSearchIndex();
            state.searchSet = buildSearchSet(tokens);
            state.searchForQuery = state.query.trim();
            state.activeSearchTokens = tokens;
          } catch (err) {
            state.searchSet = null;
          }
        }
      } else {
        state.searchSet = null;
        state.searchForQuery = null;
        state.activeSearchTokens = [];
      }
      urlLock = false;
      applyFilters({ skipUrl: true });
      if (eventId) openEvent(eventId, { push: false });
      else if (el.detailDialog.open) el.detailDialog.close();
    });

    // Keep sticky offsets accurate
    const topbar = $('topbar');
    const timelineSticky = $('timeline-sticky');
    if (topbar) {
      const update = () => {
        document.documentElement.style.setProperty('--sticky-top', topbar.offsetHeight + 'px');
        if (timelineSticky) {
          document.documentElement.style.setProperty('--timeline-sticky-h', timelineSticky.offsetHeight + 'px');
        }
      };
      update();
      if (window.ResizeObserver) {
        const ro = new ResizeObserver(update);
        ro.observe(topbar);
        if (timelineSticky) ro.observe(timelineSticky);
      }
      window.addEventListener('resize', update);
    }

    // Theme preference listener when user has not chosen manually
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener && mq.addEventListener('change', (event) => {
        try {
          if (!localStorage.getItem('911-theme')) {
            document.documentElement.setAttribute('data-theme', event.matches ? 'dark' : 'light');
            updateThemeButton();
          }
        } catch (e) {}
      });
    }
  }

  function renderGlobalStats(stats) {
    if (!stats) return;
    const t = stats.totals;
    const parts = [
      `${fmtNumber(t.events)} events`,
      `${fmtNumber(t.references)} references`,
      `${fmtNumber(t.entities)} entities`
    ];
    el.globalTotals.textContent = 'Full dataset: ' + parts.join(' · ');
    if (el.aboutStats) {
      el.aboutStats.textContent =
        `${fmtNumber(t.events)} events · ${fmtNumber(t.references)} references · ` +
        `${fmtNumber(t.entities)} entities · ${fmtNumber(t.categories)} categories · ` +
        `${fmtNumber(t.timelines)} timelines · ${fmtNumber(t.domains)} source domains · ` +
        `${fmtNumber(t.withImageFile)} images available (${fmtNumber(Math.max(0, t.withImage - t.withImageFile))} image references missing a file).`;
    }
  }

  async function init() {
    bindElements();
    attachEvents();
    try {
      const [indexRes, statsRes] = await Promise.all([
        fetch(dataUrl('index.json')),
        fetch(dataUrl('stats.json')).catch(() => null)
      ]);
      if (!indexRes.ok) throw new Error('Could not load data/index.json (HTTP ' + indexRes.status + ')');
      const index = await indexRes.json();
      state.data = index;
      state.events = index.events.map(mapEvent);
      state.eventById = new Map(state.events.map((e) => [e.id, e]));
      state.allYears = Array.from(new Set(state.events.map((e) => e.start.slice(0, 4)))).sort();
      if (statsRes && statsRes.ok) {
        try { state.stats = await statsRes.json(); } catch (e) { state.stats = null; }
      }
      renderGlobalStats(state.stats);
      populateFilterOptions();

      // Populate default stats.json values for fallback / no-filter summary
      const params = new URLSearchParams(location.search);
      const deepEventId = applyParamsToState(params);
      syncControls();

      el.resultCount.textContent = 'Loading timeline…';

      // If a query is present in the URL, load search index before first paint.
      if (state.query.trim()) {
        const tokens = queryTokens(state.query.trim());
        if (tokens.length) {
          try {
            await loadSearchIndex();
            state.searchSet = buildSearchSet(tokens);
            state.searchForQuery = state.query.trim();
            state.activeSearchTokens = tokens;
            state.searchLoading = false;
          } catch (err) {
            state.searchError = true;
            state.searchStatus = 'Could not load the search index.';
          }
        }
      }

      applyFilters({ skipUrl: true });
      if (deepEventId) {
        openEvent(deepEventId, { push: false });
      }
      // Ensure URL canonicalized without losing deep link event
      urlLock = false;
      syncUrl(false);
    } catch (err) {
      el.resultCount.textContent = 'Error loading data';
      el.timeline.innerHTML =
        '<div class="empty-state"><h3>Could not load the data</h3>' +
        '<p>Run <code>python3 data/build_web_data.py</code> to generate <code>web/data/</code> and serve the <code>web/</code> folder over HTTP.</p></div>';
      el.emptyState.hidden = true;
      console.error(err);
    }
  }

  // Expose some hooks for manual debugging / verification
  window.__911 = { state, applyFilters, openEvent, openEntities, clearAllFilters, performSearch };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
