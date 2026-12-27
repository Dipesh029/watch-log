const KEY = 'watchlog.v1';
const SNAPSHOT_KEY = 'watchlog.v1.pre-update';
const TYPES = ['movie', 'tv', 'anime', 'manga'];
const LABELS = { movie: 'Movie', tv: 'TV show', anime: 'Anime', manga: 'Manga' };
const $ = id => document.getElementById(id);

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
const uid = () => globalThis.crypto?.randomUUID?.() || `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const logDate = () => $('logDate').value || today();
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
// Checks structure and returns copies. Unknown fields are kept untouched.
function parseLibrary(data) {
  if (isObject(data) && Number(data.schemaVersion) > 2) throw new Error('This backup is from a newer version of Watch Log.');
  const list = Array.isArray(data) ? data : data?.items;
  if (!Array.isArray(list)) throw new Error('No list of titles found.');
  const ids = new Set();
  return list.map((source, index) => {
    const fail = what => { throw new Error(`Title ${index + 1} has ${what}.`); };
    if (!isObject(source)) fail('an invalid entry');
    if (typeof source.title !== 'string' || !source.title.trim()) fail('no title');
    if (!TYPES.includes(source.type)) fail('an unknown category');
    const item = structuredClone(source);
    item.id = item.id ? String(item.id) : uid();
    if (ids.has(item.id)) fail('a duplicate ID');
    ids.add(item.id);
    if (item.note != null && typeof item.note !== 'string') fail('an invalid note');
    if (item.years !== undefined && (!Array.isArray(item.years) || item.years.some(y => !Number.isInteger(y)))) fail('invalid watched years');
    if (isSeries(item)) {
      item.seasons ??= [];
      item.eps ??= {};
      if (!Array.isArray(item.seasons) || item.seasons.length > 100 || item.seasons.some(n => !Number.isInteger(Number(n)) || Number(n) < 0 || Number(n) > 5000)) fail('invalid season data');
      item.seasons = item.seasons.map(Number);
      if (item.seasonNums !== undefined && !Array.isArray(item.seasonNums)) fail('invalid season numbers');
      if (!isObject(item.eps) || Object.keys(item.eps).some(k => !/^\d+x\d+$/.test(k))) fail('invalid episode history');
    }
    if (item.type === 'manga') {
      item.read = Number(item.read ?? 0);
      item.log ??= {};
      if (!Number.isFinite(item.read) || item.read < 0) fail('an invalid chapter count');
      if (!isObject(item.log) || Object.values(item.log).some(n => !Number.isFinite(Number(n)))) fail('invalid reading history');
    }
    return item;
  });
}

/* ---------- storage ---------- */
function lock(message, raw) {
  readOnly = true;
  $('storageMessage').textContent = message;
  $('storageWarning').classList.remove('hidden');
  $('rawBtn').classList.toggle('hidden', !raw);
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
// Write first, then update the screen. A failed write changes nothing.
function commit(next, message) {
  if (readOnly) { toast('Not saved: storage is unavailable or unreadable.', true); return false; }
  try {
    if (localStorage.getItem(KEY) !== storedRaw) {
      load(); render();
      toast('The library changed in another tab, so it was reloaded. Please try again.', true);
      return false;
    }
    if (storedRaw !== null && localStorage.getItem(SNAPSHOT_KEY) === null) {
      try { localStorage.setItem(SNAPSHOT_KEY, storedRaw); } catch { /* optional safety copy */ }
    }
    const raw = JSON.stringify(next);
    localStorage.setItem(KEY, raw);
    storedRaw = raw;
  } catch {
    toast('Not saved: browser storage is full or blocked. Download a backup.', true);
    return false;
  }
  items = next;
  if (message) toast(message);
  return true;
}
function update(id, mutate, message = 'Saved') {
  const next = structuredClone(items);
  const item = next.find(i => i.id === id);
  if (!item) return false;
  mutate(item);
  const ok = commit(next, message);
  render();
  return ok;
}

/* ---------- derived values ---------- */
const seasonNumber = (item, index) => item.seasonNums?.[index] ?? index + 1;
function progress(item) {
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
function yearsOf(item) {
  const set = new Set(item.years || []);
  if (item.type === 'movie') set.add(Number(item.year));
  if (isSeries(item)) for (const v of Object.values(item.eps)) {
    if (typeof v === 'string') set.add(Number(v.slice(0, 4)));
    else if (typeof v === 'number') set.add(new Date(v).getFullYear());
  }
  if (item.type === 'manga') for (const [y, n] of Object.entries(item.log)) if (Number(n) > 0) set.add(Number(y));
  return [...set].filter(validYear).sort((a, b) => b - a);
}
function isWatched(item) {
  if (item.type === 'movie') return item.year != null;
  return !!item.done || progress(item).remaining === 0;
}
const lastActivity = item => String((item.type === 'movie' ? item.date : item.last) || yearsOf(item)[0] || '');
function status(item) {
  const years = yearsOf(item).join(', ');
  if (item.type === 'movie') {
    if (item.year == null) return 'To watch';
    return item.date ? `Watched ${fmtDate(item.date)}${(item.years || []).length > 1 ? ` (years: ${years})` : ''}` : `Watched ${years ? `in ${years}` : '(year unknown)'}`;
  }
  if (item.type === 'manga') {
    const read = item.read ? `Chapter ${item.read}${item.last ? `, last read ${fmtDate(item.last)}` : ''}` : 'No chapter recorded';
    return years ? `${read}, read in ${years}` : read;
  }
  const p = progress(item);
  const parts = [];
  if (item.done) parts.push('Finished');
  if (p.watched) parts.push(`${p.watched} episodes${p.remaining === null ? '' : `, ${p.remaining} remaining`}`);
  if (!parts.length) parts.push(years ? 'Watched' : 'To watch');
  if (years) parts.push(years);
  return parts.join(' · ');
}
function parseSeasons(text) {
  if (!text.trim()) return [];
  const parts = text.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length > 100 || parts.some(s => !/^\d+$/.test(s) || Number(s) > 500)) return null;
  return parts.map(Number);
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
    ['Movies watched', items.filter(i => i.type === 'movie' && i.year != null).length],
    ['Korean titles', items.filter(isKorean).length],
    ['Episodes watched', items.filter(isSeries).reduce((n, i) => n + progress(i).watched, 0)],
    ['Chapters read', items.filter(i => i.type === 'manga').reduce((n, i) => n + i.read, 0)],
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
    grid.append(field(item, 'date', 'Exact date (optional)', item.date, 'date'));
  }
  if (item.type === 'manga') {
    grid.append(field(item, 'read', 'Last read chapter', item.read, 'number', { min: 0, step: 'any' }),
      field(item, 'last', 'Last read date', item.last, 'date'));
  }
  grid.append(field(item, 'rating', 'Rating (0–5)', item.rating || 0, 'number', { min: 0, max: 5 }));
  form.append(grid, field(item, 'note', 'Notes', item.note, 'textarea', { maxlength: 5000 }));
  form.append(checkbox('korean', 'Korean', isKorean(item)));
  if (item.type === 'manga') form.append(checkbox('skipLog', 'Correction only: leave yearly chapter count unchanged', false));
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
  let years;
  if (d.years !== undefined) {
    years = parseYears(d.years);
    if (!years) return toast('Enter years like 2023, 2025.', true);
    changes.years = years;
  }
  if (item.type === 'movie') {
    const dateChanged = d.date !== undefined && d.date !== (item.date || '');
    if (dateChanged) changes.date = d.date;
    if (years || (dateChanged && d.date)) {
      const all = new Set(years ?? item.years ?? (item.year ? [item.year] : []));
      const date = dateChanged ? d.date : item.date;
      if (dateChanged && d.date) all.add(Number(d.date.slice(0, 4)));
      else if (date && years && !all.has(Number(date.slice(0, 4)))) changes.date = '';
      changes.years = [...all].sort((a, b) => a - b);
      changes.year = changes.years.length ? changes.years.at(-1) : item.year == null ? null : 0;
    }
  }
  if (d.seasons !== undefined) {
    const counts = parseSeasons(d.seasons);
    if (!counts) return toast('Use whole numbers up to 500 separated by commas, such as 12, 8.', true);
    let top = Math.max(0, ...(item.seasonNums || []).map(Number));
    changes.seasons = counts;
    changes.seasonNums = counts.map((_, i) => item.seasonNums?.[i] ?? (item.seasons[i] !== undefined ? i + 1 : (top = Math.max(top, i) + 1)));
  }
  let read;
  if (d.read !== undefined) {
    read = Number(d.read);
    if (d.read === '' || !Number.isFinite(read) || read < 0 || read > 100000) return toast('Enter a chapter from 0 to 100000.', true);
  }
  const previousDraft = draft;
  draft = {};
  const ok = update(item.id, target => {
    if (read !== undefined && read !== target.read) {
      if (!previousDraft.skipLog) {
        const year = logDate().slice(0, 4);
        target.log[year] = Math.max(0, (Number(target.log[year]) || 0) + read - target.read);
        if (d.last === undefined) target.last = logDate();
      }
      target.read = read;
    }
    Object.assign(target, changes);
  }, 'Changes saved');
  if (!ok) { draft = previousDraft; render(); }
}
function toggleEpisode(item, key) {
  const marked = Object.hasOwn(item.eps, key);
  if (marked && !confirm(`Mark ${episodeName(key)} as unwatched? Its watched date (${fmtDate(item.eps[key])}) will be removed.`)) return;
  update(item.id, t => {
    if (marked) delete t.eps[key];
    else { t.eps[key] = logDate(); t.last = logDate(); }
  }, marked ? 'Episode unmarked' : 'Episode marked watched');
}
function episodeSection(item, box) {
  item.seasons.forEach((count, index) => {
    const n = seasonNumber(item, index);
    const marked = Object.keys(item.eps).filter(k => Number(k.split('x')[0]) === Number(n)).map(k => Number(k.split('x')[1]));
    // Show recorded episodes even when they exceed the current season count.
    const numbers = [...new Set([...Array.from({ length: count }, (_, i) => i + 1), ...marked])].sort((a, b) => a - b);
    const section = el('div', { class: 'season' });
    section.append(el('h3', {}, `Season ${n}: ${marked.length}${count ? ` of ${count}` : ' watched, total unknown'}`));
    const grid = el('div', { class: 'episodes' });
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
    section.append(grid);
    if (count) {
      const all = Array.from({ length: count }, (_, i) => `${n}x${i + 1}`);
      const complete = all.every(k => Object.hasOwn(item.eps, k));
      section.append(button(complete ? 'Clear season' : 'Mark season watched', () => {
        if (complete && !confirm(`Clear season ${n}? Its watched dates will be removed.`)) return;
        update(item.id, t => {
          if (complete) all.forEach(k => delete t.eps[k]);
          else { all.forEach(k => { if (!Object.hasOwn(t.eps, k)) t.eps[k] = logDate(); }); t.last = logDate(); }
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

function renderDetails(item) {
  const box = el('div', { class: 'detail' });
  const actions = el('div', { class: 'row' });
  if (item.type === 'movie') {
    actions.append(button(item.year == null ? 'Mark as watched' : 'Mark as unwatched', () => {
      if (item.year != null && !confirm('Mark as unwatched? The watched date will be removed.')) return;
      delete draft.date;
      update(item.id, t => {
        if (t.year == null) { t.date = logDate(); t.year = Number(t.date.slice(0, 4)); t.years = [t.year]; }
        else { t.date = ''; t.year = null; delete t.years; }
      });
    }));
  }
  if (isSeries(item)) {
    actions.append(button(item.done ? 'Mark as not finished' : 'Mark as finished', () => {
      delete draft.years;
      update(item.id, t => {
        t.done = !t.done;
        if (t.done && !yearsOf(t).length) t.years = [Number(logDate().slice(0, 4))];
      });
    }));
  }
  if (item.type === 'manga') {
    actions.append(button('+1 chapter', () => {
      delete draft.read; delete draft.last;
      update(item.id, t => {
        const year = logDate().slice(0, 4);
        t.read += 1; t.log[year] = (Number(t.log[year]) || 0) + 1; t.last = logDate();
      });
    }));
  }
  actions.append(button(item.favorite ? '★ Remove favourite' : '☆ Add favourite', () => update(item.id, t => { t.favorite = !t.favorite; })));
  box.append(actions);
  if (item.type === 'manga') box.append(el('p', { class: 'small' }, `Chapters by year: ${yearlyHistory(item) || 'none yet'}`));
  if (isSeries(item)) episodeSection(item, box);
  box.append(editForm(item));
  box.append(button('Delete title', () => {
    if (!confirm(`Delete "${nameOf(item)}" and its history?`)) return;
    if (commit(items.filter(i => i.id !== item.id), 'Title deleted')) { expanded = null; draft = {}; }
    render();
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
  if (item.rating) copy.append(el('div', { class: 'meta' }, `Rated ${item.rating}/5`));
  main.append(copy, button(open ? 'Close' : 'Details', () => { expanded = open ? null : item.id; draft = {}; render(); }, { 'aria-expanded': open }));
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
    (state === 'all' || (i.type !== 'manga' && isWatched(i) === (state === 'watched'))) &&
    (year === 'all' || (year === 'unknown' ? !yearsOf(i).length && (i.type === 'manga' || isWatched(i)) : yearsOf(i).includes(Number(year)))) &&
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
  return item.type !== 'manga' && !isWatched(item) && !(item.eps && Object.keys(item.eps).length) ? 'Not watched yet' : 'Year unknown';
}
function renderYearFilter() {
  const select = $('yearFilter');
  const current = select.value || 'all';
  const years = [...new Set(items.flatMap(yearsOf))].sort((a, b) => b - a).map(String);
  select.replaceChildren(el('option', { value: 'all' }, 'All years'), ...years.map(y => el('option', { value: y }, y)), el('option', { value: 'unknown' }, 'Year unknown'));
  select.value = [...select.options].some(o => o.value === current) ? current : 'all';
}
function render() {
  const focus = document.activeElement?.closest?.('#library') ? document.activeElement.getAttribute('aria-label') || document.activeElement.textContent : null;
  renderSummary();
  renderYearFilter();
  $('tabs').querySelectorAll('button').forEach(b => {
    b.classList.toggle('active', b.dataset.filter === filter);
    b.setAttribute('aria-pressed', b.dataset.filter === filter);
  });
  const shown = visibleItems();
  $('resultCount').textContent = `${shown.length} of ${items.length} titles`;
  if (shown.length && $('sortInput').value === 'year') {
    const groups = new Map();
    for (const item of shown) {
      const key = groupOf(item);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    const order = k => Number(k) || (k === 'Year unknown' ? 1 : 0);
    $('library').replaceChildren(...[...groups].sort(([a], [b]) => order(b) - order(a)).flatMap(([key, list]) =>
      [el('h2', { class: 'year-head' }, `${key} (${list.length})`), ...list.map(renderCard)]));
  } else if (shown.length) $('library').replaceChildren(...shown.map(renderCard));
  else {
    const empty = el('div', { class: 'empty' });
    empty.append(el('strong', {}, items.length ? 'No titles match' : 'No titles yet'),
      el('span', {}, items.length ? 'Change the search or filters.' : 'Add a title, import your notes list, or restore a backup.'));
    $('library').replaceChildren(empty);
  }
  if (focus) [...$('library').querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === focus)?.focus({ preventScroll: true });
}

/* ---------- notes list import ---------- */
const HEADINGS = { movie: 'movie', movies: 'movie', series: 'tv', shows: 'tv', 'tv shows': 'tv', 'tv series': 'tv', anime: 'anime', manga: 'manga' };
function parseList(text, type, year) {
  const lines = text.split(/\r?\n/);
  if (lines.length > 5000) throw new Error('Paste up to 5000 lines at a time.');
  const entries = [];
  const headings = new Set();
  const thisYear = new Date().getFullYear();
  for (const raw of lines) {
    let line = raw.trim().replace(/^(?:[•*·☐☑✓]|\[[ xX]?\]|\d{1,3}[.)](?=\s))\s*/, '');
    if (!line) continue;
    const bare = line.replace(/^#+\s*/, '').replace(/\s*:$/, '');
    if (/^20\d\d$/.test(bare) && Number(bare) <= thisYear) { year = Number(bare); headings.add(year); continue; }
    if (Object.hasOwn(HEADINGS, bare.toLowerCase())) { type = HEADINGS[bare.toLowerCase()]; continue; }
    const korean = DASH.test(line);
    line = line.replace(DASH, '').trim();
    let read = 0;
    const chapter = type === 'manga' && line.match(/[\s,(:–-]+(?:ch|chapter)\.?\s*(\d+(?:\.\d+)?)\)?$/i);
    if (chapter) { read = Number(chapter[1]); line = line.slice(0, chapter.index).trim(); }
    if (line) entries.push({ type, title: line.slice(0, 200), korean, year, read });
  }
  return { entries, headings: [...headings] };
}
function applyList(list, entries) {
  const next = structuredClone(list);
  let added = 0;
  for (const e of entries) {
    const probe = { type: e.type, title: e.title };
    let item = next.find(i => sameTitle(i, probe));
    if (!item) {
      item = { id: uid(), type: e.type, title: e.title, korean: e.korean, rating: 0, note: '' };
      if (e.type === 'movie') Object.assign(item, { year: null, date: '' });
      else if (e.type === 'manga') Object.assign(item, { read: 0, log: {} });
      else Object.assign(item, { seasons: [], seasonNums: [], eps: {} });
      next.push(item);
      added++;
    }
    if (e.korean) item.korean = true;
    const years = new Set(item.years || (item.type === 'movie' && item.year ? [item.year] : []));
    if (e.year) years.add(e.year);
    if (years.size) item.years = [...years].sort((a, b) => a - b);
    if (item.type === 'movie') item.year = item.years?.at(-1) ?? item.year ?? 0;
    else if (item.type === 'manga') item.read = Math.max(item.read, e.read);
    else item.done = true;
  }
  return { next, added };
}
function resetList() { pendingList = null; $('listPreview').replaceChildren(); $('listConfirm').classList.add('hidden'); }
function previewList() {
  resetList();
  try {
    const year = $('listYear').value === '' ? null : Number($('listYear').value);
    if (year !== null && !validYear(year)) throw new Error('Enter a year such as 2024, or leave it empty.');
    const { entries, headings } = parseList($('listText').value, $('listType').value, year);
    if (!entries.length) throw new Error('No titles found.');
    pendingList = entries;
    const korean = entries.filter(e => e.korean).length;
    $('listPreview').append(
      el('p', {}, `${entries.length} titles found, ${korean} marked Korean. ${headings.length ? `Year headings: ${headings.join(', ')}.` : 'No year headings.'}`));
    const ul = el('ul', { class: 'small preview' });
    entries.forEach(e => ul.append(el('li', {}, [e.title, LABELS[e.type], e.year || 'year unknown', e.korean ? 'Korean' : '', e.read ? `chapter ${e.read}` : ''].filter(Boolean).join(' · '))));
    $('listPreview').append(ul);
    $('listConfirm').classList.remove('hidden');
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
function notesList() {
  const extra = i => `${i.favorite ? ' | Favourite' : ''}${i.rating ? ` | Rating: ${i.rating}/5` : ''}${i.note ? `\n    Note: ${i.note.replace(/\r?\n/g, '\n    ')}` : ''}`;
  const lines = ['WATCH LOG', `Exported: ${new Date().toLocaleString()}`, 'A leading dash marks a Korean title.'];
  for (const [type, heading] of [['movie', 'MOVIES'], ['tv', 'TV SHOWS'], ['anime', 'ANIME'], ['manga', 'MANGA']]) {
    lines.push('', heading);
    const group = items.filter(i => i.type === type).sort((a, b) => (yearsOf(b)[0] || 0) - (yearsOf(a)[0] || 0));
    if (!group.length) lines.push('(none)');
    let current;
    for (const i of group) {
      const year = yearsOf(i)[0] || 'No year';
      if (year !== current) { current = year; lines.push('', String(year)); }
      lines.push(`${isKorean(i) ? '- ' : ''}${nameOf(i)} | ${status(i)}${extra(i)}`);
      if (isSeries(i)) sortedEpisodes(i).forEach(([k, date]) => lines.push(`    ${episodeName(k)}: ${fmtDate(date)}`));
    }
  }
  return `${lines.join('\n')}\n`;
}
function mergeLibraries(current, incoming) {
  const result = structuredClone(current);
  for (const next of incoming) {
    const index = result.findIndex(i => i.type === next.type && i.id === next.id);
    const at = index >= 0 ? index : result.findIndex(i => sameTitle(i, next));
    if (at < 0) {
      result.push({ ...next, id: result.some(i => i.id === next.id) ? uid() : next.id });
      continue;
    }
    const old = result[at];
    const merged = { ...old, ...next, id: old.id, korean: isKorean(old) || isKorean(next), done: !!(old.done || next.done), favorite: !!(old.favorite || next.favorite), rating: next.rating || old.rating || 0, note: next.note || old.note || '' };
    const years = [...new Set([...(old.years || []), ...(next.years || []), ...(next.type === 'movie' ? [old.year, next.year].filter(validYear) : [])])].sort((a, b) => a - b);
    if (years.length) merged.years = years;
    if (next.type === 'movie') {
      merged.year = years.at(-1) ?? next.year ?? old.year ?? null;
      merged.date = [old.date, next.date].filter(Boolean).sort().pop() || '';
    } else merged.last = [old.last, next.last].filter(Boolean).sort().pop() || '';
    if (isSeries(next)) {
      merged.eps = { ...old.eps, ...next.eps };
      const longer = next.seasons.length >= old.seasons.length ? next : old;
      merged.seasons = longer.seasons.map((_, i) => Math.max(old.seasons[i] || 0, next.seasons[i] || 0));
      merged.seasonNums = longer.seasonNums;
    }
    if (next.type === 'manga') {
      merged.read = Math.max(old.read, next.read);
      merged.log = { ...old.log };
      for (const [y, n] of Object.entries(next.log)) merged.log[y] = Math.max(Number(merged.log[y]) || 0, Number(n));
    }
    result[at] = merged;
  }
  return result;
}
function resetImport() { pending = null; $('importChoice').classList.add('hidden'); }
async function readImport(file) {
  resetImport();
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('The file is larger than 10 MB.');
    let data;
    try { data = JSON.parse(await file.text()); } catch { throw new Error('The file is not valid JSON.'); }
    pending = parseLibrary(data);
    $('backupStatus').textContent = '';
    $('importSummary').textContent = `Backup is valid: ${pending.length} titles. You have ${items.length} now.`;
    $('importChoice').classList.remove('hidden');
  } catch (error) {
    $('backupStatus').textContent = `Not imported. ${error.message}`;
  }
}
function applyImport(replace) {
  if (!pending) return;
  if (replace && !confirm(`Replace your ${items.length} titles with ${pending.length} from the backup?`)) return;
  const next = replace ? pending : mergeLibraries(items, pending);
  const count = pending.length;
  if (commit(next, 'Backup restored')) {
    $('backupStatus').textContent = `${replace ? 'Restored' : 'Merged'} ${count} titles.`;
    resetImport(); expanded = null; draft = {}; render();
  } else $('backupStatus').textContent = 'Not imported: the library could not be saved.';
}

/* ---------- events ---------- */
$('typeInput').addEventListener('change', () => {
  const type = $('typeInput').value;
  $('seasonField').classList.toggle('hidden', type !== 'tv' && type !== 'anime');
  $('yearField').classList.toggle('hidden', type === 'manga');
});
$('addForm').addEventListener('submit', event => {
  event.preventDefault();
  const type = $('typeInput').value;
  const typed = $('titleInput').value.trim();
  const item = { id: uid(), type, title: typed.replace(DASH, '').trim(), korean: $('koreanInput').checked || DASH.test(typed), rating: 0, note: '' };
  if (!item.title) return toast('Enter a title.', true);
  const text = $('yearInput').value;
  const year = text === '' || type === 'manga' ? null : Number(text);
  if (year !== null && !validYear(year)) return toast('Enter a year such as 2024, or leave it empty.', true);
  if (type === 'movie') Object.assign(item, { year, date: '', ...(year ? { years: [year] } : {}) });
  else if (type === 'manga') Object.assign(item, { read: 0, log: {} });
  else {
    const seasons = parseSeasons($('seasonsInput').value);
    if (!seasons) return toast('Use whole numbers up to 500 separated by commas, such as 12, 8.', true);
    Object.assign(item, { seasons, seasonNums: seasons.map((_, i) => i + 1), eps: {}, ...(year ? { years: [year], done: true } : {}) });
  }
  if (items.some(i => sameTitle(i, item))) return toast('That title is already in your library.', true);
  if (commit([item, ...items], 'Title added')) {
    $('titleInput').value = $('seasonsInput').value = '';
    $('koreanInput').checked = false;
  }
  render();
});
$('tabs').addEventListener('click', event => {
  const b = event.target.closest('button[data-filter]');
  if (!b) return;
  filter = b.dataset.filter; expanded = null; draft = {}; render();
});
$('searchInput').addEventListener('input', render);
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
for (const id of ['listText', 'listType', 'listYear']) $(id).addEventListener('input', resetList);
$('listConfirm').addEventListener('click', () => {
  if (!pendingList) return;
  const { next, added } = applyList(items, pendingList);
  const total = pendingList.length;
  if (commit(next, `Imported: ${added} new, ${total - added} already listed`)) {
    $('listDialog').close(); $('listText').value = ''; resetList();
  } else $('listPreview').prepend(el('p', {}, 'Not imported: the library could not be saved.'));
  render();
});
window.addEventListener('storage', event => {
  if (event.key === KEY || event.key === null) { load(); expanded = null; draft = {}; render(); }
});

$('logDate').value = today();
load();
render();
