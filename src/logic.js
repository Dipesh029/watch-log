import limits from './limits.json' with { type: 'json' };

export const SCHEMA_VERSION = 2;
export const TYPES = ['movie', 'tv', 'anime', 'manga'];
export { limits };

const SECRET_KEY = /^(token|password|secret|authorization|pat|accessToken|access_token|githubToken)$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^[a-z0-9]+$/;
const RUN_RE = /^[a-z0-9]{8,64}$/;

export function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function isDate(value) {
  return typeof value === 'string' && DATE_RE.test(value);
}

export function yearOf(value) {
  if (typeof value === 'string' && value) {
    const year = Number(value.slice(0, 4));
    return Number.isInteger(year) ? year : 0;
  }
  const year = Number(value);
  return Number.isInteger(year) ? year : 0;
}

export function isEpisodeType(type) {
  return type === 'tv' || type === 'anime';
}

function count(value, max = 100000) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(max, Math.floor(number));
}

export function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) continue;
    out[key] = stripSecrets(item);
  }
  return out;
}

export function safeImage(value) {
  return typeof value === 'string' && /^https:\/\//.test(value) ? value : '';
}

export function addTitle(items, type, title) {
  const name = String(title || '').trim();
  if (!TYPES.includes(type) || !name) return null;
  if (items.some(item => item.type === type && item.title.toLowerCase() === name.toLowerCase())) return null;
  const item = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    type,
    title: name
  };
  if (type === 'movie') {
    item.year = null;
    item.date = '';
    item.released = null;
  }
  if (isEpisodeType(type)) {
    item.seasons = [];
    item.eps = {};
  }
  if (type === 'manga') {
    item.read = 0;
    item.log = {};
  }
  items.push(item);
  return item;
}

export function removeTitle(items, id) {
  return items.filter(item => item.id !== id);
}

export function setRead(item, nextRead, when) {
  if (!item.log || typeof item.log !== 'object' || Array.isArray(item.log)) item.log = {};
  const target = count(nextRead, 9999);
  const current = count(item.read, 9999);
  const year = isDate(when) ? yearOf(when) : 0;
  const delta = target - current;
  if (delta > 0) {
    item.log[year] = count(item.log[year], 100000) + delta;
    if (isDate(when)) {
      item.last = when;
      item.lastWhat = 'chapter ' + target;
    }
  } else if (delta < 0) {
    const prev = count(item.log[year], 100000);
    const left = prev - Math.min(prev, -delta);
    if (left > 0) item.log[year] = left;
    else delete item.log[year];
  }
  item.read = target;
  return item;
}

export function parseEpisodeKey(key) {
  const match = /^(\d+)x(\d+)$/.exec(String(key));
  if (!match) return null;
  return { season: Number(match[1]), episode: Number(match[2]) };
}

export function seasonNumberAt(item, index) {
  if (Array.isArray(item.seasonNums) && item.seasonNums.length === (item.seasons || []).length) {
    const number = Number(item.seasonNums[index]);
    if (Number.isInteger(number) && number >= 0) return number;
  }
  return index + 1;
}

export function seasonLabel(item, index) {
  const number = seasonNumberAt(item, index);
  return number === 0 ? 'Specials' : 'Season ' + number;
}

export function episodeLabel(key) {
  const parsed = parseEpisodeKey(key);
  if (!parsed) return String(key);
  if (parsed.season === 0) return 'Specials E' + parsed.episode;
  return 'S' + parsed.season + ' E' + parsed.episode;
}

export function episodeNumbers(item, index) {
  const declared = Math.min(2000, count(item.seasons?.[index] ?? 0, 2000));
  const season = seasonNumberAt(item, index);
  let maxKept = declared;
  for (const key of Object.keys(item.eps || {})) {
    const parsed = parseEpisodeKey(key);
    if (parsed && parsed.season === season) maxKept = Math.max(maxKept, parsed.episode);
  }
  return Array.from({ length: Math.min(2000, maxKept) }, (_, i) => season + 'x' + (i + 1));
}

