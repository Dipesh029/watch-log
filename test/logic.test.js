import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  addTitle, applyAnilistPick, applyChapterResult, applyChapterRun, applyRestore,
  applyShowSync, clearMangaMatch, confirmMangaMatch, episodeNumbers, exportBackup,
  markMovieUnwatched, markMovieWatched, parseBackup, prepareChapterDispatch,
  previewRestore, removeTitle, setMovieWatchedDate, setRead, setReleasedYear,
  setSeasonCount, yearBuckets
} from '../src/logic.js';

const v1 = readFileSync(new URL('./fixtures/v1-backup.json', import.meta.url), 'utf8');

test('adds and removes titles without duplicating names', () => {
  const items = [];
  const movie = addTitle(items, 'movie', ' Same Title ');
  const again = addTitle(items, 'movie', 'same title');
  const show = addTitle(items, 'tv', 'Same Title');
  assert.equal(again, null);
  assert.equal(items.length, 2);
  assert.equal(movie.released, null);
  assert.equal(movie.year, null);
  assert.deepEqual(show.eps, {});
  const left = removeTitle(items, movie.id);
  assert.equal(left.length, 1);
  assert.equal(items.length, 2);
});

test('episode history survives a smaller season count', () => {
  const item = { seasons: [10], eps: { '1x8': '2024-02-02', '1x2': '2024-02-01' } };
  setSeasonCount(item, 0, 3);
  assert.equal(item.seasons[0], 3);
  assert.equal(item.eps['1x8'], '2024-02-02');
  assert.ok(episodeNumbers(item, 0).includes('1x8'));
});

test('provider season changes do not delete or renumber watched episodes', () => {
  const legacy = {
    seasons: [10, 8],
    eps: { '1x1': '2023-01-01', '2x4': '2024-06-01' },
    rating: 5,
    note: 'keep'
  };
  applyShowSync(legacy, {
    episodes: [
      { season: 1, number: 6, airstamp: '2020-01-01T00:00:00Z', airdate: '2020-01-01' },
      { season: 0, number: 2, airstamp: '2020-03-01T00:00:00Z', airdate: '2020-03-01' }
    ]
  }, Date.parse('2026-01-01T00:00:00Z'));
  assert.deepEqual(legacy.eps, { '1x1': '2023-01-01', '2x4': '2024-06-01' });
  assert.deepEqual(legacy.seasons, [10, 8]);
  assert.equal(legacy.seasonWarning, 'provider-numbering');
  assert.equal(legacy.seasonNums, undefined);
  assert.equal(legacy.rating, 5);
  assert.equal(legacy.note, 'keep');

  const fresh = { seasons: [], eps: {} };
  applyShowSync(fresh, {
    episodes: [
      { season: 1, number: 4, airstamp: '2020-01-01T00:00:00Z', airdate: '2020-01-01' },
      { season: 0, number: 1, airstamp: '2020-02-01T00:00:00Z', airdate: '2020-02-01' }
    ]
  }, Date.parse('2026-01-01T00:00:00Z'));
  assert.deepEqual(fresh.seasonNums, [1, 0]);
  assert.equal(episodeNumbers(fresh, 1)[0], '0x1');
});

test('a shorter provider season keeps the watched episode', () => {
  const item = { seasons: [12], eps: { '1x12': '2024-01-01' } };
  applyShowSync(item, {
    episodes: [1, 2, 3, 4].map(number => ({ season: 1, number, airstamp: '2020-01-01T00:00:00Z', airdate: '2020-01-01' }))
  });
  assert.equal(item.eps['1x12'], '2024-01-01');
  assert.equal(item.seasons[0], 12);
  assert.deepEqual(item.seasonNums, [1]);
});

test('correcting a chapter count does not rewrite other years', () => {
  const item = { read: 60, log: { 2024: 50, 2025: 10 } };
  setRead(item, 55, '2026-12-26');
  assert.equal(item.read, 55);
  assert.equal(item.log[2024], 50);
  assert.equal(item.log[2025], 10);
  assert.equal(item.log[2026], undefined);

  setRead(item, 58, '2026-12-26');
  assert.equal(item.log[2026], 3);
  assert.equal(item.log[2024], 50);

  setRead(item, 56, '2026-12-26');
  assert.equal(item.log[2026], 1);
  assert.equal(item.log[2024], 50);
  assert.equal(item.log[2025], 10);

  const older = { read: 10, log: { 2024: 10 } };
  setRead(older, 8, '2024-06-01');
  assert.equal(older.log[2024], 8);

  const missing = { read: 5 };
  setRead(missing, 6, '2026-01-02');
  assert.deepEqual(missing.log, { 2026: 1 });
  setRead({ read: 1, log: {} }, 3, '');
  const unknown = { read: 1, log: {} };
  setRead(unknown, 4, '');
  assert.equal(unknown.log[0], 3);
});

