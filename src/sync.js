// Release checks. Read-only: external data is kept apart from the library and never marks anything watched.
const KEY = 'watchlog.sync.v1';
const TTL = 12 * 3600e3;
const $ = id => document.getElementById(id);
const library = () => { try { const v = JSON.parse(localStorage.getItem('watchlog.v1')) || []; return Array.isArray(v) ? v : v.items || []; } catch { return []; } };
const readState = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
let state = readState();
let queue = Promise.resolve();   // one check at a time, none dropped
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); document.dispatchEvent(new Event('watchlog:posters')); } catch { $('syncStatus').textContent = 'Could not cache results: storage is full.'; } };
const el = (tag, text, props = {}) => Object.assign(document.createElement(tag), props, text === undefined ? {} : { textContent: text });
const btn = (text, fn) => el('button', text, { type: 'button', onclick: fn });
const day = t => (t ? new Date(t).toLocaleDateString() : 'date unknown');

async function request(url, body) {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000), ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (!res.ok) throw new Error(res.status === 429 ? 'Rate limited, try later' : `HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors) throw new Error('Provider returned an error');
  return json;
}
const anilist = async (query, variables) => (await request('https://graphql.anilist.co', { query, variables })).data;

const clean = t => t.replace(/^\s*[-–—]+\s*/, '').trim();
const isShow = i => (i.type === 'tv' || i.type === 'anime') && !i.stopped;   // stopped titles are not checked or listed
const viaOf = link => link.via || (link.season ? 'anime' : 'tv');
// Posters are only accepted from the two providers' image hosts.
const poster = url => (/^https:\/\/(static\.tvmaze\.com|s4\.anilist\.co)\/[\w./%-]+$/.test(url || '') ? url : '');
const thumb = url => (poster(url) ? [el('img', undefined, { src: url, alt: '', className: 'poster', loading: 'lazy', referrerPolicy: 'no-referrer' })] : []);
const providers = {
  tv: {
    name: 'TVmaze',
    async search(q) {
      const list = await request(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
      return list.slice(0, 6).map(({ show }) => ({ id: show.id, image: poster(show.image?.medium), title: String(show.name), info: `${(show.premiered || '').slice(0, 4) || 'year unknown'} · ${show.status}` }));
    },
    async details(id) {
      const show = await request(`https://api.tvmaze.com/shows/${Number(id)}?embed=episodes`);
      // The default list holds regular episodes only; specials are not included.
      const episodes = show._embedded.episodes.slice(0, 2000).filter(e => e.number).map(e => ({ key: `${Number(e.season)}x${Number(e.number)}`, at: e.airstamp ? Date.parse(e.airstamp) : null }));
      return { status: String(show.status), episodes, image: poster(show.image?.medium) };
    },
  },
  anime: {
    name: 'AniList',
    async search(q) {
      const data = await anilist('query($q:String){Page(perPage:6){media(search:$q,type:ANIME){id seasonYear format coverImage{medium} title{romaji english}}}}', { q });
      return data.Page.media.map(m => ({ id: m.id, image: poster(m.coverImage?.medium), title: String(m.title.english || m.title.romaji), info: `${m.title.romaji} · ${m.seasonYear || 'year unknown'} · ${m.format}` }));
    },
    async details(id, season) {
      const { Media: m } = await anilist('query($id:Int){Media(id:$id){coverImage{medium} status episodes nextAiringEpisode{episode airingAt}}}', { id });
      const next = m.nextAiringEpisode;
      const aired = next ? next.episode - 1 : m.status === 'FINISHED' ? m.episodes || 0 : 0;
      const episodes = Array.from({ length: Math.min(aired, 2000) }, (_, i) => ({ key: `${season}x${i + 1}`, at: 0 }));
      if (next) episodes.push({ key: `${season}x${next.episode}`, at: next.airingAt * 1000 });
      return { status: String(m.status), episodes, image: poster(m.coverImage?.medium) };
    },
  },
};