export function setSeasonCount(item, index, value) {
  if (!Array.isArray(item.seasons)) item.seasons = [];
  item.seasons[index] = Math.min(2000, Math.max(0, parseInt(value, 10) || 0));
  item.shown = index;
  delete item.air;
  return item;
}

export function addSeason(item) {
  if (!Array.isArray(item.seasons)) item.seasons = [];
  if (Array.isArray(item.seasonNums) && item.seasonNums.length === item.seasons.length) {
    const next = item.seasonNums.reduce((max, number) => Math.max(max, Number(number) || 0), 0) + 1;
    item.seasonNums.push(next);
  }
  item.shown = item.seasons.length;
  item.seasons.push(10);
  return item;
}

export function markEpisode(item, key, when) {
  if (!item.eps || typeof item.eps !== 'object' || Array.isArray(item.eps)) item.eps = {};
  item.eps[key] = isDate(when) ? when : 0;
  if (isDate(when)) {
    item.last = when;
    item.lastWhat = episodeLabel(key);
  }
  return item;
}

export function toggleEpisode(item, key, when) {
  if (!item.eps || typeof item.eps !== 'object' || Array.isArray(item.eps)) item.eps = {};
  if (Object.prototype.hasOwnProperty.call(item.eps, key)) delete item.eps[key];
  else markEpisode(item, key, when);
  return item;
}

export function toggleSeason(item, index, when) {
  const keys = episodeNumbers(item, index).filter(key => hasAired(item, key));
  const allOn = keys.length > 0 && keys.every(key => key in (item.eps || {}));
  if (allOn) episodeNumbers(item, index).forEach(key => delete item.eps[key]);
  else keys.forEach(key => { if (!(key in item.eps)) markEpisode(item, key, when); });
  return item;
}

function seasonIndexOf(item, season) {
  if (Array.isArray(item.seasonNums) && item.seasonNums.length === (item.seasons || []).length) {
    return item.seasonNums.indexOf(season);
  }
  return season - 1;
}

export function hasAired(item, key) {
  if (!Array.isArray(item.air)) return true;
  const parsed = parseEpisodeKey(key);
  if (!parsed) return true;
  const index = seasonIndexOf(item, parsed.season);
  if (index < 0 || item.air[index] === undefined) return true;
  return parsed.episode <= item.air[index];
}

export function seenCount(item) {
  return Object.keys(item.eps || {}).length;
}

export function visibleTotal(item) {
  return (item.seasons || []).reduce((sum, _, index) => sum + episodeNumbers(item, index).length, 0);
}

export function nextEpisode(item) {
  const flat = (item.seasons || []).flatMap((_, index) => episodeNumbers(item, index));
  let last = -1;
  flat.forEach((key, index) => { if (item.eps && key in item.eps) last = index; });
  return flat[last + 1] || null;
}

function watchedSeasons(item) {
  const seasons = new Set();
  for (const key of Object.keys(item.eps || {})) {
    const parsed = parseEpisodeKey(key);
    if (parsed) seasons.add(parsed.season);
  }
  return seasons;
}

function sortSeasonNumbers(numbers) {
  return [...numbers].sort((a, b) => {
    if (a === 0) return 1;
    if (b === 0) return -1;
    return a - b;
  });
}

function canAdoptSeasonNumbers(item, apiSeasons) {
  if (!watchedSeasons(item).size) return true;
  if (Array.isArray(item.seasonNums) && item.seasonNums.length === (item.seasons || []).length) return true;
  const positive = apiSeasons.filter(number => number > 0);
  const legacyCount = (item.seasons || []).length;
  if (apiSeasons.includes(0) || positive.length !== legacyCount) return false;
  if (!positive.every((number, index) => number === index + 1)) return false;
  for (const season of watchedSeasons(item)) {
    if (season < 1 || season > legacyCount) return false;
  }
  return true;
}

function formatLatest(episode) {
  const label = episode.season === 0 ? 'Specials' : 'S' + episode.season;
  const date = episode.airdate ? ', ' + formatDay(episode.airdate) : '';
  return `${label} E${episode.number}${date}`;
}

