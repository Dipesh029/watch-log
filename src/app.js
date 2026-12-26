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
const isWatched = item => item.type === 'movie' ? item.year != null : progress(item).remaining === 0;
const lastActivity = item => String((item.type === 'movie' ? item.date : item.last) || '');
function progressText(item) {
  const p = progress(item);
  return `${p.watched} episodes watched, ${p.remaining === null ? 'total unknown' : `${p.remaining} remaining`}`;
}
function status(item) {
  if (item.type === 'movie') return item.year == null ? 'To watch' : `Watched ${item.date ? fmtDate(item.date) : `in ${item.year}`}`;
  if (item.type === 'manga') return item.read ? `Chapter ${item.read}, last read ${fmtDate(item.last)}` : 'Not started';
  const p = progress(item);
  return `${progressText(item)}${p.watched ? `, last watched ${fmtDate(item.last)}` : ''}`;
}
function parseSeasons(text) {
  if (!text.trim()) return [];
  const parts = text.split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length > 100 || parts.some(s => !/^\d+$/.test(s) || Number(s) > 500)) return null;
  return parts.map(Number);
}
function parseYear(text) {
  if (text === '') return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1800 && n <= 3000 ? n : undefined;
}
const sameTitle = (a, b) => a.type === b.type && a.title.trim().toLowerCase() === b.title.trim().toLowerCase() && (a.released ?? null) === (b.released ?? null);

