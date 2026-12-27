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
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const thisYear = () => new Date().getFullYear();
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
    if (item.views !== undefined && (!Array.isArray(item.views) || item.views.some(v => typeof v !== 'string' || !isDate(v)))) fail('invalid viewing dates');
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
// One of: 'new' (not started), 'active' (in progress), 'done' (watched or completed).
function stateOf(item) {
  if (item.type === 'movie') return validYear(Number(item.year)) || item.done ? 'done' : 'new';
  if (item.type === 'manga') return item.done ? 'done' : item.read > 0 || yearsOf(item).length ? 'active' : 'new';
  const p = progress(item);
  if (item.done || p.remaining === 0) return 'done';
  return p.watched || yearsOf(item).length ? 'active' : 'new';
}
const STATE_LABELS = {
  movie: { new: 'To watch', done: 'Watched' },
  series: { new: 'Not started', active: 'In progress', done: 'Completed' },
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
    ['Movies watched', items.filter(i => i.type === 'movie' && stateOf(i) === 'done').length],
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
    grid.append(field(item, 'date', 'Watched date (optional)', item.date, 'date'));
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
      // Clearing every year on a watched movie falls back to the current year.
      changes.year = changes.years.length ? changes.years.at(-1) : validYear(Number(item.year)) ? thisYear() : null;
      if (!changes.years.length && changes.year) changes.years = [changes.year];
      if (changes.views === undefined && item.views) changes.views = item.views.filter(v => changes.years.includes(Number(v.slice(0, 4))));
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
        if (!Object.hasOwn(t.eps, key)) { t.eps[key] = date; t.last = date; }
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
      update(item.id, t => {
        if (seen) { t.date = ''; t.year = null; delete t.years; delete t.views; delete t.done; }
        else addViewing(t, logDate());
      });
    }));
    if (seen) actions.append(button('Add another viewing', () => {
      delete draft.date; delete draft.years;
      update(item.id, t => addViewing(t, logDate()), 'Viewing added');
    }));
  }
  if (isSeries(item) || item.type === 'manga') {
    const done = stateOf(item) === 'done';
    actions.append(button(done ? 'Mark as not completed' : 'Mark as completed', () => {
      if (done && !confirm('Mark as not completed? Episode history is kept.')) return;
      if (!done && isSeries(item) && !confirm('Mark as completed? Unticked episodes in known seasons will be dated with the selected date.')) return;
      delete draft.years;
      update(item.id, t => {
        t.done = !done;
        if (!done) completeTitle(t, logDate());
        // A show with every episode ticked stays completed until one is unticked.
      });
    }));
    if (done && isSeries(item) && progress(item).remaining === 0) actions.lastChild.remove();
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
  if (item.views?.length) box.append(el('p', { class: 'small' }, `Viewings: ${item.views.map(fmtDate).join(', ')}`));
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
  if (item.added) copy.append(el('div', { class: 'meta' }, `Added ${fmtDate(item.added)}`));
  if (item.rating) copy.append(el('div', { class: 'meta' }, `Rated ${item.rating}/5`));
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
    if (/^\d{4}$/.test(bare) && isListYear(Number(bare))) { year = Number(bare); freshYear = true; todo = false; return; }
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
    line = line.replace(/^(?:[•*·]|\d{1,3}[.)](?=\s))\s*/, '');
    const dashed = DASH.test(line);
    let title = line.replace(DASH, '').trim();
    const entry = { type, korean: koreanSection || (dashed && dashIsKorean), year: year ?? fallbackYear, todo: todo || unchecked, read: 0 };
    // Details written by the text export.
    const take = pattern => { const m = title.match(pattern); if (m) title = title.slice(0, m.index).trim(); return m; };
    for (let more = true; more;) {
      let m;
      more = false;
      if ((m = take(/\s+[–—-]\s+★\s?([1-5])$/))) { entry.rating = Number(m[1]); more = true; }
      if (take(/\s+[–—-]\s+favourite$/i)) { entry.favorite = true; more = true; }
      if (take(/\s+[–—-]\s+completed$/i)) { entry.completed = true; more = true; }
      if ((m = take(/\s+[–—-]\s+(\d+)(?:\/\d+)? episodes$/i))) { entry.partial = true; more = true; }
      if ((m = take(/\s+[–—-]\s+(?:watched|last read|last watched)\s+(\d{4}-\d{2}-\d{2})$/i))) { entry.date = m[1]; more = true; }
      if (type === 'manga' && (m = take(/(?:\s*[–—:,(-]\s*|\s+)(?:ch|chapter)\.?\s*(\d+(?:\.\d+)?)\)?$/i))) { entry.read = Number(m[1]); more = true; }
    }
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
    if (e.favorite) item.favorite = true;
    if (e.rating && !item.rating) item.rating = e.rating;
    if (!e.todo) {
      // A new title with no year gets the current year. An existing one only gains years that were written down.
      const year = e.year ?? (e.date ? Number(e.date.slice(0, 4)) : !undated && (isNew || stateOf(item) === 'new') ? thisYear() : null);
      const wasNew = stateOf(item) === 'new';
      const years = new Set(item.years || (item.type === 'movie' && validYear(Number(item.year)) ? [Number(item.year)] : []));
      if (year) years.add(year);
      if (years.size) item.years = [...years].sort((a, b) => a - b);
      if (item.type === 'movie') {
        item.year = item.years?.at(-1) ?? item.year;
        if (!validYear(Number(item.year))) item.done = true;
        if (e.date && e.date.startsWith(String(item.year))) item.date = e.date;
        else if (item.date && !item.date.startsWith(String(item.year))) { item.views = [...new Set([...(item.views || []), item.date])].sort(); item.date = ''; }
      } else {
        if (e.date && !item.last) item.last = e.date;
        if (item.type === 'manga') item.read = Math.max(item.read, e.read);
        // Never turns a title that is already in progress into a completed one.
        if (e.completed || (item.type !== 'manga' && wasNew && !e.partial)) item.done = true;
      }
    }
    const label = `${e.title} (${LABELS[e.type]}${e.todo ? ', to watch' : e.year ? `, ${e.year}` : ''})`;
    if (isNew) report.added.push(label);
    else if (JSON.stringify(item) !== before) report.updated.push(label);
    else report.skipped.push(label);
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
  const parts = [`• ${nameOf(i)}`];
  if (i.type === 'manga') {
    if (i.read) parts.push(`Chapter ${i.read}`);
    if (i.done) parts.push('Completed');
    if (i.last) parts.push(`last read ${i.last}`);
  } else if (isSeries(i)) {
    const p = progress(i);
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
    const views = [...new Set([...(old.views || []), ...(next.views || [])])].sort();
    if (views.length) merged.views = views;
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
  const movie = type === 'movie';
  $('watchedField').classList.toggle('hidden', type === 'manga');
  $('yearField').classList.toggle('hidden', type === 'manga');
  $('yearInput').placeholder = `Empty = ${thisYear()}`;
});
$('addForm').addEventListener('submit', event => {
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
    Object.assign(item, { year, date: '', ...(year ? { years: [year] } : {}) });
  } else if (type === 'manga') Object.assign(item, { read: 0, log: {} });
  else {
    const seasons = parseSeasons($('seasonsInput').value);
    if (!seasons) return toast('Use whole numbers up to 500 separated by commas, such as 12, 8.', true);
    Object.assign(item, { seasons, seasonNums: seasons.map((_, i) => i + 1), eps: {}, ...(year ? { years: [year], done: true } : {}) });
  }
  if (items.some(i => sameTitle(i, item))) return toast('That title is already in your library.', true);
  if (commit([item, ...items], 'Title added')) {
    $('titleInput').value = $('seasonsInput').value = '';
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
$('listConfirm').addEventListener('click', () => {
  if (!pendingList) return;
  const { next, report } = applyList(items, pendingList, $('listUndated').checked);
  if (commit(next, `Imported: ${report.added.length} added, ${report.updated.length} updated, ${report.skipped.length} skipped`)) {
    $('listDialog').close(); $('listText').value = ''; resetList();
  } else $('listPreview').prepend(el('p', {}, 'Not imported: the library could not be saved.'));
  render();
});
window.addEventListener('storage', event => {
  if (event.key === KEY || event.key === null) { load(); expanded = null; draft = {}; render(); }
});

$('startFresh').addEventListener('click', () => {
  if (!confirm('Start with an empty library? The unreadable data is kept under a separate name in this browser.')) return;
  try {
    localStorage.setItem(`${KEY}.corrupt-${Date.now()}`, storedRaw);
    localStorage.removeItem(KEY);
  } catch {
    toast('Could not save a copy, so nothing was changed. Download the data instead.', true);
    return;
  }
  load(); render();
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