export function formatDay(iso) {
  if (!iso) return 'date unknown';
  const date = new Date(iso + 'T00:00');
  if (Number.isNaN(date.getTime())) return 'date unknown';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function applyShowSync(item, show, now = Date.now()) {
  const episodes = (show?.episodes || []).filter(episode =>
    Number.isInteger(episode.season) && Number.isInteger(episode.number) &&
    episode.season >= 0 && episode.season < 2000 && episode.number > 0 && episode.number < 2000
  );
  const before = clone(item.eps || {});
  const apiSeasons = [...new Set(episodes.map(episode => episode.season))];
  const aired = episodes.filter(episode => episode.airstamp && Date.parse(episode.airstamp) <= now)
    .sort((a, b) => Date.parse(a.airstamp) - Date.parse(b.airstamp));
  const upcoming = episodes.filter(episode => episode.airstamp && Date.parse(episode.airstamp) > now && episode.airdate)
    .sort((a, b) => Date.parse(a.airstamp) - Date.parse(b.airstamp));
  const last = aired[aired.length - 1];
  item.latestEp = last ? formatLatest(last) : '';
  item.next = upcoming[0]?.airdate || '';
  const image = safeImage(show?.image);
  if (image) item.img = image;
  if (show?.language === 'Korean') item.kr = true;

  if (!canAdoptSeasonNumbers(item, apiSeasons)) {
    item.seasonWarning = 'provider-numbering';
    item.eps = before;
    return item;
  }

  const numbers = sortSeasonNumbers(new Set([
    ...apiSeasons,
    ...watchedSeasons(item),
    ...(Array.isArray(item.seasonNums) ? item.seasonNums.map(Number) : [])
  ]));
  item.seasonNums = numbers;
  item.seasons = numbers.map(season => {
    const apiMax = episodes.filter(episode => episode.season === season).reduce((max, episode) => Math.max(max, episode.number), 0);
    let localMax = 0;
    for (const key of Object.keys(before)) {
      const parsed = parseEpisodeKey(key);
      if (parsed && parsed.season === season) localMax = Math.max(localMax, parsed.episode);
    }
    return Math.max(apiMax, localMax);
  });
  item.air = numbers.map(season => episodes
    .filter(episode => episode.season === season && episode.airstamp && Date.parse(episode.airstamp) <= now)
    .reduce((max, episode) => Math.max(max, episode.number), 0));
  delete item.seasonWarning;
  item.eps = before;
  return item;
}

export function markMovieWatched(item, when) {
  if (isDate(when)) {
    item.date = when;
    item.year = yearOf(when);
  } else {
    item.date = '';
    item.year = 0;
  }
  return item;
}

export function markMovieUnwatched(item) {
  item.date = '';
  item.year = null;
  return item;
}

export function setMovieWatchedDate(item, value) {
  if (isDate(value)) {
    item.date = value;
    item.year = yearOf(value);
  } else if (!value) item.date = '';
  return item;
}

export function setReleasedYear(item, value) {
  if (value === '' || value == null) {
    item.released = null;
    return item;
  }
  const year = Number(value);
  if (Number.isInteger(year) && year >= 0 && year <= 9999) item.released = year;
  return item;
}

export function validChapter(value) {
  if (typeof value === 'boolean' || value == null || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 100000) return null;
  return Math.round(number * 10) / 10;
}

function validCandidate(value) {
  return !!value && Number.isInteger(value.mid) && value.mid > 0 && typeof value.name === 'string' && value.name.trim();
}

export function applyAnilistPick(item, hit) {
  if (!hit || typeof hit !== 'object') return item;
  if (Number.isInteger(hit.anilistId) && hit.anilistId > 0) item.anilistId = hit.anilistId;
  if (typeof hit.name === 'string' && hit.name.trim()) item.anilistTitle = hit.name.trim().slice(0, limits.maxTitleLength);
  const chapters = validChapter(hit.chapters);
  if (chapters != null && (item.latest == null || item.latest === '')) item.latest = chapters;
  const image = safeImage(hit.img);
  if (image) item.img = image;
  return item;
}

export function confirmMangaMatch(item, candidate) {
  if (!validCandidate(candidate)) return false;
  item.mid = candidate.mid;
  item.match = candidate.name.trim().slice(0, limits.maxTitleLength);
  delete item.pendingMatches;
  item.syncStatus = 'matched';
  delete item.syncError;
  return true;
}

export function clearMangaMatch(item) {
  delete item.mid;
  delete item.match;
  delete item.pendingMatches;
  item.syncStatus = 'unmatched';
  delete item.syncError;
  return item;
}

export function applyChapterResult(item, result) {
  if (!result || typeof result !== 'object') return false;
  if (result.status === 'ok') {
    if (!Number.isInteger(result.mid) || result.mid <= 0) {
      item.syncStatus = 'failed';
      item.syncError = 'invalid_id';
      return true;
    }
    if (item.mid != null && Number(item.mid) !== result.mid) {
      item.syncStatus = 'failed';
      item.syncError = 'id_mismatch';
      return true;
    }
    item.mid = result.mid;
    if (typeof result.name === 'string' && result.name.trim()) item.match = result.name.trim().slice(0, limits.maxTitleLength);
    const latest = validChapter(result.latest);
    if (latest != null) item.latest = latest;
    if (typeof result.syncedAt === 'string' && result.syncedAt) item.syncedAt = result.syncedAt;
    item.syncStatus = 'ok';
    delete item.syncError;
    delete item.pendingMatches;
    return true;
  }
  if (result.status === 'unmatched') {
    item.syncStatus = 'unmatched';
    delete item.syncError;
    item.pendingMatches = (Array.isArray(result.candidates) ? result.candidates : []).filter(validCandidate).slice(0, 5)
      .map(candidate => ({ mid: candidate.mid, name: candidate.name.trim().slice(0, limits.maxTitleLength), ...(Number.isInteger(candidate.year) ? { year: candidate.year } : {}) }));
    return true;
  }
  if (result.status === 'unavailable') {
    item.syncStatus = 'unavailable';
    item.syncError = 'not_found';
    return true;
  }
  if (result.status === 'failed') {
    item.syncStatus = 'failed';
    item.syncError = typeof result.error === 'string' && /^[a-z0-9_-]{1,40}$/.test(result.error) ? result.error : 'provider_error';
    return true;
  }
  return false;
}

export function newRunId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function prepareChapterDispatch(items) {
  const payload = [];
  const localFailures = [];
  for (const item of items) {
    if (item.type !== 'manga') continue;
    const title = String(item.alt || item.title || '').trim();
    if (!ID_RE.test(item.id || '') || item.id.length > limits.maxIdLength || !title) continue;
    if (item.mid != null && item.mid !== '') {
      const mid = typeof item.mid === 'number' ? item.mid : Number(item.mid);
      if (!Number.isInteger(mid) || mid <= 0) {
        localFailures.push(item.id);
        continue;
      }
      payload.push({ id: item.id, t: title.slice(0, limits.maxTitleLength), mid });
    } else payload.push({ id: item.id, t: title.slice(0, limits.maxTitleLength) });
  }
  const encoded = JSON.stringify(payload);
  return {
    payload,
    localFailures,
    tooBig: payload.length > limits.maxItems || encoded.length > limits.maxPayloadChars
  };
}

export function applyChapterRun(items, body, expectedRun) {
  if (!body || body.schema !== 1 || body.run !== expectedRun || !body.items || typeof body.items !== 'object' || Array.isArray(body.items)) {
    return { ok: false, error: 'invalid_result' };
  }
  let updated = 0;
  for (const item of items) {
    if (!Object.prototype.hasOwnProperty.call(body.items, item.id)) continue;
    if (applyChapterResult(item, body.items[item.id])) updated++;
  }
  return { ok: true, updated };
}

export function markLocalChapterFailures(items, ids) {
  const failed = new Set(ids);
  for (const item of items) {
    if (!failed.has(item.id)) continue;
    item.syncStatus = 'failed';
    item.syncError = 'invalid_id';
  }
}

export function yearBuckets(items) {
  const buckets = {};
  const put = (year, type, label) => {
    const key = String(year);
    (buckets[key] ??= {});
    (buckets[key][type] ??= []).push(label);
  };
  for (const item of items) {
    if (item.type === 'movie' && item.year !== null && item.year !== undefined) put(item.year, 'movie', item.title);
    if (isEpisodeType(item.type)) {
      const counts = {};
      for (const value of Object.values(item.eps || {})) counts[yearOf(value)] = (counts[yearOf(value)] || 0) + 1;
      for (const year of Object.keys(counts)) put(year, item.type, `${item.title}: ${counts[year]} episodes`);
    }
    if (item.type === 'manga') {
      for (const year of Object.keys(item.log || {})) {
        const read = Number(item.log[year]);
        if (read > 0) put(year, 'manga', `${item.title}: ${read} chapters`);
      }
    }
  }
  return buckets;
}

function integerIn(value, max) {
  return Number.isInteger(value) && value >= 0 && value <= max;
}

function checkItem(item, errors, index) {
  const where = `Item ${index + 1}`;
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    errors.push(`${where} is not a record.`);
    return;
  }
  if (typeof item.id !== 'string' || !ID_RE.test(item.id) || item.id.length > limits.maxIdLength) errors.push(`${where} has an invalid id.`);
  if (!TYPES.includes(item.type)) errors.push(`${where} has an invalid type.`);
  if (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 500) errors.push(`${where} has an invalid title.`);
  if (item.year !== undefined && item.year !== null && !integerIn(item.year, 9999)) errors.push(`${where} has an invalid watched year.`);
  if (item.released !== undefined && item.released !== null && !integerIn(item.released, 9999)) errors.push(`${where} has an invalid release year.`);
  if (item.date !== undefined && item.date !== '' && !isDate(item.date)) errors.push(`${where} has an invalid watched date.`);
  if (item.last !== undefined && item.last !== '' && !isDate(item.last)) errors.push(`${where} has an invalid last date.`);
  if (item.next !== undefined && item.next !== '' && !isDate(item.next)) errors.push(`${where} has an invalid next date.`);
  if (item.rating !== undefined && !integerIn(item.rating, 5)) errors.push(`${where} has an invalid rating.`);
  if (item.note !== undefined && typeof item.note !== 'string') errors.push(`${where} has an invalid note.`);
  if (item.seasons !== undefined) {
    if (!Array.isArray(item.seasons) || item.seasons.length >= 200 || item.seasons.some(season => !integerIn(season, 9999))) {
      errors.push(`${where} has invalid seasons.`);
    }
  }
  if (item.seasonNums !== undefined) {
    if (!Array.isArray(item.seasonNums) || item.seasonNums.some(season => !integerIn(season, 9999))) errors.push(`${where} has invalid season numbers.`);
  }
  if (item.air !== undefined && (!Array.isArray(item.air) || item.air.some(value => !integerIn(value, 9999)))) errors.push(`${where} has invalid air data.`);
  if (item.eps !== undefined) {
    if (!item.eps || typeof item.eps !== 'object' || Array.isArray(item.eps)) errors.push(`${where} has invalid episodes.`);
    else {
      for (const [key, value] of Object.entries(item.eps)) {
        if (!parseEpisodeKey(key)) errors.push(`${where} has an invalid episode key.`);
        if (typeof value !== 'string' && typeof value !== 'number' && value !== null) errors.push(`${where} has an invalid episode value.`);
      }
    }
  }
  if (item.log !== undefined) {
    if (!item.log || typeof item.log !== 'object' || Array.isArray(item.log)) errors.push(`${where} has an invalid reading log.`);
    else {
      for (const [key, value] of Object.entries(item.log)) {
        if (!/^\d{1,4}$/.test(key) || typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100000) {
          errors.push(`${where} has an invalid reading log entry.`);
        }
      }
    }
  }
  if (item.read !== undefined && !integerIn(item.read, 100000)) errors.push(`${where} has an invalid chapter count.`);
  if (item.latest !== undefined && item.latest !== null && !Number.isFinite(Number(item.latest))) errors.push(`${where} has an invalid latest chapter.`);
  for (const field of ['mid', 'tid', 'anilistId']) {
    if (item[field] !== undefined && item[field] !== null && !(Number.isInteger(item[field]) && item[field] > 0)) errors.push(`${where} has an invalid ${field}.`);
  }
  if (isEpisodeType(item.type) && (!item.eps || typeof item.eps !== 'object' || Array.isArray(item.eps) || !Array.isArray(item.seasons))) {
    errors.push(`${where} is missing episode data.`);
  }
  if (item.type === 'manga' && (!item.log || typeof item.log !== 'object' || Array.isArray(item.log) || !Number.isFinite(Number(item.read)))) {
    errors.push(`${where} is missing chapter data.`);
  }
}

