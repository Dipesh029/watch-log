import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchChapterCheck, fetchRepoFacts, githubRequest, joinCheckText, parseRepo, redact } from '../src/github.js';

test('repository names are constrained before any request', () => {
  assert.equal(parseRepo('Dipesh029/watch-log')?.full, 'Dipesh029/watch-log');
  for (const bad of ['../watch-log', 'owner/../secret', 'owner/..', 'http://evil/repo', 'a/b/c', '-owner/repo', 'owner/.hidden', 'owner/name..git', '']) {
    assert.equal(parseRepo(bad), null);
  }
});

function response(status, body, headers = {}) {
  const text = body == null ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => headers[name.toLowerCase()] || null },
    json: async () => body,
    text: async () => text
  };
}

test('GitHub requests stay on HTTPS and do not put the token in the URL or the error', async () => {
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return response(401, { message: 'bad' });
  };
  await assert.rejects(
    () => githubRequest({ repo: 'Dipesh029/watch-log', token: 'secret-token-value', path: '', fetchImpl }),
    error => {
      assert.equal(error.message.includes('secret-token-value'), false);
      assert.equal(redact(error.message, 'secret-token-value').includes('secret-token-value'), false);
      return true;
    }
  );
  assert.equal(seen.url, 'https://api.github.com/repos/Dipesh029/watch-log');
  assert.equal(seen.url.includes('secret-token-value'), false);
  assert.equal(seen.init.headers.Authorization, 'Bearer secret-token-value');
  assert.equal(seen.init.headers.Accept, 'application/vnd.github+json');
});

test('authentication and permission failures are specific', async () => {
  const forbidden = await githubRequest({
    repo: 'Dipesh029/watch-log',
    token: 'token',
    fetchImpl: async () => response(403, {}, { 'x-ratelimit-remaining': '0' })
  }).catch(error => error);
  assert.equal(forbidden.code, 'rate_limited');
  const missing = await githubRequest({
    repo: 'Dipesh029/watch-log',
    token: 'token',
    fetchImpl: async () => response(404, {})
  }).catch(error => error);
  assert.equal(missing.code, 'not_found');
});

test('a public repository is reported before a chapter check', async () => {
  const facts = await fetchRepoFacts({
    repo: 'Dipesh029/watch-log',
    token: 'token',
    fetchImpl: async () => response(200, { private: false, default_branch: 'main' }, { 'content-type': 'application/json' })
  });
  assert.equal(facts.isPublic, true);
  assert.equal(facts.defaultBranch, 'main');
});

test('chapter results are read from the matching check run and ignored when the workflow fails', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/dispatches')) return response(204, null);
    if (url.includes('/runs?')) {
      return response(200, {
        workflow_runs: [{ id: 7, name: 'watchlog chapters run12345', status: 'completed', conclusion: 'success', head_sha: 'abc' }]
      }, { 'content-type': 'application/json' });
    }
    if (url.includes('/commits/')) {
      return response(200, { check_runs: [{ id: 9, name: 'watchlog-run12345', output: {} }] }, { 'content-type': 'application/json' });
    }
    if (url.endsWith('/check-runs/9')) {
      return response(200, {
        id: 9,
        name: 'watchlog-run12345',
        output: { text: '{"schema":1,"run":"run12345","items":{}}' }
      }, { 'content-type': 'application/json' });
    }
    throw new Error('unexpected ' + url);
  };
  const result = await dispatchChapterCheck({
    repo: 'Dipesh029/watch-log',
    token: 'token',
    payload: [{ id: 'abc123', t: 'Title' }],
    run: 'run12345',
    ref: 'main',
    fetchImpl,
    sleep: async () => {}
  });
  assert.equal(result.run, 'run12345');
  assert.equal(calls[0].body.ref, 'main');
  assert.equal(calls[0].body.inputs.run, 'run12345');
  assert.equal(calls[0].body.inputs.data.includes('read'), false);
  const failed = await dispatchChapterCheck({
    repo: 'Dipesh029/watch-log',
    token: 'token',
    payload: [],
    run: 'run12345',
    ref: 'main',
    fetchImpl: async url => {
      if (url.endsWith('/dispatches')) return response(204, null);
      return response(200, { workflow_runs: [{ name: 'watchlog chapters run12345', status: 'completed', conclusion: 'failure', head_sha: 'abc' }] }, { 'content-type': 'application/json' });
    },
    sleep: async () => {},
    attempts: 1
  }).catch(error => error);
  assert.equal(failed.code, 'workflow_failed');
});

test('split check-run text is joined in order', () => {
  const text = joinCheckText('run12345', [
    { name: 'watchlog-run12345-01', output: { text: 'B' } },
    { name: 'other', output: { text: 'nope' } },
    { name: 'watchlog-run12345-00', output: { text: 'A' } }
  ]);
  assert.equal(text, 'AB');
});
