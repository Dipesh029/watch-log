import {
  addSeason, addTitle, applyAnilistPick, applyChapterRun, applyRestore, applyShowSync,
  clearMangaMatch, confirmMangaMatch, episodeLabel, episodeNumbers, exportBackup,
  formatDay, hasAired, isEpisodeType, markEpisode, markLocalChapterFailures,
  markMovieUnwatched, markMovieWatched, newRunId, nextEpisode, parseBackup,
  prepareChapterDispatch, previewRestore, removeTitle, seasonLabel, seenCount,
  setMovieWatchedDate, setRead, setReleasedYear, setSeasonCount, toggleEpisode,
  toggleSeason, visibleTotal, yearBuckets, yearOf
} from './logic.js';
import { dispatchChapterCheck, fetchRepoFacts, parseRepo, publicRepoWarning, redact } from './github.js';
import { createMemoryStorage, createStore, loadRepo, saveRepo } from './storage.js';

const TABS = { movie: 'Movies', tv: 'Shows', anime: 'Anime', manga: 'Manga', picks: 'Picks', years: 'By year', sync: 'Sync' };
const browserStorage = (() => {
  try {
    const probe = '__watchlog_probe';
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
})();
const memory = createMemoryStorage();
const backend = browserStorage || memory;
const store = createStore(backend);
const loaded = store.load();
let items = loaded.ok ? loaded.items : [];
let storageMode = !browserStorage ? 'unavailable' : (loaded.ok ? 'ok' : loaded.reason);
let tab = 'tv';
let open = null;
let q = '';
let when = new Date().toLocaleDateString('en-CA');
let kf = 'all';
let pf = 'all';
let hits = [];
let token = '';
let ghRepo = loadRepo(backend);
let repoFacts = null;
let publicAck = false;
let pendingPublic = null;
let pendingRestore = null;
let busy = false;
let timer;
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"]/g, char => ({ '&': '&', '<': '<', '>': '>', '"': '"' }[char]));
const stars = count => '★'.repeat(Math.min(5, +count || 0));
const say = text => {
  $('msg').innerHTML = text ? `<span>${esc(text)}</span>` : '';
  clearTimeout(timer);
  timer = setTimeout(() => { $('msg').innerHTML = ''; }, 5000);
};
const field = (label, name, type, value) => `<label>${label} <input type="${type}" data-f="${name}" value="${esc(value || '')}" ${type === 'number' ? 'min="0" class="narrow"' : ''}></label>`;

function saveMessage(result) {
  if (result.error === 'quota') return 'Could not save because browser storage is full. Download a backup before leaving this page.';
  if (result.error === 'corrupt') return 'Saved data could not be read, so this change was not saved.';
  return 'Could not save. Download a backup before leaving this page.';
}

function persist(success) {
  const result = store.save(items);
  if (!result.ok) {
    say(saveMessage(result));
    return false;
  }
  if (success) say(success);
  return true;
}

function replaceItems(next, success) {
  const result = store.save(next);
  if (!result.ok) {
    say(result.error === 'corrupt' ? 'Restore was not saved. Your existing library is unchanged.' : saveMessage(result).replace('this change was not saved', 'your existing library is unchanged'));
    return false;
  }
  items = next;
  if (success) say(success);
  return true;
}

function blocked() {
  if (storageMode !== 'corrupt') return false;
  say('Saved data could not be read. Download it, or start a new list, before changing anything.');
  return true;
}

function status(item) {
  if (item.type === 'movie') {
    if (item.year === null) {
      return (Number.isInteger(item.released) ? `Released ${item.released}. ` : '') + 'To watch';
    }
    const released = Number.isInteger(item.released) ? `Released ${item.released}. ` : '';
    return released + 'Watched: ' + (item.date ? formatDay(item.date) : (item.year || 'date unknown'));
  }
  const last = `Last: ${item.last ? formatDay(item.last) + (item.lastWhat ? ', ' + esc(item.lastWhat) : '') : 'not recorded'}`;
  if (item.type === 'manga') {
    const fresh = item.latest > item.read ? `<b>${item.latest - item.read} new to read</b><br>` : '';
    return `${fresh}Chapter ${item.read || 0}${item.latest ? ` of ${+item.latest}` : ''}<br>${last}${item.next ? '<br>Next release: ' + formatDay(item.next) : ''}${syncNote(item)}`;
  }
  const next = nextEpisode(item);
  return `${seenCount(item)} of ${visibleTotal(item)} episodes<br>${last}<br>Next: ${next ? esc(episodeLabel(next)) + (hasAired(item, next) ? '' : ', not aired yet') : 'all caught up'}${item.next ? '<br>Next release: ' + formatDay(item.next) : ''}${item.latestEp ? '<br>Latest aired: ' + esc(item.latestEp) : ''}${item.seasonWarning ? '<br>Watched episodes were kept because the provider season numbers changed.' : ''}`;
}

function syncNote(item) {
  if (!item.syncStatus || item.syncStatus === 'ok' || item.syncStatus === 'matched') {
    const ids = [item.anilistId ? 'AniList ' + item.anilistId : '', item.mid ? 'MangaUpdates ' + item.mid : ''].filter(Boolean).join(' · ');
    return ids ? '<br>' + esc(ids) : '';
  }
  const friendly = {
    invalid_id: 'the MangaUpdates id is not valid',
    id_mismatch: 'the provider returned a different series, so nothing was replaced',
    rate_limited: 'MangaUpdates rate limited the check',
    not_found: 'the record was not found',
    provider_error: 'MangaUpdates could not be reached'
  };
  if (item.syncStatus === 'unmatched') {
    return '<br>' + (item.pendingMatches?.length ? 'Confirm the MangaUpdates match. Nothing was assigned automatically.' : 'No MangaUpdates match yet.');
  }
  if (item.syncStatus === 'unavailable') return '<br>MangaUpdates record was not found. Reading progress was kept.';
  const why = friendly[item.syncError] || 'the check did not finish';
  return `<br>Sync failed (${esc(why)}). Reading progress was kept.`;
}

function card(item) {
  const art = /^https:\/\//.test(item.img || '') ? `<img class="art" src="${esc(item.img)}" alt="">` : `<span class="art">${esc((item.title || '?')[0].toUpperCase())}</span>`;
  const pct = isEpisodeType(item.type) ? seenCount(item) / (visibleTotal(item) || 1) : item.type === 'manga' && item.latest ? item.read / item.latest : null;
  let body = '';
  if (open === item.id) {
    if (item.type === 'movie') {
      body = `<div class="row">${field('Watched on', 'date', 'date', item.date)}${field('Released', 'released', 'number', item.released ?? '')}<button data-a="watch">Mark watched</button><button data-a="unwatch">To watch</button></div>`;
    } else {
      body = `<div class="row">${field('Last ' + (isEpisodeType(item.type) ? 'watched' : 'read'), 'last', 'date', item.last)}${field('Next release', 'next', 'date', item.next)}</div><div class="row"><button data-a="find">${isEpisodeType(item.type) ? 'Get seasons online' : 'Look up online'}</button></div><div id="hits"></div>`;
    }
    if (isEpisodeType(item.type)) {
      body += (item.seasons || []).map((count, index) => {
        const keys = episodeNumbers(item, index);
        const done = keys.filter(key => key in (item.eps || {})).length;
        const next = nextEpisode(item);
        const season = keys[0] ? Number(keys[0].split('x')[0]) : index + 1;
        const kept = keys.some(key => Number(key.split('x')[1]) > count);
        return `<details data-s="${index}" ${(next && next.startsWith(season + 'x')) || item.shown === index ? 'open' : ''}><summary>${esc(seasonLabel(item, index))} (${done}/${keys.length})</summary><div class="row eps">${keys.map(key => {
          const episode = key.split('x')[1];
          const on = key in (item.eps || {});
          return `<button data-a="ep" data-k="${esc(key)}" class="${on ? 'on' : hasAired(item, key) ? '' : 'soon'}" aria-pressed="${on}" title="${on && typeof item.eps[key] === 'string' ? formatDay(item.eps[key]) : ''}">${episode}</button>`;
        }).join('')}</div><div class="row"><button data-a="season">Tick or clear all</button><label>Episodes <input type="number" min="0" data-count="${index}" value="${count}" class="count"></label></div>${kept ? '<small>Watched episodes above this count are kept.</small>' : ''}</details>`;
      }).join('') + '<div class="row"><button data-a="addseason">Add season</button></div>';
    }
    if (item.type === 'manga') {
      body += `<div class="row">${field('Search as', 'alt', 'text', item.alt)}${item.match ? `<small>MangaUpdates: ${esc(item.match)}</small>` : ''}${item.anilistTitle ? `<small>AniList: ${esc(item.anilistTitle)}</small>` : ''}</div>`;
      if (item.pendingMatches?.length) {
        body += '<small>Which MangaUpdates series? This will not change how many chapters you have read.</small>' + item.pendingMatches.map((match, index) => `<div class="row"><button data-a="confirm" data-n="${index}">${esc(match.name)}${match.year ? ' (' + match.year + ')' : ''}</button></div>`).join('');
      }
      body += `<div class="row">${field('Read up to', 'read', 'number', item.read)}<button data-a="plus">+1 chapter</button>${field('Latest chapter', 'latest', 'number', item.latest)}</div><small>A lower number only adjusts the selected date’s year. Other years are kept.</small>`;
      if (item.mid || item.match) body += '<div class="row"><button data-a="clearmatch">Clear MangaUpdates match</button></div>';
    }
    if (isEpisodeType(item.type)) {
      body += `<div class="row">${item.type === 'tv' ? `<button data-a="kr" class="${item.kr ? 'on' : ''}" aria-pressed="${!!item.kr}">Korean</button>` : ''}<button data-a="move">Move to ${item.type === 'tv' ? 'Anime' : 'Shows'}</button></div>`;
    }
    body = `<div class="row">${[1, 2, 3, 4, 5].map(number => `<button data-a="rate" data-n="${number}" class="${number <= item.rating ? 'on' : ''}" aria-label="Rate ${number} out of 5">★</button>`).join('')}<button data-a="pick1" class="${item.pick ? 'on' : ''}" aria-pressed="${!!item.pick}">Stood out</button></div><div class="row">${field('Note', 'note', 'text', item.note)}</div>` + body;
    body += '<div class="row"><button data-a="remove">Remove</button></div>';
  }
  return `<div class="card" data-id="${esc(item.id)}"><div class="head" data-a="open" role="button" tabindex="0" aria-expanded="${open === item.id}">${art}<div class="grow"><b>${esc(item.title)}</b>${item.kr && item.type === 'tv' ? ' <small class="tag">Korean</small>' : ''}<br><small>${item.rating ? stars(item.rating) + ' ' : ''}${item.pick ? '<span class="tag">Stood out</span> ' : ''}${tab === 'picks' ? TABS[item.type] + '<br>' : ''}${status(item)}${item.note ? '<br>Note: ' + esc(item.note) : ''}</small>${pct === null ? '' : `<div class="bar"><i style="width:${Math.min(100, pct * 100)}%"></i></div>`}</div></div>${body}</div>`;
}

function list() {
  if (tab === 'picks') {
    const picks = items.filter(item => (pf === 'pick' ? item.pick : item.pick || item.rating || item.note) && item.title.toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => (!!b.pick - !!a.pick) || ((b.rating || 0) - (a.rating || 0)) || a.title.localeCompare(b.title));
    $('list').innerHTML = picks.map(card).join('') || '<p>No picks yet. Open any title to rate it or mark it “Stood out”.</p>';
    return;
  }
  const shown = items.filter(item => item.type === tab && item.title.toLowerCase().includes(q.toLowerCase()) && (tab !== 'tv' || kf === 'all' || !!item.kr === (kf === 'kr')))
    .sort((a, b) => String(b.last || b.date || '').localeCompare(a.last || a.date || ''));
  $('list').innerHTML = shown.map(card).join('') || '<p>Nothing here yet. Add a title above.</p>';
}

function years() {
  const buckets = yearBuckets(items);
  return Object.keys(buckets).sort((a, b) => b - a).map(year => `<h2>${+year || 'Year unknown'}</h2>` + Object.entries(buckets[year]).map(([type, labels]) => `<div class="card"><details><summary><b>${TABS[type]}: ${labels.length}</b></summary>${labels.map(esc).join('<br>')}</details></div>`).join('')).join('') || '<p>Mark something watched or read and it shows up here.</p>';
}

function backupControls() {
  const preview = pendingRestore ? `<div class="card"><b>Restore preview</b><p>${pendingRestore.preview.add.length} to add, ${pendingRestore.preview.update.length} to update, ${pendingRestore.preview.unchanged.length} unchanged. Replace would remove ${pendingRestore.preview.removeOnReplace.length}.</p>${pendingRestore.preview.titleClashes.length ? `<p>Same title, different id: ${pendingRestore.preview.titleClashes.map(clash => esc(clash.title)).join(', ')}. Merge keeps both.</p>` : ''}<div class="row"><button data-x="merge">Merge</button><button data-x="replace">Replace</button><button data-x="cancel-restore">Cancel</button></div></div>` : '';
  return `${preview}<div class="row"><button id="exp">Download backup</button><label>Restore <input type="file" id="imp" accept=".json,application/json"></label></div>`;
}

function recovery() {
  if (storageMode === 'corrupt') {
    return '<div class="card"><p>Saved data could not be read, so nothing new will be saved. Download the unreadable copy before starting again. Your previous data is still in this browser until you do.</p><div class="row"><button data-x="download-corrupt">Download unreadable data</button><button data-x="start-fresh">Start a new list</button></div></div>';
  }
  if (storageMode === 'unavailable') return '<div class="card"><small>This browser is not storing data. Download a backup before you leave.</small></div>';
  return '';
}

function render() {
  $('tabs').innerHTML = Object.entries(TABS).map(([key, label]) => `<button data-tab="${key}" class="${key === tab ? 'on' : ''}">${label}</button>`).join('');
  const backup = backupControls();
  if (tab === 'picks') {
    $('main').innerHTML = `${recovery()}<div class="row"><button data-p="all" class="${pf === 'all' ? 'on' : ''}">All rated</button><button data-p="pick" class="${pf === 'pick' ? 'on' : ''}">Stood out</button></div><input id="q" type="search" placeholder="Search your picks" value="${esc(q)}"><div id="list"></div>${backup}`;
    return list();
  }
  if (tab === 'sync') {
    const warning = repoFacts?.isPublic ? `<div class="card"><small>${esc(publicRepoWarning())}</small></div>` : '';
    const running = pendingPublic ? `<div class="card"><p>${esc(publicRepoWarning())}</p><div class="row"><button data-x="continue-public">Continue anyway</button><button data-x="cancel-public">Cancel</button></div></div>` : '';
    $('main').innerHTML = `${recovery()}${warning}${running}<div class="card"><div class="row"><input class="grow" id="repo" placeholder="username/repository" value="${esc(ghRepo || '')}"></div><div class="row"><input class="grow" id="tok" type="password" autocomplete="off" spellcheck="false" placeholder="${token ? 'Token entered for this visit' : 'GitHub token'}"></div><div class="row"><button data-x="gh">Use token</button><button data-x="forget">Forget token</button></div><small>The token stays in memory only and is cleared when you leave or refresh this page. It is not put in browser storage or backups. Typing it into a web page still means this page, and any browser extension, can read it while it is open. Use a fine-grained token for this repository only, with Actions set to read and write and Checks set to read-only. Contents access is not required.</small></div><div class="row"><button class="on" data-x="chap">Check new chapters</button></div><small>A title found on AniList is not given a MangaUpdates id until you confirm a match. Check the matched name on each manga after syncing.</small>${backup}`;
    return;
  }
  if (tab === 'years') {
    $('main').innerHTML = `${recovery()}${years()}${backup}`;
    return;
  }
  $('main').innerHTML = `${recovery()}<form id="f" class="row"><input class="grow" id="t" placeholder="Add a title" required><button class="on">Add</button></form>
  <div class="row"><label>Date ${tab === 'manga' ? 'read' : 'watched'} <input type="date" id="when" value="${esc(when)}"></label><small>Clear it if you don’t know.</small></div>
  <input id="q" type="search" placeholder="Search your list" value="${esc(q)}">
  ${isEpisodeType(tab) ? '<div class="row"><button data-x="all">Check all for new episodes</button></div>' : ''}${tab === 'tv' ? `<div class="row">${[['all', 'All'], ['kr', 'Korean'], ['other', 'Other']].map(([key, label]) => `<button data-k2="${key}" class="${kf === key ? 'on' : ''}">${label} (${items.filter(item => item.type === 'tv' && (key === 'all' || !!item.kr === (key === 'kr'))).length})</button>`).join('')}</div>` : ''}<div id="list"></div>
  <details><summary>Paste titles from your notes</summary><textarea id="bulk" placeholder="One title per line${tab === 'tv' ? '. Start Korean shows with a dash.' : ''}"></textarea>${tab === 'movie' ? '<label>Year watched <input id="by" type="number" class="year"></label> ' : ''}<button data-x="bulk">Add all</button></details>${backup}${isEpisodeType(tab) ? '<small>Show data and images: <a href="https://www.tvmaze.com">TVmaze</a> (CC BY-SA)</small>' : ''}`;
  list();
}

async function api(url, options) {
  if (!String(url).startsWith('https://')) throw new Error('Blocked a non-HTTPS request.');
  const response = await fetch(url, options);
  if (!response.ok) throw new Error('Lookup failed');
  return response.json();
}

async function syncShow(item) {
  const show = await api(`https://api.tvmaze.com/shows/${Number(item.tid)}?embed=episodes`);
  const episodes = (show._embedded?.episodes || []).filter(episode => episode.number != null && episode.season != null).map(episode => ({
    season: episode.season,
    number: episode.number,
    airstamp: episode.airstamp,
    airdate: episode.airdate
  }));
  applyShowSync(item, { episodes, language: show.language, image: show.image?.medium || '' });
}

async function find(item) {
  if (isEpisodeType(item.type)) {
    if (item.tid) {
      await syncShow(item);
      return;
    }
    hits = (await api('https://api.tvmaze.com/search/shows?q=' + encodeURIComponent(item.title))).slice(0, 5).map(row => ({
      id: row.show.id,
      name: `${row.show.name} (${(row.show.premiered || '?').slice(0, 4)})`
    }));
  } else {
    const response = await api('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'query($s:String){Page(perPage:5){media(search:$s,type:MANGA){id title{romaji english}chapters coverImage{medium}}}}',
        variables: { s: item.alt || item.title }
      })
    });
    hits = (response.data?.Page?.media || []).map(media => ({
      anilistId: media.id,
      name: (media.title.english || media.title.romaji) + (media.chapters ? `, ${media.chapters} chapters` : ', no chapter total'),
      chapters: media.chapters,
      img: media.coverImage?.medium || ''
    }));
  }
  const box = $('hits');
  if (box) box.innerHTML = hits.length ? '<small>Which one?</small>' + hits.map((hit, index) => `<div class="row"><button data-a="pick" data-n="${index}">${esc(hit.name)}</button></div>`).join('') : '<p>No match found.</p>';
}

