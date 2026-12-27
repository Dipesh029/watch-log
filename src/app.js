const KEY = 'watchlog.v1';
const SNAPSHOT_KEY = 'watchlog.v1.pre-update';
const TYPES = ['movie', 'tv', 'anime', 'manga'];
const LABELS = { movie: 'Movie', tv: 'TV show', anime: 'Anime', manga: 'Manga' };
const $ = id => document.getElementById(id);
const MAX = { file: 10 * 1024 * 1024, titles: 5000, title: 200, note: 5000, seasons: 60, perTitle: 2000, records: 50000, declared: 100000, views: 200, chapters: 100000 };

let items = [];
let storedRaw = null;      // exact text last read from or written to storage
let readOnly = false;      // set when stored data cannot be safely rewritten
let filter = 'all';
let expanded = null;
let draft = {};            // unsaved edit-form values for the open card
let pending = null;        // validated import awaiting a choice
let pendingList = null;    // parsed notes list awaiting confirmation

/* ---------- helpers ---------- */
const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isSeries = item => item.type === 'tv' || item.type === 'anime';
// A real calendar date: 31 February is rejected.
function isDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2100 && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}
// Older data may hold an empty value, a timestamp or a full ISO date and time.
const isStamp = v => v == null || v === '' || (typeof v === 'number' && v >= 0 && v < 4102444800000)
  || (typeof v === 'string' && isDate(v.slice(0, 10)) && (v.length === 10 || (v[10] === 'T' && !Number.isNaN(Date.parse(v)))));