test('yearly stats use the reading log and the watched year, not the release year', () => {
  const buckets = yearBuckets([
    { type: 'movie', title: 'Film', year: 2024, released: 1999, date: '2024-03-01' },
    { type: 'manga', title: 'Book', read: 12, log: { 2024: 12, 2023: 0 } },
    { type: 'tv', title: 'Show', seasons: [1], eps: { '1x1': '2024-01-01', '1x2': 0 } }
  ]);
  assert.deepEqual(buckets[2024].movie, ['Film']);
  assert.equal(buckets[1999], undefined);
  assert.equal(buckets[2024].manga[0], 'Book: 12 chapters');
  assert.equal(buckets[2023], undefined);
  assert.equal(buckets[2024].tv[0], 'Show: 1 episodes');
  assert.equal(buckets[0].tv[0], 'Show: 1 episodes');
});

test('watched dates do not overwrite the release year, rating or note', () => {
  const item = { type: 'movie', year: null, date: '', released: 1999, rating: 5, note: 'keep' };
  markMovieWatched(item, '2024-03-01');
  assert.equal(item.year, 2024);
  assert.equal(item.date, '2024-03-01');
  assert.equal(item.released, 1999);
  setMovieWatchedDate(item, '');
  assert.equal(item.year, 2024);
  assert.equal(item.released, 1999);
  setReleasedYear(item, 2001);
  markMovieUnwatched(item);
  assert.equal(item.year, null);
  assert.equal(item.date, '');
  assert.equal(item.released, 2001);
  assert.equal(item.rating, 5);
  assert.equal(item.note, 'keep');
});

test('AniList matches are not stored as MangaUpdates ids', () => {
  const matched = { latest: 20, read: 5, mid: 9, log: { 2024: 5 } };
  applyAnilistPick(matched, { anilistId: 4, name: 'English', chapters: 100, img: 'https://cdn.example/a.jpg' });
  assert.equal(matched.mid, 9);
  assert.equal(matched.latest, 20);
  assert.equal(matched.anilistId, 4);
  assert.equal(matched.img, 'https://cdn.example/a.jpg');
  assert.equal(matched.read, 5);

  const empty = { read: 0, log: {} };
  applyAnilistPick(empty, { anilistId: 8, name: 'Only AniList', chapters: 12, img: 'javascript:alert(1)' });
  assert.equal(empty.mid, undefined);
  assert.equal(empty.match, undefined);
  assert.equal(empty.latest, 12);
  assert.equal(empty.img, undefined);
});

test('provider chapter updates never replace progress with an invalid response', () => {
  const item = { mid: 5, latest: 10, read: 3, log: { 2020: 3 }, rating: 4, note: 'n' };
  applyChapterResult(item, { status: 'ok', mid: 5, name: 'Official', latest: 'soon', syncedAt: '2026-01-01T00:00:00Z' });
  assert.equal(item.latest, 10);
  assert.equal(item.match, 'Official');
  assert.equal(item.read, 3);
  assert.equal(item.note, 'n');
  assert.equal(item.syncStatus, 'ok');

  applyChapterResult(item, { status: 'ok', mid: 6, name: 'Other', latest: 99 });
  assert.equal(item.mid, 5);
  assert.equal(item.latest, 10);
  assert.equal(item.syncError, 'id_mismatch');

  applyChapterResult(item, { status: 'unavailable' });
  assert.equal(item.mid, 5);
  assert.equal(item.read, 3);
  assert.equal(item.syncStatus, 'unavailable');

  const fresh = { read: 4, latest: 8, log: {} };
  applyChapterResult(fresh, { status: 'unmatched', candidates: [{ mid: 3, name: 'Candidate', year: 2019 }] });
  assert.equal(fresh.mid, undefined);
  assert.equal(fresh.latest, 8);
  assert.equal(fresh.pendingMatches[0].name, 'Candidate');
  assert.equal(confirmMangaMatch(fresh, fresh.pendingMatches[0]), true);
  assert.equal(fresh.mid, 3);
  assert.equal(fresh.read, 4);
  assert.equal(fresh.latest, 8);
  clearMangaMatch(fresh);
  assert.equal(fresh.mid, undefined);
  assert.equal(fresh.read, 4);
});