/* ---------- rendering ---------- */
function renderSummary() {
  const stats = [
    ['Titles', items.length],
    ['Movies watched', items.filter(i => i.type === 'movie' && i.year != null).length],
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
function editForm(item) {
  const form = el('form', { class: 'edit-form', novalidate: '' });
  const grid = el('div', { class: 'detail-grid' });
  grid.append(field(item, 'title', 'Title', item.title, 'text', { maxlength: 200 }));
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
    grid.append(field(item, 'released', 'Release year', item.released, 'number'),
      field(item, 'date', 'Watched date', item.date, 'date'));
  }
  if (item.type === 'manga') {
    grid.append(field(item, 'read', 'Last read chapter', item.read, 'number', { min: 0, step: 'any' }),
      field(item, 'last', 'Last read date', item.last, 'date'));
  }
  grid.append(field(item, 'rating', 'Rating (0–5)', item.rating || 0, 'number', { min: 0, max: 5 }));
  form.append(grid, field(item, 'note', 'Notes', item.note, 'textarea', { maxlength: 5000 }));
  if (item.type === 'manga') {
    const check = el('label', { class: 'check' });
    const box = el('input', { type: 'checkbox', name: 'skipLog' });
    box.checked = !!draft.skipLog;
    box.addEventListener('change', () => { draft.skipLog = box.checked; });
    check.append(box, document.createTextNode('Correction only: leave yearly history unchanged'));
    form.append(check);
  }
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
  if (d.released !== undefined) {
    changes.released = parseYear(d.released);
    if (changes.released === undefined) return toast('Release year must be between 1800 and 3000.', true);
  }
  if (d.date !== undefined && d.date !== (item.date || '')) {
    changes.date = d.date;
    if (d.date) changes.year = Number(d.date.slice(0, 4));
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
        if (t.year == null) { t.date = logDate(); t.year = Number(t.date.slice(0, 4)); }
        else { t.date = ''; t.year = null; }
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
    if (!confirm(`Delete "${item.title}" and its history?`)) return;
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
  const meta = [LABELS[item.type], item.type === 'movie' && item.released ? `Released ${item.released}` : '', status(item)].filter(Boolean).join(' · ');
  copy.append(el('h2', { class: 'item-title' }, `${item.favorite ? '★ ' : ''}${item.title}`), el('div', { class: 'meta' }, meta));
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
  const list = items.filter(i =>
    (filter === 'all' || i.type === filter) &&
    (!$('favFilter').checked || i.favorite) &&
    (state === 'all' || (i.type !== 'manga' && isWatched(i) === (state === 'watched'))) &&
    i.title.toLowerCase().includes(query));
  if (sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
  if (sort === 'rating') list.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0) || a.title.localeCompare(b.title));
  if (sort === 'activity') list.sort((a, b) => lastActivity(b).localeCompare(lastActivity(a)));
  return list;
}
function render() {
  const focus = document.activeElement?.closest?.('#library') ? document.activeElement.getAttribute('aria-label') || document.activeElement.textContent : null;
  renderSummary();
  $('tabs').querySelectorAll('button').forEach(b => {
    b.classList.toggle('active', b.dataset.filter === filter);
    b.setAttribute('aria-pressed', b.dataset.filter === filter);
  });
  const shown = visibleItems();
  $('resultCount').textContent = `${shown.length} of ${items.length} titles`;
  if (shown.length) $('library').replaceChildren(...shown.map(renderCard));
  else {
    const empty = el('div', { class: 'empty' });
    empty.append(el('strong', {}, items.length ? 'No titles match' : 'No titles yet'),
      el('span', {}, items.length ? 'Change the search or filters.' : 'Add a title above, or restore a backup.'));
    $('library').replaceChildren(empty);
  }
  if (focus) [...$('library').querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === focus)?.focus({ preventScroll: true });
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
  const lines = ['WATCH LOG', `Exported: ${new Date().toLocaleString()}`];
  for (const [type, heading] of [['movie', 'MOVIES'], ['tv', 'TV SHOWS'], ['anime', 'ANIME'], ['manga', 'MANGA']]) {
    lines.push('', heading);
    const group = items.filter(i => i.type === type);
    if (!group.length) lines.push('(none)');
    for (const i of group) {
      if (type === 'movie') lines.push(`- ${i.title}${i.released ? ` (${i.released})` : ''} | ${status(i)}${extra(i)}`);
      else if (type === 'manga') lines.push(`- ${i.title} | ${status(i)} | By year: ${yearlyHistory(i) || 'none'}${extra(i)}`);
      else {
        lines.push(`- ${i.title} | ${status(i)}${extra(i)}`);
        sortedEpisodes(i).forEach(([k, date]) => lines.push(`    ${episodeName(k)}: ${fmtDate(date)}`));
      }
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
    const merged = { ...old, ...next, id: old.id, favorite: !!(old.favorite || next.favorite), rating: next.rating || old.rating || 0, note: next.note || old.note || '' };
    if (next.type === 'movie') {
      merged.released = next.released ?? old.released ?? null;
      if (next.year == null) { merged.year = old.year ?? null; merged.date = old.date || ''; }
      else merged.date = next.date || (next.year === old.year ? old.date || '' : '');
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
  $('yearField').classList.toggle('hidden', type !== 'movie');
});
$('addForm').addEventListener('submit', event => {
  event.preventDefault();
  const type = $('typeInput').value;
  const item = { id: uid(), type, title: $('titleInput').value.trim(), rating: 0, note: '' };
  if (!item.title) return toast('Enter a title.', true);
  if (type === 'movie') {
    const released = parseYear($('yearInput').value);
    if (released === undefined) return toast('Release year must be between 1800 and 3000.', true);
    Object.assign(item, { released, year: null, date: '' });
  } else if (type === 'manga') Object.assign(item, { read: 0, log: {} });
  else {
    const seasons = parseSeasons($('seasonsInput').value);
    if (!seasons) return toast('Use whole numbers up to 500 separated by commas, such as 12, 8.', true);
    Object.assign(item, { seasons, seasonNums: seasons.map((_, i) => i + 1), eps: {} });
  }
  if (items.some(i => sameTitle(i, item))) return toast('That title is already in your library.', true);
  if (commit([item, ...items], 'Title added')) {
    $('titleInput').value = $('yearInput').value = $('seasonsInput').value = '';
  }
  render();
});
$('tabs').addEventListener('click', event => {
  const b = event.target.closest('button[data-filter]');
  if (!b) return;
  filter = b.dataset.filter; expanded = null; draft = {}; render();
});
$('searchInput').addEventListener('input', render);
for (const id of ['statusFilter', 'sortInput', 'favFilter']) $(id).addEventListener('change', render);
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
window.addEventListener('storage', event => {
  if (event.key === KEY || event.key === null) { load(); expanded = null; draft = {}; render(); }
});

$('logDate').value = today();
load();
render();