const later = (a, b) => (typeof a === 'string' && a > b ? a : b);
const thisYear = () => new Date().getFullYear();
const uid = () => globalThis.crypto?.randomUUID?.() || `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const logDate = () => $('logDate').value || today();
// Older data may hold millisecond timestamps or date-times. Both become YYYY-MM-DD.
function dayOf(value) {
  if (value == null || value === '' || (typeof value === 'string' && value.length === 10)) return value;
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtDate(value) {
  if (typeof value !== 'string' || !value) return 'date unknown';
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
  return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
function el(tag, attrs = {}, text) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, action, attrs = {}) {
  const b = el('button', { type: 'button', ...attrs }, text);
  b.addEventListener('click', action);
  return b;
}
let toastTimer;
function toast(message, isError = false) {
  const t = $('toast');
  t.textContent = message;
  t.className = isError ? 'show error' : 'show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, isError ? 7000 : 2500);
}

/* ---------- validation ---------- */
// Refuses keys that can alter object prototypes, and absurdly nested data.
function checkShape(value, depth = 0) {
  if (!value || typeof value !== 'object') return;
  if (depth > 6) throw new Error('data nested too deeply');
  for (const key of Object.keys(value)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error('a forbidden property name');
    checkShape(value[key], depth + 1);
  }
}
const inRange = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const amount = n => (typeof n === 'number' || (typeof n === 'string' && n.trim() !== '')) && Number(n) >= 0 && Number(n) <= MAX.chapters;

// Validates every title and returns copies. Nothing is truncated or repaired silently.
function parseLibrary(data) {
  if (isObject(data) && data.schemaVersion !== undefined && ![1, 2].includes(data.schemaVersion)) throw new Error('Unsupported backup version.');
  const list = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(list)) throw new Error('No list of titles found.');
  if (list.length > MAX.titles) throw new Error(`More than ${MAX.titles} titles.`);
  const ids = new Set();
  let records = 0;
  let declared = 0;
  return list.map((source, index) => {
    const fail = what => { throw new Error(`Title ${index + 1} has ${what}.`); };
    if (!isObject(source)) fail('an invalid entry');
    try { checkShape(source); } catch (error) { fail(error.message); }
    if (typeof source.title !== 'string' || !source.title.trim()) fail('no title');
    if (source.title.length > MAX.title) fail('a title that is too long');
    if (!TYPES.includes(source.type)) fail('an unknown category');
    const item = structuredClone(source);
    if (item.id != null && !['string', 'number'].includes(typeof item.id)) fail('an invalid ID');
    item.id = item.id || item.id === 0 ? String(item.id) : uid();
    if (item.id.length > 100) fail('an invalid ID');
    if (ids.has(item.id)) fail('a duplicate ID');
    ids.add(item.id);
    if (item.note != null && (typeof item.note !== 'string' || item.note.length > MAX.note)) fail('an invalid or too long note');
    for (const key of ['korean', 'favorite', 'done', 'stopped']) if (item[key] !== undefined && typeof item[key] !== 'boolean') fail(`an invalid “${key}” value`);
    if (item.rating != null && !(typeof item.rating === 'number' && item.rating >= 0 && item.rating <= 5)) fail('an invalid rating');
    if (item.released != null && !inRange(item.released, 1870, 2100)) fail('an invalid release year');
    if (item.year != null && item.year !== 0 && !inRange(Number(item.year), 1900, 2100)) fail('an invalid watched year');
    for (const key of ['date', 'last', 'added']) {
      if (!isStamp(item[key])) fail('an invalid date');
      if (item[key] !== undefined) item[key] = dayOf(item[key]);
    }
    if (item.years !== undefined && !(Array.isArray(item.years) && item.years.length <= 200 && item.years.every(y => inRange(y, 1900, 2100)))) fail('invalid watched years');
    if (item.views !== undefined) {
      if (!(Array.isArray(item.views) && item.views.length <= MAX.views && item.views.every(isDate))) fail('invalid viewing dates');
      records += item.views.length;
    }
    if (isSeries(item)) {
      item.seasons ??= [];
      item.eps ??= {};
      if (!Array.isArray(item.seasons) || item.seasons.length > MAX.seasons || item.seasons.some(n => !amount(n) || !Number.isInteger(Number(n)))) fail('invalid season data');
      item.seasons = item.seasons.map(Number);
      const total = item.seasons.reduce((a, b) => a + b, 0);
      if (total > MAX.perTitle) fail(`more than ${MAX.perTitle} episodes`);
      declared += total;
      if (item.seasonNums !== undefined && !(Array.isArray(item.seasonNums) && item.seasonNums.length <= MAX.seasons && item.seasonNums.every(n => inRange(n, 0, 1000)))) fail('invalid season numbers');
      if (new Set(item.seasons.map((_, i) => item.seasonNums?.[i] ?? i + 1)).size !== item.seasons.length) fail('repeated season numbers');
      if (!isObject(item.eps)) fail('invalid episode history');
      const keys = Object.keys(item.eps);
      if (keys.length > MAX.perTitle) fail('too many episode records');
      for (const k of Object.keys(item.eps)) {
        const m = /^(\d{1,4})x(\d{1,4})$/.exec(k);
        if (!m || Number(m[1]) > 1000 || !inRange(Number(m[2]), 1, MAX.perTitle)) fail('an invalid episode number');
        if (!isStamp(item.eps[k])) fail('an invalid episode date');
      }
      // 01x01 and 1x1 are the same episode: keep one, with the earliest date.
      const eps = {};
      for (const [k, v] of Object.entries(item.eps)) {
        const key = k.split('x').map(Number).join('x');
        const date = dayOf(v);
        eps[key] = Object.hasOwn(eps, key) ? earlier(eps[key], date) : date;
      }
      item.eps = eps;
      records += Object.keys(eps).length;
    }
    if (item.type === 'manga') {
      item.read ??= 0;
      item.log ??= {};
      if (!amount(item.read)) fail('an invalid chapter count');
      item.read = Number(item.read);
      if (!isObject(item.log) || Object.entries(item.log).some(([y, n]) => !/^\d{4}$/.test(y) || !inRange(Number(y), 1900, 2100) || !amount(n))) fail('invalid reading history');
      records += Object.keys(item.log).length;
    }
    if (records > MAX.records || declared > MAX.declared) fail('too much history for one library');
    return item;
  });
}

/* ---------- storage ---------- */
function lock(message, raw) {
  readOnly = true;
  $('storageMessage').textContent = message;
  $('storageWarning').classList.remove('hidden');
  $('rawBtn').classList.toggle('hidden', !raw);
  $('startFresh').classList.toggle('hidden', !raw);
}
function load() {
  readOnly = false;
  $('storageWarning').classList.add('hidden');
  try {
    storedRaw = localStorage.getItem(KEY);
  } catch {
    lock('This browser is blocking storage, so changes cannot be saved.');
    return;
  }
  if (storedRaw === null) { items = []; return; }
  try {
    items = parseLibrary(JSON.parse(storedRaw));
  } catch (error) {
    items = [];
    lock(`Saved data could not be read (${error.message}) It has not been changed. Download a copy before doing anything else.`, storedRaw);
  }
}
// Web Locks let only one tab check and write at a time.
// Without Web Locks there is no atomic protection between tabs; a near-simultaneous save is only detected and reported.
let lastSaved = 0;
const withLock = task => (navigator.locks ? navigator.locks.request(KEY, task) : Promise.resolve().then(task));
// Write first, then update the screen. A failed or stale write changes nothing.
function commit(build, message) {
  return withLock(() => {
    if (readOnly) { toast('Not saved: storage is unavailable or unreadable.', true); return false; }
    let next;
    try {
      if (localStorage.getItem(KEY) !== storedRaw) {
        load(); render();
        toast('The library changed in another tab, so it was reloaded. Please try again.', true);
        return false;
      }
      next = build(items);
      if (!next) return false;
      try { parseLibrary(next); } catch (error) { toast(`Not saved. ${error.message}`, true); return false; }
      if (storedRaw !== null && localStorage.getItem(SNAPSHOT_KEY) === null) {
        try { localStorage.setItem(SNAPSHOT_KEY, storedRaw); } catch { /* optional safety copy */ }
      }
      const raw = JSON.stringify(next);
      localStorage.setItem(KEY, raw);
      storedRaw = raw;
      lastSaved = Date.now();
    } catch {
      toast('Not saved: browser storage is full or blocked. Download a backup.', true);
      return false;
    }
    items = next;
    if (message) toast(message);
    return true;
  });
}
// Copies only the title being changed.
async function update(id, mutate, message = 'Saved') {
  const ok = await commit(list => {
    const at = list.findIndex(i => i.id === id);
    if (at < 0) return null;
    const next = list.slice();
    next[at] = structuredClone(list[at]);
    mutate(next[at]);
    return next;
  }, message);
  render();
  return ok;
}

/* ---------- derived values ---------- */
const seasonNumber = (item, index) => item.seasonNums?.[index] ?? index + 1;
let memo = null;   // derived values, kept only while one render runs
function cached(kind, item, work) {
  if (!memo) return work(item);
  const key = memo[kind];
  if (!key.has(item)) key.set(item, work(item));
  return key.get(item);
}
const progress = item => cached('progress', item, computeProgress);
const yearsOf = item => cached('years', item, computeYears);
function computeProgress(item) {
  const keys = Object.keys(item.eps || {});
  let remaining = 0;
  let known = item.seasons.length > 0;
  item.seasons.forEach((count, i) => {
    if (!count) { known = false; return; }
    const n = seasonNumber(item, i);
    let done = 0;
    for (let e = 1; e <= count; e++) if (Object.hasOwn(item.eps, `${n}x${e}`)) done++;
    remaining += count - done;
  });
  return { watched: keys.length, remaining: known ? remaining : null };
}
const DASH = /^\s*[-–—]+\s*/;
const isKorean = item => item.korean ?? DASH.test(item.title);
const nameOf = item => item.title.replace(DASH, '').trim() || item.title;
const validYear = y => Number.isInteger(y) && y >= 1900 && y <= 2100;
// Every year a title was watched or read. A title can belong to several.
function computeYears(item) {
  const set = new Set(item.years || []);
  if (item.type === 'movie') set.add(Number(item.year));
  if (isSeries(item)) for (const v of Object.values(item.eps)) {
    if (typeof v === 'string') set.add(Number(v.slice(0, 4)));
    else if (typeof v === 'number') set.add(new Date(v).getFullYear());
  }
  if (item.type === 'manga') for (const [y, n] of Object.entries(item.log)) if (Number(n) > 0) set.add(Number(y));
  return [...set].filter(validYear).sort((a, b) => b - a);
}
// One of: 'new' (not started), 'active' (in progress), 'done' (watched or completed).
function stateOf(item) {
  if (item.stopped && isSeries(item)) return 'stopped';
  if (item.type === 'movie') return validYear(Number(item.year)) || item.done ? 'done' : 'new';
  if (item.type === 'manga') return item.done ? 'done' : item.read > 0 || yearsOf(item).length ? 'active' : 'new';
  const p = progress(item);
  if (item.done || p.remaining === 0) return 'done';
  return p.watched || yearsOf(item).length ? 'active' : 'new';
}
const STATE_LABELS = {
  movie: { new: 'To watch', done: 'Watched' },
  series: { new: 'Not started', active: 'In progress', done: 'Completed', stopped: 'Stopped' },
  manga: { new: 'Not started', active: 'Reading', done: 'Completed' },
};
const stateLabel = item => STATE_LABELS[isSeries(item) ? 'series' : item.type][stateOf(item)];
const lastActivity = item => String((item.type === 'movie' ? item.date : item.last) || yearsOf(item)[0] || '');
function status(item) {
  const years = yearsOf(item).join(', ');
  const parts = [stateLabel(item)];
  if (item.type === 'movie') {
    if (stateOf(item) === 'done') parts.push(item.date ? fmtDate(item.date) : years || 'year unknown');
    if (item.date && yearsOf(item).length > 1) parts.push(`years ${years}`);
    return parts.join(' · ');
  }
  if (item.type === 'manga') {
    if (item.read) parts.push(`Chapter ${item.read}`);
    if (item.last) parts.push(`last read ${fmtDate(item.last)}`);
  } else {
    const p = progress(item);
    const total = item.seasons.reduce((a, b) => a + b, 0);
    if (p.remaining !== null) parts.push(`${total - p.remaining}/${total} episodes`);
    else if (p.watched) parts.push(`${p.watched} episodes, total unknown`);
  }
  if (years) parts.push(years);
  return parts.join(' · ');
}
function parseSeasons(text) {
  if (!text.trim()) return [];
  const parts = text.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length > MAX.seasons || parts.some(s => !/^\d+$/.test(s))) return null;
  const counts = parts.map(Number);
  return counts.reduce((a, b) => a + b, 0) <= MAX.perTitle ? counts : null;
}
function parseYears(text) {
  const parts = text.split(',').map(v => v.trim()).filter(Boolean);
  const years = parts.map(Number);
  return years.every(validYear) ? [...new Set(years)].sort((a, b) => a - b) : null;
}
const sameTitle = (a, b) => a.type === b.type && nameOf(a).toLowerCase() === nameOf(b).toLowerCase() && (!a.released || !b.released || a.released === b.released);

/* ---------- rendering ---------- */
function renderSummary() {
  const stats = [
    ['Titles', items.length],
    ['Movies watched', items.filter(i => i.type === 'movie' && stateOf(i) === 'done').length],
    ['Korean titles', items.filter(isKorean).length],
    ['Episodes watched', items.filter(isSeries).reduce((n, i) => n + progress(i).watched, 0)],
    ['Current chapter total', items.filter(i => i.type === 'manga').reduce((n, i) => n + i.read, 0)],
  ];
  $('summary').replaceChildren(...stats.map(([label, value]) => {
    const box = el('div', { class: 'stat' });
    box.append(el('strong', {}, String(value)), el('span', {}, label));
    return box;
  }));
}
function field(item, name, labelText, value, type = 'text', attrs = {}) {
  const wrap = el('label', {}, labelText);
  const input = el(type === 'textarea' ? 'textarea' : 'input', { name, ...(type === 'textarea' ? { rows: 3 } : { type }), ...attrs });
  input.value = draft[name] ?? value ?? '';
  input.addEventListener('input', () => { draft[name] = input.value; });
  wrap.append(input);
  return wrap;
}
function checkbox(name, labelText, checked) {
  const wrap = el('label', { class: 'check' });
  const box = el('input', { type: 'checkbox', name });
  box.checked = draft[name] ?? checked;
  box.addEventListener('change', () => { draft[name] = box.checked; });
  wrap.append(box, document.createTextNode(labelText));
  return wrap;
}
function editForm(item) {
  const form = el('form', { class: 'edit-form', novalidate: '' });
  const grid = el('div', { class: 'detail-grid' });
  grid.append(field(item, 'title', 'Title', nameOf(item), 'text', { maxlength: 200 }),
    field(item, 'years', item.type === 'manga' ? 'Years read' : isSeries(item) ? 'Years watched (besides episode dates)' : 'Years watched', (item.years || (item.type === 'movie' && item.year ? [item.year] : [])).join(', '), 'text', { placeholder: '2023, 2025', inputmode: 'numeric' }));
  if (isSeries(item)) {
    const wrap = el('label', {}, 'Category');
    const select = el('select', { name: 'type' });
    select.append(el('option', { value: 'tv' }, 'TV show'), el('option', { value: 'anime' }, 'Anime'));
    select.value = draft.type ?? item.type;
    select.addEventListener('change', () => { draft.type = select.value; });
    wrap.append(select);
    grid.append(wrap,
      field(item, 'seasons', 'Episodes per season', item.seasons.join(', ')),
      field(item, 'last', 'Last watched', item.last, 'date'));
  }
  if (item.type === 'movie') {
    grid.append(field(item, 'released', 'Release year', item.released, 'number', { min: 1870, max: 2100 }),
      field(item, 'date', 'Watched date (optional)', item.date, 'date'));
  }
  if (item.type === 'manga') {
    grid.append(field(item, 'read', 'Correct current chapter', item.read, 'number', { min: 0, step: 'any' }),
      field(item, 'last', 'Last read date', item.last, 'date'));
  }
  grid.append(field(item, 'rating', 'Rating (0–5)', item.rating || 0, 'number', { min: 0, max: 5 }));
  form.append(grid, field(item, 'note', 'Notes', item.note, 'textarea', { maxlength: 5000 }));
  form.append(checkbox('korean', 'Korean', isKorean(item)));
  if (item.type === 'manga') form.append(field(item, 'log', 'Correct yearly history (year: chapters)', yearlyHistory(item), 'text', { placeholder: '2025: 40, 2026: 12' }));
  form.append(el('button', { type: 'submit', class: 'primary' }, 'Save changes'));
  form.addEventListener('submit', event => { event.preventDefault(); saveEdit(item); });
  return form;
}
function saveEdit(item) {
  const d = draft;
  const changes = {};
  if (d.title !== undefined) {
    if (!d.title.trim()) return toast('Enter a title.', true);
    changes.title = d.title.trim();
  }
  if (d.rating !== undefined) {
    const n = Number(d.rating);
    if (!Number.isInteger(n) || n < 0 || n > 5) return toast('Rating must be a whole number from 0 to 5.', true);
    changes.rating = n;
  }
  if (d.note !== undefined) changes.note = d.note;
  if (d.type !== undefined) changes.type = d.type;
  if (d.last !== undefined) changes.last = d.last;
  // Keeping the dash-free name must not lose the Korean marker.
  changes.korean = d.korean ?? isKorean(item);
  changes.title ??= nameOf(item);
  if (d.released !== undefined) {
    const released = d.released === '' ? null : Number(d.released);
    if (released !== null && !inRange(released, 1870, 2100)) return toast('Enter a release year from 1870 to 2100.', true);
    changes.released = released;
  }
  let years;
  if (d.years !== undefined) {
    years = parseYears(d.years);
    if (!years) return toast('Enter years like 2023, 2025.', true);
    changes.years = years;
  }
  if (item.type === 'movie') {
    const dateChanged = d.date !== undefined && d.date !== (item.date || '');
    if (dateChanged || years) {
      const date = dateChanged ? d.date : item.date || '';
      let views = item.views ? [...item.views] : null;
      // A corrected date replaces the old entry in the viewing history.
      if (views && dateChanged) views = [...new Set([...views.filter(v => v !== item.date), ...(d.date ? [d.date] : [])])].sort();
      const all = new Set(years ?? item.years ?? (validYear(Number(item.year)) ? [Number(item.year)] : []));
      if (dateChanged && d.date) all.add(Number(d.date.slice(0, 4)));
      changes.date = date && years && !dateChanged && !all.has(Number(String(date).slice(0, 4))) ? '' : date;
      if (views) {
        const kept = views.filter(v => !years || all.has(Number(v.slice(0, 4))));
        if (kept.length < views.length && !confirm('Removing a year also removes its viewing dates. Continue?')) return;
        changes.views = kept;
      }
      changes.years = [...all].sort((a, b) => a - b);
      if (changes.years.length) changes.year = changes.years.at(-1);
      else if (stateOf(item) === 'done') { changes.year = null; changes.done = true; }  // watched, year unknown
    }
  }
  if (d.seasons !== undefined) {
    const counts = parseSeasons(d.seasons);
    if (!counts) return toast(`Use whole numbers separated by commas, such as 12, 8 (at most ${MAX.perTitle} episodes).`, true);
    let top = Math.max(0, ...(item.seasonNums || []).map(Number));
    changes.seasons = counts;
    changes.seasonNums = counts.map((_, i) => item.seasonNums?.[i] ?? (item.seasons[i] !== undefined ? i + 1 : (top = Math.max(top, i) + 1)));
  }
  if (changes.seasons && item.seasons.length && changes.seasons.reduce((a, b) => a + b, 0) > item.seasons.reduce((a, b) => a + b, 0)) changes.done = false;
  if (d.read !== undefined) {
    const read = Number(d.read);
    if (d.read === '' || !amount(read)) return toast(`Enter a chapter from 0 to ${MAX.chapters}.`, true);
    changes.read = read;
  }
  if (d.log !== undefined) {
    const log = {};
    for (const part of d.log.split(/[,\n]/).map(v => v.trim()).filter(Boolean)) {
      const m = /^(\d{4})\s*:\s*(\d+(?:\.\d+)?)$/.exec(part);
      if (!m || !validYear(Number(m[1])) || !amount(m[2]) || Object.hasOwn(log, m[1])) return toast('Write history as 2025: 40, 2026: 12.', true);
      log[m[1]] = Number(m[2]);
    }
    changes.log = log;
  }
  const previousDraft = draft;
  draft = {};
  update(item.id, target => Object.assign(target, changes), 'Changes saved')
    .then(ok => { if (!ok) { draft = previousDraft; render(); } });
}
// New reading: moves the position forward and counts the chapters in the selected year.
function recordReading(item, chapter) {
  if (!amount(chapter) || Number(chapter) <= item.read) return toast(`Enter a chapter above ${item.read}. To go back, use “Correct current chapter”.`, true);
  delete draft.read; delete draft.log; delete draft.last;
  const date = logDate();
  update(item.id, t => {
    const year = date.slice(0, 4);
    t.log[year] = (Number(t.log[year]) || 0) + Number(chapter) - t.read;
    t.read = Number(chapter);
    t.last = later(t.last, date);
  }, 'Reading recorded');
}
function toggleEpisode(item, key) {
  const marked = Object.hasOwn(item.eps, key);
  if (marked && !confirm(`Mark ${episodeName(key)} as unwatched? Its watched date (${fmtDate(item.eps[key])}) will be removed.`)) return;
  const date = logDate();
  update(item.id, t => {
    if (marked) { delete t.eps[key]; t.done = false; }
    else { t.eps[key] = date; t.last = later(t.last, date); }
  }, marked ? 'Episode unmarked' : 'Episode marked watched');
}
const openSeasons = new Map();   // season panels opened or closed by the person
function episodeSection(item, box) {
  const firstOpen = Math.max(0, item.seasons.findIndex((count, i) => !count || Array.from({ length: count }, (_, e) => `${seasonNumber(item, i)}x${e + 1}`).some(k => !Object.hasOwn(item.eps, k))));
  item.seasons.forEach((count, index) => {
    const n = seasonNumber(item, index);
    const marked = Object.keys(item.eps).filter(k => Number(k.split('x')[0]) === Number(n)).map(k => Number(k.split('x')[1]));
    // Show recorded episodes even when they exceed the current season count.
    const numbers = [...new Set([...Array.from({ length: count }, (_, i) => i + 1), ...marked])].sort((a, b) => a - b);
    const id = `${item.id}|${n}`;
    const section = el('details', { class: 'season' });
    section.open = openSeasons.get(id) ?? index === firstOpen;
    section.append(el('summary', {}, `Season ${n}: ${marked.length}${count ? ` of ${count}` : ' watched, total unknown'}`));
    const grid = el('div', { class: 'episodes' });
    // Buttons are only created once a season is opened.
    const fill = () => {
      if (grid.childElementCount) return;
      numbers.forEach(ep => {
      const key = `${n}x${ep}`;
      const done = Object.hasOwn(item.eps, key);
      grid.append(button(String(ep), () => toggleEpisode(item, key), {
        class: `episode${done ? ' done' : ''}`, 'aria-pressed': done,
        'aria-label': `Season ${n} episode ${ep}`, title: done ? `Watched ${fmtDate(item.eps[key])}` : 'Mark watched',
      }));
    });
    if (!count) {
      const next = Math.max(0, ...marked) + 1;
      grid.append(button(`Mark episode ${next}`, () => toggleEpisode(item, `${n}x${next}`)));
    }
    };
    if (section.open) fill();
    section.addEventListener('toggle', () => { openSeasons.set(id, section.open); if (section.open) fill(); });
    section.append(grid);
    if (count) {
      const all = Array.from({ length: count }, (_, i) => `${n}x${i + 1}`);
      const complete = all.every(k => Object.hasOwn(item.eps, k));
      section.append(button(complete ? 'Clear season' : 'Mark season watched', () => {
        if (complete && !confirm(`Clear season ${n}? Its watched dates will be removed.`)) return;
        const date = logDate();
        update(item.id, t => {
          if (complete) { all.forEach(k => delete t.eps[k]); t.done = false; }
          else { all.forEach(k => { if (!Object.hasOwn(t.eps, k)) t.eps[k] = date; }); t.last = later(t.last, date); }
        });
      }));
    }
    box.append(section);
  });
  if (!item.seasons.length) box.append(el('p', { class: 'small' }, 'Add episodes per season above (for example 12, 8, or 0 if unknown) to start ticking.'));
  const history = sortedEpisodes(item);
  if (history.length) {
    const details = el('details');
    details.append(el('summary', {}, `Episode history (${history.length})`));
    const list = el('ul', { class: 'small' });
    history.forEach(([k, date]) => list.append(el('li', {}, `${episodeName(k)}: ${fmtDate(date)}`)));
    details.append(list);
    box.append(details);
  }
}
const sortedEpisodes = item => Object.entries(item.eps || {}).sort(([a], [b]) => {
  const [as, ae] = a.split('x').map(Number), [bs, be] = b.split('x').map(Number);
  return as - bs || ae - be;
});
const episodeName = key => `S${key.split('x')[0]} E${key.split('x')[1]}`;
const yearlyHistory = item => Object.entries(item.log || {}).sort(([a], [b]) => Number(b) - Number(a)).map(([y, n]) => `${y}: ${n}`).join(', ');

function addViewing(t, date) {
  // Keep the earlier exact date in the history before adding a new one.
  const views = new Set([...(t.views || []), ...(isDate(t.date || '') ? [t.date] : []), date]);
  t.views = [...views].sort();
  const years = new Set(t.years || (validYear(Number(t.year)) ? [Number(t.year)] : []));
  years.add(Number(date.slice(0, 4)));
  t.years = [...years].sort((a, b) => a - b);
  t.year = t.years.at(-1);
  t.date = t.views.filter(v => v.startsWith(String(t.year))).pop() || '';
}
function completeTitle(t, date) {
  if (isSeries(t)) {
    t.seasons.forEach((count, i) => {
      for (let e = 1; e <= count; e++) {
        const key = `${seasonNumber(t, i)}x${e}`;
        if (!Object.hasOwn(t.eps, key)) { t.eps[key] = date; t.last = later(t.last, date); }
      }
    });
  }
  if (!yearsOf(t).length) t.years = [Number(date.slice(0, 4))];
}
function renderDetails(item) {
  const box = el('div', { class: 'detail' });
  const actions = el('div', { class: 'row' });
  if (item.type === 'movie') {
    const seen = stateOf(item) === 'done';
    actions.append(button(seen ? 'Mark as unwatched' : 'Mark as watched', () => {
      if (seen && !confirm('Mark as unwatched? Watched dates and years will be removed.')) return;
      delete draft.date; delete draft.years;
      const date = logDate();
      update(item.id, t => {
        if (seen) { t.date = ''; t.year = null; delete t.years; delete t.views; delete t.done; }
        else addViewing(t, date);
      });
    }));
    if (seen) actions.append(button('Add another viewing', () => {
      delete draft.date; delete draft.years;
      const date = logDate();
      update(item.id, t => addViewing(t, date), 'Viewing added');
    }));
  }
  if (isSeries(item) || item.type === 'manga') {
    const done = stateOf(item) === 'done';
    actions.append(button(done ? 'Mark as not completed' : 'Mark as completed', () => {
      if (done && !confirm('Mark as not completed? Episode history is kept.')) return;
      if (!done && isSeries(item) && !confirm('Mark as completed? Unticked episodes in known seasons will be dated with the selected date.')) return;
      delete draft.years;
      const date = logDate();
      update(item.id, t => {
        t.done = !done;
        if (!done) completeTitle(t, date);
        // A show with every episode ticked stays completed until one is unticked.
      });
    }));
    if (done && isSeries(item) && progress(item).remaining === 0) actions.lastChild.remove();
  }
  // For shows watched long ago: ticks every listed episode without inventing a watch date.
  const missing = isSeries(item) ? item.seasons.flatMap((count, i) => Array.from({ length: count }, (_, e) => `${seasonNumber(item, i)}x${e + 1}`)).filter(k => !Object.hasOwn(item.eps, k)) : [];
  if (missing.length) actions.append(button('✓ Mark all episodes watched', () => {
    if (!confirm(`Mark ${missing.length} episodes as watched, with no watch date?`)) return;
    update(item.id, t => {
      missing.forEach(k => { t.eps[k] = ''; });
      t.done = true;
      t.stopped = false;
    }, `${missing.length} episodes marked watched`).then(() => document.dispatchEvent(new Event('watchlog:changed')));
  }));
  if (isSeries(item)) actions.append(button(item.stopped ? 'Resume tracking' : 'Mark as stopped', () => {
    update(item.id, t => { t.stopped = !t.stopped; }, item.stopped ? 'Tracking resumed' : 'Stopped. Your history is kept.')
      .then(() => document.dispatchEvent(new Event('watchlog:changed')));
  }));
  if (item.type === 'manga') actions.append(button('+1 chapter', () => recordReading(item, item.read + 1)));
  actions.append(button(item.favorite ? '★ Remove favourite' : '☆ Add favourite', () => update(item.id, t => { t.favorite = !t.favorite; })));
  box.append(actions);
  if (item.type === 'manga') {
    const row = el('div', { class: 'row' });
    const input = el('input', { type: 'number', min: 0, step: 'any', 'aria-label': 'New reading: up to chapter', placeholder: 'New: read up to chapter' });
    row.append(input, button('Record reading', () => recordReading(item, input.value)));
    box.append(row);
  }
  if (item.type === 'movie' && item.released) box.append(el('p', { class: 'small' }, `Released ${item.released}`));
  if (item.type === 'manga') box.append(el('p', { class: 'small' }, `Chapters by year: ${yearlyHistory(item) || 'none yet'}`));
  if (item.views?.length) box.append(el('p', { class: 'small' }, `Viewings: ${item.views.map(fmtDate).join(', ')}`));
  if (isSeries(item)) episodeSection(item, box);
  box.append(editForm(item));
  box.append(button('Delete title', () => {
    if (!confirm(`Delete "${nameOf(item)}" and its history?`)) return;
    commit(list => list.filter(i => i.id !== item.id), 'Title deleted').then(ok => {
      if (ok) { expanded = null; draft = {}; }
      render();
    });
  }, { class: 'danger' }));
  return box;
}
function renderCard(item) {
  const open = expanded === item.id;
  const card = el('article', { class: 'item' });
  const main = el('div', { class: 'item-main' });
  const copy = el('div', { class: 'item-copy' });
  const meta = [isKorean(item) ? `Korean ${LABELS[item.type].replace('Movie', 'movie')}` : LABELS[item.type], status(item)].join(' · ');
  copy.append(el('h2', { class: 'item-title' }, `${item.favorite ? '★ ' : ''}${nameOf(item)}`), el('div', { class: 'meta' }, meta));
  if (item.added) copy.append(el('div', { class: 'meta' }, `Added ${fmtDate(item.added)}`));
  if (item.rating) copy.append(el('div', { class: 'meta' }, `Rated ${item.rating}/5`));
  const art = posters[item.id]?.image;
  if (typeof art === 'string' && /^https:\/\/(static\.tvmaze\.com|s4\.anilist\.co)\//.test(art)) {
    const img = el('img', { src: art, alt: '', class: 'poster', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.remove());
    main.append(img);
  }
  main.append(copy, button(open ? 'Close' : 'Details', () => { expanded = open ? null : item.id; draft = {}; render(); }, { 'aria-expanded': open }));
  copy.addEventListener('click', () => main.querySelector('button').click());
  card.append(main);
  if (open) card.append(renderDetails(item));
  return card;
}
function visibleItems() {
  const query = $('searchInput').value.trim().toLowerCase();
  const state = $('statusFilter').value;
  const sort = $('sortInput').value;
  const year = $('yearFilter').value;
  const list = items.filter(i =>
    (filter === 'all' || (filter === 'korean' ? isKorean(i) : i.type === filter)) &&
    (!$('favFilter').checked || i.favorite) &&
    (state === 'all' || stateOf(i) === state) &&
    (year === 'all' || (year === 'unknown' ? !yearsOf(i).length && stateOf(i) !== 'new' : yearsOf(i).includes(Number(year)))) &&
    nameOf(i).toLowerCase().includes(query));
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b));
  if (sort === 'title') list.sort(byName);
  if (sort === 'rating') list.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0) || byName(a, b));
  if (sort === 'activity') list.sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)));
  return list;
}
// Heading a title sits under when sorted by year.
function groupOf(item) {
  const chosen = $('yearFilter').value;
  if (/^\d+$/.test(chosen)) return chosen;
  const years = yearsOf(item);
  if (years.length) return String(years[0]);
  return stateOf(item) === 'new' ? 'Not started' : 'Year unknown';
}
function renderYearFilter() {
  const select = $('yearFilter');
  const current = select.value || 'all';
  const years = [...new Set(items.flatMap(yearsOf))].sort((a, b) => b - a).map(String);
  select.replaceChildren(el('option', { value: 'all' }, 'All years'), ...years.map(y => el('option', { value: y }, y)), el('option', { value: 'unknown' }, 'Year unknown'));
  select.value = [...select.options].some(o => o.value === current) ? current : 'all';
}
const BATCH = 100;
let posters = {};
let limit = BATCH;
let limitFor = '';
function render() {
  memo = { progress: new Map(), years: new Map() };
  try { draw(); } finally { memo = null; }
}
function draw() {
  try { posters = JSON.parse(localStorage.getItem('watchlog.sync.v1')) || {}; } catch { posters = {}; }
  const focus = document.activeElement?.closest?.('#library') ? document.activeElement.getAttribute('aria-label') || document.activeElement.textContent : null;
  renderSummary();
  renderYearFilter();
  $('tabs').querySelectorAll('button').forEach(b => {
    b.classList.toggle('active', b.dataset.filter === filter);
    b.setAttribute('aria-pressed', b.dataset.filter === filter);
  });
  const all = visibleItems();
  const view = [filter, $('searchInput').value, $('statusFilter').value, $('yearFilter').value, $('sortInput').value, $('favFilter').checked].join('|');
  if (view !== limitFor) { limit = BATCH; limitFor = view; }
  const totals = new Map();
  if ($('sortInput').value === 'year') {
    const order = k => Number(k) || (k === 'Year unknown' ? 1 : 0);
    all.sort((a, b) => order(groupOf(b)) - order(groupOf(a)));
    all.forEach(i => totals.set(groupOf(i), (totals.get(groupOf(i)) || 0) + 1));
  }
  const shown = all.slice(0, limit);
  $('resultCount').textContent = `${all.length} of ${items.length} titles`;
  if (shown.length && $('sortInput').value === 'year') {
    const groups = new Map();
    for (const item of shown) {
      const key = groupOf(item);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const order = k => Number(k) || (k === 'Year unknown' ? 1 : 0);
    $('library').replaceChildren(...[...groups].sort(([a], [b]) => order(b) - order(a)).flatMap(([key, list]) =>
      [el('h2', { class: 'year-head' }, `${key} (${totals.get(key)})`), ...list.map(renderCard)]));
  } else if (shown.length) $('library').replaceChildren(...shown.map(renderCard));
  else {
    const empty = el('div', { class: 'empty' });
    empty.append(el('strong', {}, items.length ? 'No titles match' : 'No titles yet'),
      el('span', {}, items.length ? 'Change the search or filters.' : 'Add a title, import your notes list, or restore a backup.'));
    $('library').replaceChildren(empty);
  }
  if (all.length > shown.length) $('library').append(button(`Show more (${all.length - shown.length} left)`, () => { limit += BATCH; render(); }));
  if (focus) [...$('library').querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === focus)?.focus({ preventScroll: true });
}

/* ---------- notes list import ---------- */
const HEADINGS = {
  movie: ['movie'], movies: ['movie'], series: ['tv'], show: ['tv'], shows: ['tv'], 'tv show': ['tv'], 'tv shows': ['tv'], 'tv series': ['tv'],
  anime: ['anime'], manga: ['manga'],
  'korean movies': ['movie', true], 'korean movie': ['movie', true], 'korean shows': ['tv', true], 'korean series': ['tv', true],
  'korean tv shows': ['tv', true], 'korean tv series': ['tv', true], 'korean dramas': ['tv', true], 'korean anime': ['anime', true],
  'korean manga': ['manga', true],
};
const TODO_HEADINGS = ['to watch', 'watchlist', 'to read'];
const isListYear = y => y >= 1950 && y <= thisYear();
function readHeading(line) {
  const text = line.replace(/^#+\s*/, '').replace(/\s*:$/, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const [name, suffix, extra] = text.split(/\s*[–—]\s*|\s+-\s+|:\s*/);
  if (extra !== undefined) return null;
  if (TODO_HEADINGS.includes(name) && !suffix) return { todo: true };
  if (!Object.hasOwn(HEADINGS, name)) return null;
  const [type, korean = false] = HEADINGS[name];
  if (suffix === undefined) return { type, korean };
  if (TODO_HEADINGS.includes(suffix)) return { type, korean, todo: true };
  return /^\d{4}$/.test(suffix) && isListYear(Number(suffix)) ? { type, korean, year: Number(suffix) } : null;
}
function parseList(text, type, fallbackYear, dashIsKorean) {
  const lines = text.split(/\r?\n/);
  if (lines.length > 5000) throw new Error('Paste up to 5000 lines at a time.');
  const entries = [];
  const issues = [];
  let koreanSection = false;
  let todo = false;
  let year = null;
  let freshYear = false;   // a year line with no titles under it yet
  lines.forEach((raw, index) => {
    let line = raw.trim();
    const problem = why => issues.push(`Line ${index + 1} “${line.slice(0, 60)}”: ${why}`);
    if (!line || /^(watch log|exported:|a leading dash|note:|\(none\))/i.test(line)) return;
    // A year counts as a heading only when it stands alone, without a bullet.
    const bare = line.replace(/^#+\s*/, '').replace(/\s*:$/, '');
    if (/^\d{4}$/.test(bare) && isListYear(Number(bare))) {
      year = Number(bare); freshYear = true;
      if (todo) problem('this year is under “To watch”, so the titles below stay unwatched.');
      return;
    }
    if (/^no year$/i.test(bare)) { year = null; return; }
    const heading = readHeading(line);
    if (heading) {
      if (heading.type) { type = heading.type; koreanSection = heading.korean; todo = false; if (!freshYear) year = null; }
      if (heading.year) year = heading.year;
      if (heading.todo) todo = true;
      return;
    }
    if (line.endsWith(':')) return problem('looks like a heading that is not recognised.');
    let unchecked = false;
    const box = line.match(/^(?:[-*•]\s*)?(?:\[([ xX]?)\]|([☐☑✓]))\s*/);
    if (box) { unchecked = box[2] === '☐' || (box[1] !== undefined && box[1].trim() === ''); line = line.slice(box[0].length); }
    line = line.replace(/^(?:(?:[•*·●◦▪‣]|\d{1,3}[.)](?=\s))\s*)+/, '');
    // A chapter on its own line belongs to the manga just above it.
    const alone = type === 'manga' && /^(?:-\s*)?(?:ch|chapter)\.?\s*(\d+(?:\.\d+)?)$/i.exec(line);
    if (alone) {
      const previous = entries.at(-1);
      if (previous?.type === 'manga' && !previous.read && amount(alone[1])) previous.read = Number(alone[1]);
      else problem('a chapter number with no manga title above it.');
      return;
    }
    const dashed = DASH.test(line);
    let title = line.replace(DASH, '').trim();
    const entry = { type, korean: koreanSection || (dashed && dashIsKorean), year: year ?? fallbackYear, todo: todo || unchecked, read: 0 };
    // Details written by the text export.
    const take = pattern => { const m = title.match(pattern); if (m) title = title.slice(0, m.index).trim(); return m; };
    for (let more = true; more;) {
      let m;
      more = false;
      if (take(/\s+[–—-]\s+stopped$/i)) { entry.stopped = true; more = true; }
      if ((m = take(/\s+[–—-]\s+★\s?([1-5])$/))) { entry.rating = Number(m[1]); more = true; }
      if (take(/\s+[–—-]\s+favourite$/i)) { entry.favorite = true; more = true; }
      if (take(/\s+[–—-]\s+completed$/i)) { entry.completed = true; more = true; }
      if ((m = take(/\s+[–—-]\s+(\d+)(?:\/\d+)? episodes$/i))) { entry.partial = true; more = true; }
      if ((m = take(/\s+[–—-]\s+(?:watched|last read|last watched)\s+(\d{4}-\d{2}-\d{2})$/i))) { entry.date = m[1]; more = true; }
      if (type === 'manga' && (m = take(/(?:\s*[–—:,(●•-]\s*|\s+)(?:ch|chapter)\.?\s*(\d+(?:\.\d+)?)\)?$/i))) { entry.read = Number(m[1]); more = true; }
    }
    if (type === 'movie') {
      const m = /\s*\((18[7-9]\d|19\d\d|20\d\d)\)$/.exec(title);
      if (m && title.slice(0, m.index).trim()) { entry.released = Number(m[1]); title = title.slice(0, m.index).trim(); }
    }
    if (entry.date && !isDate(entry.date)) return problem('the date does not exist.');
    if (entry.read > MAX.chapters) return problem('the chapter number is too large.');
    if (!/[\p{L}\p{N}]/u.test(title)) return problem('no title found.');
    if (title.length > 200) return problem('title is longer than 200 characters.');
    freshYear = false;
    if (/^\d{4}$/.test(title) && line === title) problem('imported as a title, not a year heading. Check this is intended.');
    entries.push({ ...entry, title });
  });
  return { entries, issues };
}
// Returns the new library plus what happened to each line.
function applyList(list, entries, undated = false) {
  const next = structuredClone(list);
  const report = { added: [], updated: [], skipped: [] };
  for (const e of entries) {
    let item = next.find(i => sameTitle(i, e));
    const isNew = !item;
    const before = isNew ? '' : JSON.stringify(item);
    if (isNew) {
      item = { id: uid(), type: e.type, title: e.title, korean: e.korean, rating: 0, note: '', added: today() };
      if (e.type === 'movie') Object.assign(item, { year: null, date: '' });
      else if (e.type === 'manga') Object.assign(item, { read: 0, log: {} });
      else Object.assign(item, { seasons: [], seasonNums: [], eps: {} });
      next.push(item);
    }
    if (e.korean) item.korean = true;
    if (e.stopped) item.stopped = true;
    if (e.favorite) item.favorite = true;
    if (e.rating && !item.rating) item.rating = e.rating;
    if (e.released && !item.released) item.released = e.released;
    let held = false;
    if (!e.todo) {
      const written = e.year ?? (e.date ? Number(e.date.slice(0, 4)) : null);
      const wasNew = stateOf(item) === 'new';
      if (item.type === 'manga') item.read = Math.max(item.read, e.read);
      // A line with no year never changes the status of a title you already have.
      held = !isNew && wasNew && !written && !e.completed;
      if (!held) {
        const year = written ?? (isNew && !undated ? thisYear() : null);
        const years = new Set(item.years || (item.type === 'movie' && validYear(Number(item.year)) ? [Number(item.year)] : []));
        if (year) years.add(year);
        if (years.size) item.years = [...years].sort((a, b) => a - b);
        if (item.type === 'movie') {
          item.year = item.years?.at(-1) ?? item.year;
          if (isNew && !year) item.done = true;  // listed as watched, year unknown
          if (e.date && !item.date && e.date.startsWith(String(item.year))) item.date = e.date;
          else if (e.date && e.date !== item.date) item.views = [...new Set([...(item.views || []), ...(isDate(item.date) ? [item.date] : []), e.date])].sort();
          if (item.date && !String(item.date).startsWith(String(item.year))) { item.views = [...new Set([...(item.views || []), item.date])].sort(); item.date = ''; }
        } else {
          if (e.date && !item.last) item.last = e.date;
          // Never turns a title that is already in progress into a completed one.
          if (e.completed || (!e.stopped && item.type !== 'manga' && wasNew && !e.partial)) item.done = true;
        }
      }
    }
    const label = `${e.title} (${LABELS[e.type]}${e.todo ? ', to watch' : e.year ? `, ${e.year}` : ''})`;
    if (isNew) report.added.push(label);
    else if (JSON.stringify(item) !== before) report.updated.push(label);
    else report.skipped.push(held ? `${label}: kept as not watched; add a year to mark it watched` : label);
  }
  return { next, report };
}
function resetList() { pendingList = null; $('listPreview').replaceChildren(); $('listConfirm').classList.add('hidden'); }
function section(title, lines, open = false) {
  const details = el('details', open ? { open: '' } : {});
  const ul = el('ul', { class: 'small preview' });
  lines.forEach(line => ul.append(el('li', {}, line)));
  details.append(el('summary', {}, `${title} (${lines.length})`), ul);
  return details;
}
function previewList() {
  resetList();
  try {
    const { entries, issues } = parseList($('listText').value, $('listType').value, null, $('listDash').checked);
    const box = $('listPreview');
    if (issues.length) box.append(section('Check these lines', issues, true));
    if (!entries.length) throw new Error('No titles found.');
    const undated = $('listUndated').checked;
    const { report } = applyList(items, entries, undated);
    const count = type => entries.filter(e => e.type === type).length;
    const years = new Map();
    for (const e of entries) {
      const key = e.todo ? 'to watch' : e.year || (e.date ? e.date.slice(0, 4) : (undated ? 'year unknown' : `no year (new titles get ${thisYear()})`));
      years.set(key, (years.get(key) || 0) + 1);
    }
    box.prepend(
      el('p', {}, `Movies ${count('movie')} · TV shows ${count('tv')} · Anime ${count('anime')} · Manga ${count('manga')} · Korean ${entries.filter(e => e.korean).length}`),
      el('p', { class: 'small' }, `Years: ${[...years].map(([y, n]) => `${y}: ${n}`).join(' · ')}`),
      el('p', { class: 'small' }, `Watched ${entries.filter(e => !e.todo).length} · To watch ${entries.filter(e => e.todo).length} · Duplicates ${report.updated.length + report.skipped.length}`),
      section('Will add', report.added, true),
      section('Duplicates that will update an existing title', report.updated),
      section('Duplicates that will be skipped', report.skipped));
    if (report.added.length || report.updated.length) {
      pendingList = entries;
      $('listConfirm').classList.remove('hidden');
    }
  } catch (error) {
    $('listPreview').append(el('p', {}, error.message));
  }
}

/* ---------- backup ---------- */
function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function notesLine(i) {
  const parts = [`• ${nameOf(i)}${i.type === 'movie' && i.released ? ` (${i.released})` : ''}`];
  if (i.type === 'manga') {
    if (i.read) parts.push(`Chapter ${i.read}`);
    if (i.done) parts.push('Completed');
    if (i.last) parts.push(`last read ${i.last}`);
  } else if (isSeries(i)) {
    const p = progress(i);
    if (i.stopped) parts.push('Stopped');
    if (stateOf(i) === 'done') parts.push('Completed');
    else if (p.watched) parts.push(`${p.watched}${p.remaining === null ? '' : `/${p.watched + p.remaining}`} episodes`);
    if (i.last && isDate(String(i.last))) parts.push(`last watched ${i.last}`);
  } else if (i.date) parts.push(`watched ${i.date}`);
  if (i.favorite) parts.push('Favourite');
  if (i.rating) parts.push(`★${i.rating}`);
  return `${parts.join(' – ')}${i.note ? `\n    Note: ${i.note.replace(/\s*\r?\n\s*/g, ' / ')}` : ''}`;
}
function notesList() {
  const groups = new Map();
  const names = { movie: 'MOVIES', tv: 'TV SHOWS', anime: 'ANIME', manga: 'MANGA' };
  const koreanNames = { movie: 'KOREAN MOVIES', tv: 'KOREAN TV SHOWS', anime: 'KOREAN ANIME', manga: 'KOREAN MANGA' };
  const sorted = [...items].sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type) || isKorean(a) - isKorean(b)
    || (yearsOf(a)[0] || 9999) - (yearsOf(b)[0] || 9999) || nameOf(a).localeCompare(nameOf(b)));
  for (const i of sorted) {
    const name = (isKorean(i) ? koreanNames : names)[i.type];
    // A title watched in several years is listed under each of them.
    const keys = stateOf(i) === 'new' ? [`${name} – TO WATCH`] : yearsOf(i).length ? [...yearsOf(i)].reverse().map(y => `${name} – ${y}`) : [name];
    for (const key of keys) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(notesLine(i));
    }
  }
  return `${[...groups].map(([heading, lines]) => `${heading}\n${lines.join('\n')}`).join('\n\n')}\n`;
}
// Keeps the earlier of two watch dates for the same episode.
function earlier(a, b) {
  if (a == null || a === '') return b;
  if (b == null || b === '') return a;
  return new Date(b) < new Date(a) ? b : a;
}
// Rules: history is combined, counts take the larger value, both notes are kept,
// and where two single values differ the backup wins and is listed as a conflict.
function mergeLibraries(current, incoming, conflicts = []) {
  const result = structuredClone(current);
  for (const next of incoming) {
    const byId = result.findIndex(i => i.type === next.type && i.id === next.id);
    const at = byId >= 0 ? byId : result.findIndex(i => sameTitle(i, next));
    if (at < 0) {
      result.push({ ...structuredClone(next), id: result.some(i => i.id === next.id) ? uid() : next.id });
      continue;
    }
    const old = result[at];
    const merged = { ...old, ...next, id: old.id };
    for (const [key, label] of [['title', 'title'], ['rating', 'rating'], ['released', 'release year']]) {
      if (old[key] && next[key] && old[key] !== next[key]) conflicts.push(`${nameOf(old)}: ${label} ${old[key]} becomes ${next[key]}`);
      merged[key] = next[key] || old[key] || (key === 'rating' ? 0 : null);
    }
    const notes = [old.note, next.note].filter(Boolean);
    merged.note = notes.length === 2 && !notes[0].includes(notes[1]) ? (notes[1].includes(notes[0]) ? notes[1] : notes.join('\n---\n')) : notes[0] || '';
    merged.korean = isKorean(old) || isKorean(next);
    if (old.stopped !== undefined) merged.stopped = old.stopped;   // this device wins
    merged.favorite = !!(old.favorite || next.favorite);
    // Completion: if the two copies disagree, the library on this device wins.
    if (old.done !== undefined && next.done !== undefined && old.done !== next.done) {
      conflicts.push(`${nameOf(old)}: stays ${old.done ? 'completed' : 'not completed'} (the backup differs)`);
    }
    if (old.done !== undefined || next.done !== undefined) merged.done = old.done ?? next.done;
    const added = [old.added, next.added].filter(Boolean).sort()[0];
    if (added) merged.added = added;
    const dates = [old.date, next.date].filter(isDate);
    let views = [...new Set([...(old.views || []), ...(next.views || [])])];
    if (views.length || new Set(dates).size > 1) views = [...new Set([...views, ...dates])].sort();
    if (views.length) merged.views = views;
    const years = [...new Set([...(old.years || []), ...(next.years || []), ...views.map(v => Number(v.slice(0, 4))),
      ...(next.type === 'movie' ? [old.year, next.year].map(Number).filter(validYear) : [])])].sort((a, b) => a - b);
    if (years.length) merged.years = years;
    if (next.type === 'movie') {
      merged.year = years.at(-1) ?? null;
      merged.date = [...views, ...dates].filter(v => v.startsWith(String(merged.year))).sort().pop() || '';
    } else merged.last = [old.last, next.last].filter(Boolean).sort().pop() || '';
    if (isSeries(next)) {
      merged.eps = { ...old.eps };
      for (const [k, v] of Object.entries(next.eps)) merged.eps[k] = Object.hasOwn(old.eps, k) ? earlier(old.eps[k], v) : v;
      const counts = new Map();
      for (const source of [old, next]) source.seasons.forEach((count, i) => {
        const n = seasonNumber(source, i);
        counts.set(n, Math.max(counts.get(n) || 0, count));
      });
      merged.seasonNums = [...counts.keys()].sort((a, b) => a - b);
      merged.seasons = merged.seasonNums.map(n => counts.get(n));
    }
    if (next.type === 'manga') {
      // The same reading may be in both copies, so take the larger figure instead of adding.
      merged.read = Math.max(old.read, next.read);
      merged.log = { ...old.log };
      for (const [y, n] of Object.entries(next.log)) merged.log[y] = Math.max(Number(merged.log[y]) || 0, Number(n));
    }
    result[at] = merged;
  }
  return result;
}
function resetImport() { pending = null; $('importChoice').classList.add('hidden'); $('importConflicts').replaceChildren(); }
async function readImport(file) {
  resetImport();
  try {
    if (file.size > MAX.file) throw new Error('The file is larger than 10 MB.');
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('The file is not valid JSON.'); }
    pending = parseLibrary(data);
    $('backupStatus').textContent = '';
    if (pending.some(i => i.seasonNums && new Set(i.seasonNums.map(Number)).size !== i.seasonNums.length)) throw new Error('A show lists the same season number twice.');
    $('importSummary').textContent = `Backup is valid: ${TYPES.map(t => `${LABELS[t]} ${pending.filter(i => i.type === t).length}`).join(', ')}. Schema ${data.schemaVersion ?? 'unversioned'}${typeof data.exportedAt === 'string' ? `, exported ${fmtDate(data.exportedAt.slice(0, 10))}` : ''}. You have ${items.length} titles now.`;
    const conflicts = [];
    $('mergeBtn').disabled = false;
    try {
      parseLibrary(mergeLibraries(items, pending, conflicts));
      if (conflicts.length) $('importConflicts').append(section('If you merge, these change', conflicts, true));
    } catch (error) {
      $('mergeBtn').disabled = true;
      $('importConflicts').append(el('p', {}, `These cannot be merged safely. ${error.message}`));
    }
    $('importChoice').classList.remove('hidden');
  } catch (error) {
    $('backupStatus').textContent = `Not imported. ${error.message}`;
  }
}
async function applyImport(replace) {
  const incoming = pending;
  if (!incoming) return;
  if (replace && !confirm(`Replace your ${items.length} titles with ${incoming.length} from the backup?`)) return;
  if (await commit(list => (replace ? incoming : mergeLibraries(list, incoming)), 'Backup restored')) {
    $('backupStatus').textContent = `${replace ? 'Restored' : 'Merged'} ${incoming.length} titles.`;
    resetImport(); expanded = null; draft = {}; render();
  } else $('backupStatus').textContent = 'Not imported: the library could not be saved.';
}

/* ---------- events ---------- */
$('typeInput').addEventListener('change', () => {
  const type = $('typeInput').value;
  $('seasonField').classList.toggle('hidden', type !== 'tv' && type !== 'anime');
  const movie = type === 'movie';
  $('releaseField').classList.toggle('hidden', !movie);
  $('watchedField').classList.toggle('hidden', type === 'manga');
  $('yearField').classList.toggle('hidden', type === 'manga');
  $('yearInput').placeholder = `Empty = ${thisYear()}`;
});
$('addForm').addEventListener('submit', async event => {
  event.preventDefault();
  const type = $('typeInput').value;
  const typed = $('titleInput').value.trim();
  const item = { id: uid(), type, title: typed.replace(DASH, '').trim(), korean: $('koreanInput').checked || DASH.test(typed), rating: 0, note: '', added: today() };
  if (!item.title) return toast('Enter a title.', true);
  const text = $('yearInput').value;
  let year = text === '' || type === 'manga' ? null : Number(text);
  if (year !== null && !(validYear(year) && year <= thisYear())) return toast(`Enter a watched year from 1900 to ${thisYear()}, or leave it empty.`, true);
  if (type !== 'manga') year = $('watchedInput').checked ? year ?? thisYear() : null;
  if (type === 'movie') {
    const released = $('releaseInput').value === '' ? null : Number($('releaseInput').value);
    if (released !== null && !inRange(released, 1870, 2100)) return toast('Enter a release year from 1870 to 2100.', true);
    Object.assign(item, { released, year, date: '', ...(year ? { years: [year] } : {}) });
  } else if (type === 'manga') Object.assign(item, { read: 0, log: {} });
  else {
    const seasons = parseSeasons($('seasonsInput').value);
    if (!seasons) return toast(`Use whole numbers separated by commas, such as 12, 8 (at most ${MAX.perTitle} episodes).`, true);
    Object.assign(item, { seasons, seasonNums: seasons.map((_, i) => i + 1), eps: {}, ...(year ? { years: [year], done: true } : {}) });
  }
  if (items.some(i => sameTitle(i, item))) return toast('That title is already in your library.', true);
  if (await commit(list => [item, ...list], 'Title added')) {
    if ($('titleInput').value.trim() === typed) $('titleInput').value = $('seasonsInput').value = $('releaseInput').value = '';
    $('koreanInput').checked = false;
    navigator.storage?.persist?.().catch(() => {});
    $('watchedInput').checked = true;
  }
  render();
});
$('tabs').addEventListener('click', event => {
  const b = event.target.closest('button[data-filter]');
  if (!b) return;
  filter = b.dataset.filter; expanded = null; draft = {}; render();
  if (!window.matchMedia('(min-width: 601px)').matches) window.scrollTo({ top: 0 });
});
let searchTimer;
$('searchInput').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(render, 120); });
for (const id of ['statusFilter', 'sortInput', 'favFilter', 'yearFilter']) $(id).addEventListener('change', render);
$('backupBtn').addEventListener('click', () => { $('backupStatus').textContent = ''; resetImport(); $('backupDialog').showModal(); });
$('closeBackup').addEventListener('click', () => $('backupDialog').close());
$('exportBtn').addEventListener('click', () => {
  if (readOnly && storedRaw !== null) return download(storedRaw, `watch-log-stored-data-${today()}.json`, 'application/json');
  download(JSON.stringify({ schemaVersion: 2, exportedAt: new Date().toISOString(), items }, null, 2), `watch-log-backup-${today()}.json`, 'application/json');
  $('backupStatus').textContent = 'Backup downloaded.';
});
$('exportTextBtn').addEventListener('click', () => {
  download(notesList(), `watch-log-list-${today()}.txt`, 'text/plain;charset=utf-8');
  $('backupStatus').textContent = 'List downloaded.';
});
$('rawBtn').addEventListener('click', () => download(storedRaw, `watch-log-stored-data-${today()}.txt`, 'text/plain;charset=utf-8'));
$('importInput').addEventListener('change', event => {
  const file = event.target.files?.[0];
  if (file) readImport(file);
  event.target.value = '';
});
$('mergeBtn').addEventListener('click', () => applyImport(false));
$('replaceBtn').addEventListener('click', () => applyImport(true));
$('cancelImport').addEventListener('click', resetImport);
$('listBtn').addEventListener('click', () => { resetList(); $('listDialog').showModal(); });
$('closeList').addEventListener('click', () => $('listDialog').close());
$('previewBtn').addEventListener('click', previewList);
for (const id of ['listText', 'listType', 'listDash', 'listUndated']) $(id).addEventListener('input', resetList);
$('listConfirm').addEventListener('click', async () => {
  const entries = pendingList;
  if (!entries) return;
  pendingList = null;
  const undated = $('listUndated').checked;
  let report;
  const ok = await commit(list => { const result = applyList(list, entries, undated); report = result.report; return result.next; });
  if (ok) {
    toast(`Imported: ${report.added.length} added, ${report.updated.length} updated, ${report.skipped.length} skipped`);
    $('listDialog').close(); $('listText').value = ''; resetList();
  } else { pendingList = entries; $('listPreview').prepend(el('p', {}, 'Not imported: the library could not be saved.')); }
  render();
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !expanded || document.querySelector('dialog[open]')) return;
  expanded = null; draft = {}; render();
});
// Release checks add season sizes and confirmed episodes through the normal save path.
const seasonAt = (t, n) => t.seasons.findIndex((_, i) => Number(seasonNumber(t, i)) === n);
function growSeason(t, n, count) {
  const at = seasonAt(t, n);
  if (at < 0) { t.seasonNums = [...t.seasons.map((_, i) => seasonNumber(t, i)), n]; t.seasons = [...t.seasons, count]; }
  else if (t.seasons[at] < count) t.seasons[at] = count;
}
document.addEventListener('watchlog:seasons', async ({ detail: { id, counts } }) => {
  const item = items.find(i => i.id === id);
  if (!item || !isSeries(item)) return;
  const grows = Object.entries(counts).some(([n, c]) => { const at = seasonAt(item, Number(n)); return at < 0 || item.seasons[at] < c; });
  if (!grows) return;
  await update(id, t => {
    // New episodes reopen a show whose seasons were already tracked.
    if (t.seasons.length) t.done = false;
    Object.entries(counts).forEach(([n, c]) => growSeason(t, Number(n), c));
  }, 'Seasons added. Nothing was marked watched.');
  document.dispatchEvent(new Event('watchlog:changed'));
});
document.addEventListener('watchlog:watched', async ({ detail: { id, keys, undated } }) => {
  const date = undated ? '' : logDate();
  await update(id, t => {
    if (!isSeries(t)) return;
    for (const key of keys) {
      if (Object.hasOwn(t.eps, key)) continue;
      growSeason(t, ...key.split('x').map(Number));
      t.eps[key] = date;
      if (date) t.last = later(t.last, date);
    }
  }, 'Marked watched');
  document.dispatchEvent(new Event('watchlog:changed'));
});
document.addEventListener('watchlog:stop', async ({ detail: { id } }) => {
  await update(id, t => { if (isSeries(t)) t.stopped = true; }, 'Stopped. Resume from the title in your list.');
  document.dispatchEvent(new Event('watchlog:changed'));
});
document.addEventListener('watchlog:posters', () => { if (!expanded) render(); });
window.addEventListener('storage', event => {
  if (!navigator.locks && event.key === KEY && Date.now() - lastSaved < 2000) setTimeout(() => toast('Another tab saved at almost the same time. Check that your last change is still here.', true));
});
window.addEventListener('storage', event => {
  if (event.key !== KEY && event.key !== null) return;
  const editing = Object.keys(draft).length > 0;
  load(); expanded = null; draft = {}; render();
  if (editing) toast('Another tab changed the library. Unsaved edits were discarded.', true);
});

$('startFresh').addEventListener('click', () => {
  if (!confirm('Start with an empty library? The unreadable data is kept under a separate name in this browser.')) return;
  withLock(() => {
    try {
      localStorage.setItem(`${KEY}.corrupt-${Date.now()}`, storedRaw);
      localStorage.removeItem(KEY);
    } catch {
      toast('Could not save a copy, so nothing was changed. Download the data instead.', true);
      return;
    }
    load(); render();
  });
});
/* ---------- app install and phone behaviour ---------- */
let installPrompt = null;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  $('installBtn').classList.remove('hidden');
});
$('installBtn').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('installBtn').classList.add('hidden');
});
window.addEventListener('appinstalled', () => $('installBtn').classList.add('hidden'));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* the app works without it */ });
// An installed app can stay open for days, so move the default date forward.
let defaultDate = today();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || $('logDate').value !== defaultDate) return;
  defaultDate = today();
  $('logDate').value = defaultDate;
});

$('logDate').value = today();
$('typeInput').dispatchEvent(new Event('change'));
load();
render();
// Forms stay folded away on phones unless the library is empty.
const wide = window.matchMedia('(min-width: 601px)').matches;
$('addPanel').open = wide || !items.length;
$('filterPanel').open = wide;
// Ask the browser not to clear the library when the device is short of space.
if (items.length) navigator.storage?.persist?.().catch(() => {});