async function useToken() {
  const repo = $('repo').value.trim();
  const entered = $('tok').value.trim();
  if (!parseRepo(repo)) return say('Enter it as username/repository.');
  if (!entered) return say('Enter a token. It stays in memory only until you leave this page.');
  token = entered;
  $('tok').value = '';
  try {
    repoFacts = await fetchRepoFacts({ repo, token });
    ghRepo = parseRepo(repo).full;
    saveRepo(backend, ghRepo);
    publicAck = false;
    say(repoFacts.isPublic ? 'Token accepted for this visit. This repository is public.' : 'Token accepted for this visit. It is not saved on this device.');
    render();
  } catch (error) {
    token = '';
    repoFacts = null;
    say(redact(error.message || 'GitHub did not accept that token.', entered));
  }
}

async function checkChapters() {
  if (blocked() || busy) return;
  if (!parseRepo(ghRepo) || !token) return say('Enter your repository and token, then tap Use token.');
  const prepared = prepareChapterDispatch(items);
  if (prepared.tooBig) return say('That is too many titles for one check. Nothing was sent.');
  if (prepared.localFailures.length) {
    const flagged = structuredClone(items);
    markLocalChapterFailures(flagged, prepared.localFailures);
    const saved = store.save(flagged);
    if (!saved.ok) return say(saveMessage(saved));
    items = flagged;
  }
  if (!prepared.payload.length) {
    if (prepared.localFailures.length) {
      render();
      return say('Some MangaUpdates ids are not valid. Nothing else was changed.');
    }
    return say('Add a manga first.');
  }
  if (!repoFacts) {
    try { repoFacts = await fetchRepoFacts({ repo: ghRepo, token }); }
    catch (error) { return say(redact(error.message || 'GitHub did not accept that token.', token)); }
  }
  const run = newRunId();
  if (repoFacts.isPublic && !publicAck) {
    pendingPublic = { payload: prepared.payload, localFailures: prepared.localFailures, run };
    render();
    return;
  }
  await runCheck({ payload: prepared.payload, localFailures: prepared.localFailures, run });
}