test('a chapter result for a different request is ignored', () => {
  const items = [{ id: 'abc123', type: 'manga', read: 2, latest: 2, log: {} }];
  const rejected = applyChapterRun(items, { schema: 1, run: 'other', items: { abc123: { status: 'ok', mid: 1, latest: 9 } } }, 'run12345');
  assert.equal(rejected.ok, false);
  assert.equal(items[0].latest, 2);
  const accepted = applyChapterRun(items, { schema: 1, run: 'run12345', items: { abc123: { status: 'ok', mid: 1, name: 'Ok', latest: 9 } } }, 'run12345');
  assert.equal(accepted.ok, true);
  assert.equal(items[0].latest, 9);
  assert.equal(items[0].read, 2);
});

test('chapter dispatch payload contains no reading history', () => {
  const prepared = prepareChapterDispatch([
    { id: 'good123', type: 'manga', title: 'Visible', read: 4, note: 'secret note', log: { 2024: 4 } },
    { id: 'bad123', type: 'manga', title: 'Broken', mid: 'nope', read: 2, log: {} },
    { id: 'hasmid1', type: 'manga', title: 'Known', mid: 15, read: 1, log: {} }
  ]);
  assert.deepEqual(prepared.localFailures, ['bad123']);
  assert.deepEqual(prepared.payload, [
    { id: 'good123', t: 'Visible' },
    { id: 'hasmid1', t: 'Known', mid: 15 }
  ]);
  assert.equal(JSON.stringify(prepared.payload).includes('secret note'), false);
});

test('current backups migrate and round-trip notes, ratings and progress', () => {
  const parsed = parseBackup(v1);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.backup.schemaVersion, 2);
  const manga = parsed.backup.items.find(item => item.id === 'g1manga');
  const movie = parsed.backup.items.find(item => item.id === 'm1movie');
  assert.equal(manga.read, 10);
  assert.equal(manga.log[2024], 10);
  assert.equal(movie.note, 'liked it');
  assert.equal(movie.rating, 4);
  const exported = exportBackup(parsed.backup.items, '2026-12-26T12:00:00.000Z');
  assert.equal(exported.backup.schemaVersion, 2);
  assert.equal(exported.backup.exportedAt, '2026-12-26T12:00:00.000Z');
  const again = parseBackup(JSON.stringify(exported.backup));
  assert.equal(again.ok, true);
  assert.equal(again.backup.items.length, 4);
});

test('invalid backups are rejected and do not describe a partial library', () => {
  assert.equal(parseBackup('{').ok, false);
  assert.equal(parseBackup('{"schemaVersion":2,"items":[{"id":"bad id","type":"movie","title":"X"}]}').ok, false);
  assert.equal(parseBackup('{"schemaVersion":9,"items":[]}').ok, false);
  const duplicate = parseBackup(JSON.stringify([
    { id: 'dup1', type: 'movie', title: 'One', year: null },
    { id: 'dup1', type: 'movie', title: 'Two', year: null }
  ]));
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /Duplicate/);
  const current = [{ id: 'keep1', type: 'movie', title: 'Stay', year: 2022, note: 'safe' }];
  const snapshot = JSON.stringify(current);
  assert.equal(parseBackup('nope').ok, false);
  assert.equal(JSON.stringify(current), snapshot);
});

test('merge keeps unrelated titles and replace does not mutate the current list', () => {
  const current = [
    { id: 'stay1', type: 'movie', title: 'Stay', year: 2021, note: 'old' },
    { id: 'edit1', type: 'manga', title: 'Edit', read: 1, log: { 2024: 1 } }
  ];
  const incoming = [
    { id: 'edit1', type: 'manga', title: 'Edit', read: 2, log: { 2024: 2 }, note: 'new' },
    { id: 'new123', type: 'movie', title: 'Stay', year: 2024 }
  ];
  const preview = previewRestore(current, incoming);
  assert.equal(preview.add.length, 1);
  assert.equal(preview.update.length, 1);
  assert.equal(preview.titleClashes.length, 1);
  const merged = applyRestore(current, incoming, 'merge');
  assert.equal(current[0].note, 'old');
  assert.equal(merged.length, 3);
  assert.equal(merged.find(item => item.id === 'edit1').read, 2);
  const replaced = applyRestore(current, incoming, 'replace');
  assert.equal(replaced.length, 2);
  assert.equal(current.length, 2);
  assert.equal(current.find(item => item.id === 'stay1').note, 'old');
});

test('exports strip token fields and never include a separate token store', () => {
  const exported = exportBackup([
    { id: 'm1', type: 'movie', title: 'Film', year: 2020, token: 'secret-token-value', note: 'keep' }
  ], '2026-12-26T00:00:00.000Z');
  const text = JSON.stringify(exported.backup);
  assert.equal(text.includes('secret-token-value'), false);
  assert.equal(text.includes('keep'), true);
  assert.equal(exported.backup.items[0].token, undefined);
});