const sync = (ids, force) => (queue = queue.then(() => check(ids, force)).catch(() => {}));
async function check(ids, force) {
  if (!navigator.onLine) return draw();
  for (const item of library()) {
    const link = state[item.id];
    if (!link || !isShow(item) || (ids && !ids.includes(item.id)) || (!force && link.image !== undefined && Date.now() - (link.tried || 0) < TTL)) continue;
    link.tried = Date.now();
    try {
      Object.assign(link, await providers[viaOf(link)].details(link.ext, link.season), { checked: Date.now(), error: '' });
      const counts = {};
      for (const e of link.episodes) {
        if (e.at === null || e.at > Date.now()) continue;
        const [n, ep] = e.key.split('x').map(Number);
        counts[n] = Math.max(counts[n] || 0, ep);
      }
      document.dispatchEvent(new CustomEvent('watchlog:seasons', { detail: { id: item.id, counts } }));
    } catch (error) {
      link.error = error.message;   // earlier results are kept
    }
    save(); draw();
    await new Promise(ok => setTimeout(ok, 700));
  }
  draw();
}

function connect(item, c, via, season = 0) {
  state[item.id] = { via, ext: c.id, title: c.title, season, image: c.image || undefined };
  save();
}
async function match(item, box, via = 'tv') {
  box.replaceChildren(el('p', 'Searching…'));
  try {
    const found = await providers[via].search(clean(item.title));
    box.replaceChildren(el('p', found.length ? 'Choose the right one:' : 'No matches.'), ...found.map(c => { const choice = btn(`${c.title} (${c.info})`, () => {
      // AniList lists each season as its own entry, so the season cannot be guessed.
      const season = via === 'anime' ? Number(prompt('Which of your season numbers is this entry?', '1')) : 0;
      if (via === 'anime' && !(Number.isInteger(season) && season > 0)) return;
      connect(item, c, via, season); sync([item.id], true);
    }); choice.prepend(...thumb(c.image)); return choice; }));
  } catch (error) { box.replaceChildren(el('p', `Search failed: ${error.message}`)); }
}

