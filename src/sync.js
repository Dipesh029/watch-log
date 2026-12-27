// Release checks. Read-only: external data is kept apart from the library and never marks anything watched.
const KEY = 'watchlog.sync.v1';
const TTL = 12 * 3600e3;
const $ = id => document.getElementById(id);
const library = () => { try { const v = JSON.parse(localStorage.getItem('watchlog.v1')) || []; return Array.isArray(v) ? v : v.items || []; } catch { return []; } };
const readState = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
let state = readState();
let queue = Promise.resolve();   // one check at a time, none dropped
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { $('syncStatus').textContent = 'Could not cache results: storage is full.'; } };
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

const providers = {
  tv: {
    name: 'TVmaze',
    async search(q) {
      const list = await request(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
      return list.slice(0, 6).map(({ show }) => ({ id: show.id, title: String(show.name), info: `${(show.premiered || '').slice(0, 4) || 'year unknown'} · ${show.status}` }));
    },
    async details(id) {
      const show = await request(`https://api.tvmaze.com/shows/${Number(id)}?embed=episodes`);
      // The default list holds regular episodes only; specials are not included.
      const episodes = show._embedded.episodes.slice(0, 2000).filter(e => e.number).map(e => ({ key: `${Number(e.season)}x${Number(e.number)}`, at: e.airstamp ? Date.parse(e.airstamp) : null }));
      return { status: String(show.status), episodes };
    },
  },
  anime: {
    name: 'AniList',
    async search(q) {
      const data = await anilist('query($q:String){Page(perPage:6){media(search:$q,type:ANIME){id seasonYear format title{romaji english}}}}', { q });
      return data.Page.media.map(m => ({ id: m.id, title: String(m.title.english || m.title.romaji), info: `${m.title.romaji} · ${m.seasonYear || 'year unknown'} · ${m.format}` }));
    },
    async details(id, season) {
      const { Media: m } = await anilist('query($id:Int){Media(id:$id){status episodes nextAiringEpisode{episode airingAt}}}', { id });
      const next = m.nextAiringEpisode;
      const aired = next ? next.episode - 1 : m.status === 'FINISHED' ? m.episodes || 0 : 0;
      const episodes = Array.from({ length: Math.min(aired, 2000) }, (_, i) => ({ key: `${season}x${i + 1}`, at: 0 }));
      if (next) episodes.push({ key: `${season}x${next.episode}`, at: next.airingAt * 1000 });
      return { status: String(m.status), episodes };
    },
  },
};

const sync = (ids, force) => (queue = queue.then(() => check(ids, force)).catch(() => {}));
async function check(ids, force) {
  if (!navigator.onLine) return draw();
  for (const item of library()) {
    const link = state[item.id];
    if (!link || !providers[item.type] || (ids && !ids.includes(item.id)) || (!force && Date.now() - (link.tried || 0) < TTL)) continue;
    link.tried = Date.now();
    try {
      Object.assign(link, await providers[item.type].details(link.ext, link.season), { checked: Date.now(), error: '' });
    } catch (error) {
      link.error = error.message;   // earlier results are kept
    }
    save(); draw();
    await new Promise(ok => setTimeout(ok, 700));
  }
  draw();
}

async function match(item, box) {
  box.replaceChildren(el('p', 'Searching…'));
  try {
    const found = await providers[item.type].search(item.title.replace(/^\s*[-–—]+\s*/, ''));
    box.replaceChildren(el('p', found.length ? 'Choose the right one:' : 'No matches.'), ...found.map(c => btn(`${c.title} (${c.info})`, () => {
      // AniList lists each season as its own entry, so the season cannot be guessed.
      const season = item.type === 'anime' ? Number(prompt('Which of your season numbers is this entry?', '1')) : 0;
      if (item.type === 'anime' && !(Number.isInteger(season) && season > 0)) return;
      state[item.id] = { ext: c.id, title: c.title, season };
      save(); sync([item.id], true);
    })));
  } catch (error) { box.replaceChildren(el('p', `Search failed: ${error.message}`)); }
}

function card(item) {
  const link = state[item.id];
  const provider = providers[item.type];
  const box = el('details', undefined, { className: 'season' });
  const results = el('div', undefined, { className: 'sync-results' });
  const title = item.title.replace(/^\s*[-–—]+\s*/, '');
  if (!link) {
    box.append(el('summary', `${title}: not linked`), btn(`Find on ${provider.name}`, () => match(item, results)), results);
    return { box, count: 0 };
  }
  const eps = link.episodes || [];
  const unseen = eps.filter(e => e.at !== null && e.at <= Date.now() && !Object.hasOwn(item.eps || {}, e.key));
  const upcoming = eps.filter(e => e.at > Date.now());
  const unknown = eps.filter(e => e.at === null).length;
  const label = k => `S${k.replace('x', ' E')}`;
  box.append(el('summary', `${title}: ${link.checked ? `${unseen.length} aired, unwatched` : 'not checked yet'}`),
    el('p', `${provider.name}: ${link.title} · ${link.status || 'status unknown'} · checked ${link.checked ? new Date(link.checked).toLocaleString() : 'never'}${link.error ? ` · last attempt failed: ${link.error}` : ''}`, { className: 'small' }));
  if (upcoming.length) box.append(el('p', `Upcoming: ${upcoming.slice(0, 5).map(e => `${label(e.key)} on ${day(e.at)}`).join(', ')}`));
  if (unknown) box.append(el('p', `${unknown} listed without an air date.`, { className: 'small' }));
  if (unseen.length) {
    const grid = el('div', undefined, { className: 'episodes' });
    unseen.slice(0, 60).forEach(e => grid.append(btn(label(e.key), () => {
      if (confirm(`Mark ${label(e.key)} as watched? Check the numbering matches yours.`)) document.dispatchEvent(new CustomEvent('watchlog:watched', { detail: { id: item.id, key: e.key } }));
    })));
    box.append(el('p', 'Tap an episode once you have watched it:', { className: 'small' }), grid);
  }
  box.append(btn('Check now', () => sync([item.id], true)), btn('Unlink', () => { delete state[item.id]; save(); draw(); }));
  return { box, count: unseen.length };
}

function draw() {
  if (!$('syncDialog').open) return;
  const open = new Set([...$('syncList').querySelectorAll('details[open]')].map(d => d.dataset.id));
  const cards = library().filter(i => providers[i.type]).map(item => {
    const c = card(item); c.box.dataset.id = item.id; c.box.open = open.has(item.id); return c;
  });
  cards.sort((a, b) => b.count - a.count);
  $('syncStatus').textContent = `${navigator.onLine ? '' : 'Offline: showing saved results. '}${cards.reduce((n, c) => n + c.count, 0)} aired episodes unwatched.`;
  $('syncList').replaceChildren(...cards.map(c => c.box));
}

$('syncBtn').addEventListener('click', () => { $('syncDialog').showModal(); draw(); });
$('closeSync').addEventListener('click', () => $('syncDialog').close());
$('syncAll').addEventListener('click', () => sync(null, true));
document.addEventListener('watchlog:changed', draw);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
sync();