export function validateLibrary(items) {
  if (!Array.isArray(items)) return { ok: false, error: 'The backup does not contain a list of titles.' };
  const errors = [];
  const ids = new Set();
  items.forEach((item, index) => {
    checkItem(item, errors, index);
    if (item && typeof item.id === 'string') {
      if (ids.has(item.id)) errors.push(`Duplicate id ${item.id}.`);
      ids.add(item.id);
    }
  });
  if (errors.length) return { ok: false, error: errors[0], errors };
  return { ok: true, items: items.map(item => sanitizeItem(item)) };
}

function sanitizeItem(item) {
  const copy = stripSecrets(clone(item));
  if (copy.img !== undefined) copy.img = safeImage(copy.img);
  return copy;
}

export function migrateBackup(data) {
  if (Array.isArray(data)) return { ok: true, backup: { schemaVersion: 1, exportedAt: null, items: data } };
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: 'That file is not a backup from this app.' };
  if (!Array.isArray(data.items)) return { ok: false, error: 'That file is not a backup from this app.' };
  const version = data.schemaVersion;
  if (version !== 1 && version !== 2) return { ok: false, error: 'This backup is from a newer version of the app and was not imported.' };
  const exportedAt = typeof data.exportedAt === 'string' ? data.exportedAt : null;
  return { ok: true, backup: { schemaVersion: version, exportedAt, items: data.items } };
}