// Looks up every unlinked title and proposes only unambiguous exact-title matches.
async function matchAll() {
  const box = $('bulk');
  const todo = library().filter(i => isShow(i) && !state[i.id]).slice(0, 40);
  const found = [];
  $('matchAll').disabled = true;
  for (const [n, item] of todo.entries()) {
    box.replaceChildren(el('p', `Searching ${n + 1} of ${todo.length}…`));
    try {
      const name = clean(item.title).toLowerCase();
      const exact = (await providers.tv.search(clean(item.title))).filter(c => c.title.toLowerCase() === name);
      if (exact.length === 1) found.push([item, exact[0]]);
    } catch { break; }
    await new Promise(ok => setTimeout(ok, 600));
  }
  $('matchAll').disabled = false;
  const rows = found.map(([item, c]) => {
    const tick = el('input', undefined, { type: 'checkbox', checked: true });
    const row = el('label', undefined, { className: 'check' });
    row.append(tick, ...thumb(c.image), `${clean(item.title)} → ${c.title} (${c.info})`);
    return { row, tick, item, c };
  });
  box.replaceChildren(el('p', rows.length ? `Untick any wrong match. ${todo.length - rows.length} need choosing by hand.` : 'No exact matches. Link these one by one.'), ...rows.map(r => r.row));
  if (rows.length) box.append(btn('Link ticked titles', () => {
    const chosen = rows.filter(r => r.tick.checked);
    chosen.forEach(r => connect(r.item, r.c, 'tv'));
    box.replaceChildren();
    sync(chosen.map(r => r.item.id), true);
  }));
}
const label = k => `S${k.replace('x', ' E')}`;
const mark = (id, keys, undated) => document.dispatchEvent(new CustomEvent('watchlog:watched', { detail: { id, keys, undated } }));
function card(item) {
  const link = state[item.id];
  const box = el('details', undefined, { className: 'season' });
  const results = el('div', undefined, { className: 'sync-results' });
  const title = clean(item.title);
  if (!link) {
    box.append(el('summary', `${title}: not linked`), btn('Find on TVmaze', () => match(item, results)));
    if (item.type === 'anime') box.append(btn('Find on AniList', () => match(item, results, 'anime')));
    box.append(results);
    return { box, count: 0 };
  }
  const provider = providers[viaOf(link)];
  const eps = link.episodes || [];
  const unseen = eps.filter(e => e.at !== null && e.at <= Date.now() && !Object.hasOwn(item.eps || {}, e.key));
  const unknown = eps.filter(e => e.at === null).length;
  box.append(el('summary', `${title}: ${link.checked ? `${unseen.length} to watch` : 'not checked yet'}`),
    el('p', `${provider.name}: ${link.title} · ${link.status || 'status unknown'} · checked ${link.checked ? new Date(link.checked).toLocaleString() : 'never'}${link.error ? ` · last attempt failed: ${link.error}` : ''}`, { className: 'small' }));
  if (unknown) box.append(el('p', `${unknown} listed without an air date.`, { className: 'small' }));
  if (unseen.length) {
    const seasons = [...new Set(unseen.map(e => e.key.split('x')[0]))];
    const bulk = el('div', undefined, { className: 'row' });
    const markMany = (keys, what) => { if (confirm(`Mark ${what} of ${title} as watched, with no watch date? Check the numbering matches yours.`)) mark(item.id, keys, true); };
    seasons.forEach(n => bulk.append(btn(`✓ Season ${n}`, () => markMany(unseen.filter(e => e.key.split('x')[0] === n).map(e => e.key), `season ${n}`))));
    bulk.append(btn('✓ All aired', () => markMany(unseen.map(e => e.key), 'all aired episodes')));
    const grid = el('div', undefined, { className: 'episodes' });
    unseen.slice(0, 60).forEach(e => grid.append(btn(label(e.key), () => mark(item.id, [e.key], false))));
    box.append(bulk, el('p', 'Or tap one episode to mark it watched today:', { className: 'small' }), grid);
  }
  box.append(btn('Stop watching', () => document.dispatchEvent(new CustomEvent('watchlog:stop', { detail: { id: item.id } }))), btn('Check now', () => sync([item.id], true)), btn('Unlink', () => { delete state[item.id]; save(); draw(); }));
  box.querySelector('summary').prepend(...thumb(link.image));
  return { box, count: unseen.length };
}
function upcoming() {
  const rows = library().filter(i => isShow(i) && state[i.id]).flatMap(i => (state[i.id].episodes || []).filter(e => e.at > Date.now()).map(e => ({ at: e.at, text: `${day(e.at)} · ${clean(i.title)} ${label(e.key)}` })));
  rows.sort((a, b) => a.at - b.at);
  return rows.length ? rows.slice(0, 100).map(r => el('p', r.text)) : [el('p', 'No dated upcoming episodes for linked shows.')];
}
let view = 'watch';
function draw() {
  if (!$('syncDialog').open) return;
  const open = new Set([...$('syncList').querySelectorAll('details[open]')].map(d => d.dataset.id));
  const cards = library().filter(isShow).map(item => {
    const c = card(item); c.box.dataset.id = item.id; c.box.open = open.has(item.id); return c;
  });
  cards.sort((a, b) => b.count - a.count);
  $('syncStatus').textContent = `${navigator.onLine ? '' : 'Offline: showing saved results. '}${cards.reduce((n, c) => n + c.count, 0)} aired episodes to watch.`;
  $('viewWatch').classList.toggle('primary', view === 'watch');
  $('viewNext').classList.toggle('primary', view === 'next');
  $('syncList').replaceChildren(...(view === 'next' ? upcoming() : cards.map(c => c.box)));
}

$('matchAll').addEventListener('click', matchAll);
$('viewWatch').addEventListener('click', () => { view = 'watch'; draw(); });
$('viewNext').addEventListener('click', () => { view = 'next'; draw(); });
$('syncBtn').addEventListener('click', () => { $('syncDialog').showModal(); draw(); });
$('closeSync').addEventListener('click', () => $('syncDialog').close());
$('syncAll').addEventListener('click', () => sync(null, true));
document.addEventListener('watchlog:changed', draw);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
sync();
