const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}$/;

export function parseRepo(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (!REPO_RE.test(value) || value.includes('..')) return null;
  const slash = value.indexOf('/');
  const owner = value.slice(0, slash);
  const repo = value.slice(slash + 1);
  if (owner.startsWith('-') || owner.endsWith('-')) return null;
  if (repo.startsWith('.') || repo.endsWith('.') || repo === '.' || repo === '..') return null;
  return { owner, repo, full: owner + '/' + repo };
}

export function redact(text, secret) {
  const value = String(text ?? '');
  if (!secret) return value;
  return value.split(String(secret)).join('[redacted]');
}

export function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

function statusError(response) {
  if (response.status === 401) return Object.assign(new Error('GitHub rejected the token.'), { code: 'unauthorized' });
  if (response.status === 403 && response.headers?.get?.('x-ratelimit-remaining') === '0') {
    return Object.assign(new Error('GitHub is rate limiting requests. Wait a minute and try again. Your library was not changed.'), { code: 'rate_limited' });
  }
  if (response.status === 403) {
    return Object.assign(new Error('The token does not have permission for this. It needs Actions (read and write) and Checks (read) on this repository only.'), { code: 'forbidden' });
  }
  if (response.status === 404) {
    return Object.assign(new Error('Repository or workflow not found. If it is private, the token must be allowed to access it.'), { code: 'not_found' });
  }
  return Object.assign(new Error('GitHub returned an error (' + response.status + '). Your library was not changed.'), { code: 'http', status: response.status });
}

export async function githubRequest({ repo, token, path = '', method = 'GET', body, fetchImpl = fetch }) {
  const parsed = parseRepo(repo);
  if (!parsed) throw Object.assign(new Error('Enter the repository as username/repository.'), { code: 'bad_repo' });
  if (!token || typeof token !== 'string') throw Object.assign(new Error('Enter a GitHub token first.'), { code: 'no_token' });
  const url = `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}${path}`;
  if (!url.startsWith('https://api.github.com/')) throw Object.assign(new Error('Blocked a non-HTTPS request.'), { code: 'bad_url' });
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      cache: 'no-store',
      headers: githubHeaders(token),
      body: body == null ? undefined : JSON.stringify(body)
    });
  } catch {
    throw Object.assign(new Error('Could not reach GitHub. Your library was not changed.'), { code: 'network' });
  }
  if (!response.ok) throw statusError(response);
  if (response.status === 204) return null;
  const type = response.headers?.get?.('content-type') || '';
  if (type.includes('json') && response.json) return response.json();
  return null;
}

export async function fetchRepoFacts({ repo, token, fetchImpl }) {
  const info = await githubRequest({ repo, token, path: '', fetchImpl });
  return {
    isPublic: info?.private === false,
    defaultBranch: typeof info?.default_branch === 'string' ? info.default_branch : 'main'
  };
}

function checkText(run) {
  const output = run?.output;
  return output && typeof output.text === 'string' ? output.text : '';
}

export function joinCheckText(runId, checks) {
  const exact = `watchlog-${runId}`;
  const prefix = exact + '-';
  return (checks || [])
    .filter(check => check && (check.name === exact || (typeof check.name === 'string' && check.name.startsWith(prefix))))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(checkText)
    .join('');
}

export async function dispatchChapterCheck({ repo, token, payload, run, ref, fetchImpl, sleep, attempts = 50 }) {
  await githubRequest({
    repo,
    token,
    fetchImpl,
    path: '/actions/workflows/chapters.yml/dispatches',
    method: 'POST',
    body: { ref, inputs: { run, data: JSON.stringify(payload) } }
  });
  const runName = 'watchlog chapters ' + run;
  let found = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    await sleep(attempt === 0 ? 2000 : 5000);
    const page = await githubRequest({
      repo,
      token,
      fetchImpl,
      path: '/actions/workflows/chapters.yml/runs?event=workflow_dispatch&per_page=20'
    });
    const runs = page?.workflow_runs || [];
    found = runs.find(entry => entry.name === runName || entry.display_title === runName);
    if (found && found.status === 'completed') break;
  }
  if (!found || found.status !== 'completed') {
    throw Object.assign(new Error('No result yet. Your library was not changed. The workflow has to be on the default branch.'), { code: 'timeout' });
  }
  if (found.conclusion !== 'success') {
    throw Object.assign(new Error('The chapter check failed. Your library was not changed.'), { code: 'workflow_failed' });
  }
  const listed = await githubRequest({
    repo,
    token,
    fetchImpl,
    path: `/commits/${encodeURIComponent(found.head_sha)}/check-runs?per_page=100`
  });
  const related = (listed?.check_runs || []).filter(check => check.name === `watchlog-${run}` || String(check.name || '').startsWith(`watchlog-${run}-`));
  const full = [];
  for (const check of related) {
    if (checkText(check)) full.push(check);
    else if (check.id != null) full.push(await githubRequest({ repo, token, fetchImpl, path: `/check-runs/${encodeURIComponent(check.id)}` }));
  }
  const text = joinCheckText(run, full);
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw Object.assign(new Error('The result could not be read. Your library was not changed.'), { code: 'bad_result' });
  }
  return result;
}

export function publicRepoWarning() {
  return 'This repository is public. Matched manga titles from a chapter check are visible in GitHub Actions. Make the repository private to keep them private. Your reading progress, notes and ratings are not sent.';
}