export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'That file is not valid JSON.' };
  }
  const migrated = migrateBackup(data);
  if (!migrated.ok) return migrated;
  const validated = validateLibrary(migrated.backup.items);
  if (!validated.ok) return validated;
  return {
    ok: true,
    backup: { schemaVersion: SCHEMA_VERSION, exportedAt: migrated.backup.exportedAt, items: validated.items }
  };
}

export function exportBackup(items, exportedAt) {
  const validated = validateLibrary(items);
  if (!validated.ok) return { ok: false, error: validated.error };
  return { ok: true, backup: { schemaVersion: SCHEMA_VERSION, exportedAt, items: validated.items } };
}

function sameRecord(left, right) {
  return JSON.stringify(stripSecrets(left)) === JSON.stringify(stripSecrets(right));
}

export function previewRestore(current, incoming) {
  const byId = new Map(current.map(item => [item.id, item]));
  const titles = new Map();
  for (const item of current) titles.set(item.type + '\n' + item.title.trim().toLowerCase(), item.id);
  const add = [];
  const update = [];
  const unchanged = [];
  const titleClashes = [];
  for (const item of incoming) {
    const existing = byId.get(item.id);
    if (!existing) {
      add.push(item);
      const owner = titles.get(item.type + '\n' + item.title.trim().toLowerCase());
      if (owner && owner !== item.id) titleClashes.push({ title: item.title, type: item.type, existingId: owner, incomingId: item.id });
    } else if (sameRecord(existing, item)) unchanged.push(item);
    else update.push(item);
  }
  const incomingIds = new Set(incoming.map(item => item.id));
  return { add, update, unchanged, titleClashes, removeOnReplace: current.filter(item => !incomingIds.has(item.id)) };
}

export function applyRestore(current, incoming, mode) {
  const items = incoming.map(item => clone(item));
  if (mode === 'replace') return items;
  if (mode !== 'merge') throw new Error('Choose merge or replace.');
  const incomingIds = new Set(items.map(item => item.id));
  return current.filter(item => !incomingIds.has(item.id)).map(item => clone(item)).concat(items);
}

export function isRunId(value) {
  return typeof value === 'string' && RUN_RE.test(value);
}
