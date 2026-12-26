import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryStorage, createStore, loadRepo } from '../src/storage.js';

const movie = { id: 'm1', type: 'movie', title: 'Film', year: 2020 };

test('corrupt storage is not overwritten', () => {
  const memory = createMemoryStorage({ 'watchlog.v1': '{not json' });
  const store = createStore(memory);
  const loaded = store.load();
  assert.equal(loaded.ok, false);
  assert.equal(loaded.reason, 'corrupt');
  const saved = store.save([movie]);
  assert.equal(saved.ok, false);
  assert.equal(saved.error, 'corrupt');
  assert.equal(memory.getItem('watchlog.v1'), '{not json');
  store.allowOverwrite();
  assert.equal(store.save([movie]).ok, true);
  assert.equal(JSON.parse(memory.getItem('watchlog.v1'))[0].title, 'Film');
});

test('a quota error is reported and the previous value remains', () => {
  const memory = createMemoryStorage({ 'watchlog.v1': JSON.stringify([movie]) });
  const original = memory.setItem;
  memory.setItem = () => {
    const error = new Error('full');
    error.name = 'QuotaExceededError';
    throw error;
  };
  const store = createStore(memory);
  assert.equal(store.load().ok, true);
  const saved = store.save([{ ...movie, note: 'changed' }]);
  assert.equal(saved.ok, false);
  assert.equal(saved.error, 'quota');
  memory.setItem = original;
  assert.equal(JSON.parse(memory.getItem('watchlog.v1'))[0].note, undefined);
});

test('storage that throws on read is unavailable and does not pretend to save', () => {
  const store = createStore({
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); }
  });
  assert.equal(store.load().reason, 'unavailable');
  assert.equal(store.save([movie]).error, 'unavailable');
});

test('identical data is not written twice and a versioned envelope can be read', () => {
  let writes = 0;
  const memory = createMemoryStorage();
  const wrapped = memory.setItem.bind(memory);
  memory.setItem = (key, value) => { writes++; wrapped(key, value); };
  const store = createStore(memory);
  store.load();
  assert.equal(store.save([movie]).ok, true);
  assert.equal(store.save([movie]).skipped, true);
  assert.equal(writes, 1);

  const envelope = createMemoryStorage({
    'watchlog.v1': JSON.stringify({ schemaVersion: 2, items: [movie] })
  });
  const loaded = createStore(envelope).load();
  assert.equal(loaded.ok, true);
  assert.equal(loaded.items[0].id, 'm1');
});

test('a token stored beside the repository name is removed', () => {
  const memory = createMemoryStorage({
    'watchlog.gh': JSON.stringify({ repo: 'someone/watch-log', token: 'secret-token-value' })
  });
  assert.equal(loadRepo(memory), 'someone/watch-log');
  assert.equal(JSON.parse(memory.getItem('watchlog.gh')).token, undefined);
});

test('an invalid library is refused instead of being stored', () => {
  const memory = createMemoryStorage();
  const store = createStore(memory);
  store.load();
  assert.equal(store.save({ items: [] }).ok, false);
  assert.equal(memory.getItem('watchlog.v1'), null);
});