async function runCheck(job) {
  busy = true;
  say('Starting the check…');
  try {
    const result = await dispatchChapterCheck({
      repo: ghRepo,
      token,
      payload: job.payload,
      run: job.run,
      ref: repoFacts.defaultBranch || 'main',
      sleep: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
    });
    const next = structuredClone(items);
    const applied = applyChapterRun(next, result, job.run);
    if (!applied.ok) return say('The result could not be read. Your library was not changed.');
    markLocalChapterFailures(next, job.localFailures);
    if (!replaceItems(next)) return;
    render();
    say(`Updated ${applied.updated} manga. Existing reading progress was kept.`);
  } catch (error) {
    say(redact(error.message || 'The chapter check failed. Your library was not changed.', token));
  } finally {
    busy = false;
  }
}

function itemFrom(node) {
  const cardNode = node.closest('[data-id]');
  return cardNode ? items.find(item => item.id === cardNode.dataset.id) : null;
}

document.addEventListener('click', async event => {
  const button = event.target.closest('button,[data-a]');
  if (!button) return;
  if (button.dataset.tab) { tab = button.dataset.tab; open = null; q = ''; return render(); }
  if (button.dataset.p) { pf = button.dataset.p; return render(); }
  if (button.dataset.k2) { kf = button.dataset.k2; return render(); }
  if (button.dataset.x === 'gh') return useToken();
  if (button.dataset.x === 'forget') { token = ''; repoFacts = null; publicAck = false; pendingPublic = null; return render(); }
  if (button.dataset.x === 'chap') { button.disabled = true; try { await checkChapters(); } finally { button.disabled = false; } return; }
  if (button.dataset.x === 'continue-public') {
    const job = pendingPublic;
    pendingPublic = null;
    publicAck = true;
    render();
    if (job) await runCheck(job);
    return;
  }
  if (button.dataset.x === 'cancel-public') { pendingPublic = null; return render(); }
  if (button.dataset.x === 'cancel-restore') { pendingRestore = null; return render(); }
  if (button.dataset.x === 'merge' || button.dataset.x === 'replace') {
    if (!pendingRestore || blocked()) return;
    const next = applyRestore(items, pendingRestore.backup.items, button.dataset.x);
    if (replaceItems(next, button.dataset.x === 'replace' ? 'Library replaced from the backup.' : 'Backup merged. Existing titles were kept.')) {
      pendingRestore = null;
      render();
    }
    return;
  }
  if (button.dataset.x === 'download-corrupt') {
    const raw = store.corruptRaw();
    if (!raw) return say('There is no unreadable copy to download.');
    download('watch-log-unreadable.txt', raw, 'text/plain');
    return;
  }
  if (button.dataset.x === 'start-fresh') {
    if (!button.dataset.sure) { button.dataset.sure = '1'; button.textContent = 'Tap again to start a new list'; return; }
    store.allowOverwrite();
    items = [];
    storageMode = 'ok';
    if (persist('Started a new list. The previous unreadable copy was replaced.')) render();
    return;
  }
  if (button.dataset.x === 'bulk') {
    if (blocked()) return;
    const year = tab === 'movie' ? +$('by').value || 0 : 0;
    let added = 0;
    for (const line of $('bulk').value.split('\n')) {
      const korean = tab === 'tv' && /^\s*[-–—]/.test(line);
      const item = addTitle(items, tab, line.replace(/^\s*(\d+[.)]\s+|[-–—*•]\s*)/, ''));
      if (!item) continue;
      if (korean) item.kr = true;
      if (tab === 'movie') item.year = year;
      added++;
    }
    if (persist(`Added ${added} titles.`)) render();
    return;
  }
  if (button.dataset.x === 'all') {
    if (blocked()) return;
    let failed = 0;
    say('Checking…');
    for (const item of items.filter(entry => entry.type === tab && entry.tid)) {
      try { await syncShow(item); } catch { failed++; }
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    if (persist(failed ? `${failed} titles could not be checked.` : 'Linked titles are up to date.')) render();
    return;
  }
  if (button.id === 'exp') {
    if (storageMode === 'corrupt') return say('Download the unreadable copy above. An empty backup was not created.');
    const exported = exportBackup(items, new Date().toISOString());
    if (!exported.ok) return say('The library could not be exported: ' + exported.error);
    download('watch-log-backup.json', JSON.stringify(exported.backup, null, 2), 'application/json');
    return;
  }
  const action = button.dataset.a;
  if (!action) return;
  const item = itemFrom(button);
  if (!item || blocked()) return;
  const season = button.closest('[data-s]') ? +button.closest('[data-s]').dataset.s : NaN;
  if (!Number.isNaN(season)) item.shown = season;
  if (action === 'open') open = open === item.id ? null : item.id;
  if (action === 'watch') markMovieWatched(item, when);
  if (action === 'unwatch') markMovieUnwatched(item);
  if (action === 'ep') toggleEpisode(item, button.dataset.k, when);
  if (action === 'season') toggleSeason(item, season, when);
  if (action === 'rate') item.rating = item.rating === +button.dataset.n ? 0 : +button.dataset.n;
  if (action === 'pick1') item.pick = !item.pick;
  if (action === 'kr') item.kr = !item.kr;
  if (action === 'move') { item.type = item.type === 'tv' ? 'anime' : 'tv'; open = null; if (persist('Moved.')) render(); return; }
  if (action === 'addseason') addSeason(item);
  if (action === 'plus') setRead(item, (item.read || 0) + 1, when);
  if (action === 'clearmatch') clearMangaMatch(item);
  if (action === 'find') {
    say('Looking up…');
    try { await find(item); }
    catch { say('Lookup failed. Check your connection, or type the details in.'); return; }
    if (isEpisodeType(item.type) && item.tid) {
      if (persist()) { list(); say('Updated.'); }
    }
    return;
  }
  if (action === 'pick') {
    const hit = hits[+button.dataset.n];
    if (!hit) return;
    if (isEpisodeType(item.type)) {
      item.tid = hit.id;
      try { await syncShow(item); } catch { return say('Could not load that show.'); }
    } else applyAnilistPick(item, hit);
  }
  if (action === 'confirm') {
    const match = item.pendingMatches?.[+button.dataset.n];
    if (match) confirmMangaMatch(item, match);
  }
  if (action === 'remove') {
    if (!button.dataset.sure) { button.dataset.sure = '1'; button.textContent = 'Tap again to remove'; return; }
    const previous = items;
    items = removeTitle(items, item.id);
    if (!persist()) { items = previous; return; }
    list();
    return;
  }
  if (persist()) list();
});

document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target.classList.contains('head')) event.target.click();
});
document.addEventListener('submit', event => {
  event.preventDefault();
  if (blocked()) return;
  const item = addTitle(items, tab, $('t').value);
  if (!item) return say('Already in your list.');
  if (tab !== 'movie') open = item.id;
  else markMovieWatched(item, when);
  if (persist('Added ' + item.title)) render();
});
document.addEventListener('input', event => {
  if (event.target.id === 'q') { q = event.target.value; list(); }
  if (event.target.id === 'when') when = event.target.value;
});
document.addEventListener('change', async event => {
  const target = event.target;
  const name = target.dataset.f;
  if (name) {
    const item = itemFrom(target);
    if (!item || blocked()) return;
    const value = target.value;
    if (name === 'read') setRead(item, Math.max(0, +value || 0), when);
    else if (name === 'released') setReleasedYear(item, value);
    else if (name === 'latest') {
      const chapter = value === '' ? null : Number(value);
      if (chapter == null || (Number.isFinite(chapter) && chapter >= 0)) item.latest = chapter == null ? undefined : chapter;
    } else {
      item[name] = value;
      if (name === 'alt') { delete item.mid; delete item.match; delete item.pendingMatches; item.syncStatus = 'unmatched'; }
    }
    if (name === 'date') setMovieWatchedDate(item, value);
    if (name === 'last') delete item.lastWhat;
    if (persist()) list();
    return;
  }
  if (target.dataset.count) {
    const item = itemFrom(target);
    if (!item || blocked()) return;
    setSeasonCount(item, +target.dataset.count, target.value);
    if (persist()) list();
    return;
  }
  if (target.id !== 'imp' || !target.files?.[0]) return;
  const file = target.files[0];
  target.value = '';
  let text;
  try { text = await file.text(); } catch { return say('That file could not be read.'); }
  const parsed = parseBackup(text);
  if (!parsed.ok) return say(parsed.error || 'That file is not a backup from this app.');
  pendingRestore = { backup: parsed.backup, preview: previewRestore(items, parsed.backup.items) };
  render();
  say('Check the preview, then choose merge or replace. Nothing has changed yet.');
});
addEventListener('pagehide', () => {
  token = '';
  const field = $('tok');
  if (field) field.value = '';
});

function download(name, text, type) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

if (storageMode === 'corrupt') say('Saved data could not be read, so nothing will be saved.');
render();
