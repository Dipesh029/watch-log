import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = name => readFileSync(new URL(name, root), 'utf8');

test('the chapter workflow lives where GitHub Actions can run it', () => {
  assert.equal(existsSync(new URL('chapters.yml', root)), false);
  const workflow = read('.github/workflows/chapters.yml');
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /data:/);
  assert.match(workflow, /run:/);
  assert.match(workflow, /required:\s*true/);
  assert.match(workflow, /timeout-minutes:\s*15/);
  assert.match(workflow, /cancel-in-progress:\s*false/);
  assert.match(workflow, /checks:\s*write/);
  assert.doesNotMatch(workflow, /contents:\s*write/);
  assert.doesNotMatch(workflow, /git commit|git push|latest\.json/);
  assert.doesNotMatch(workflow, /uses:\s*[^#\n]+@v\d/);
  assert.match(workflow, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(workflow, /persist-credentials:\s*false/);
});

test('continuous checks do not request write access to the repository', () => {
  const ci = read('.github/workflows/ci.yml');
  const codeql = read('.github/workflows/codeql.yml');
  const dependabot = read('.github/dependabot.yml');
  for (const text of [ci, codeql]) {
    assert.doesNotMatch(text, /contents:\s*write/);
    assert.doesNotMatch(text, /uses:\s*[^#\n]+@v\d/);
    assert.match(text, /@[0-9a-f]{40}/);
  }
  assert.match(ci, /node --test/);
  assert.match(ci, /unittest/);
  assert.match(codeql, /security-events:\s*write/);
  assert.match(dependabot, /package-ecosystem:\s*github-actions/);
});

test('the page does not allow inline or remote scripts', () => {
  const html = read('index.html');
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const script = csp.split(';').map(part => part.trim()).find(part => part.startsWith('script-src'));
  assert.equal(script, "script-src 'self'");
  assert.equal(csp.includes('unsafe-eval'), false);
  assert.match(html, /src="src\/app\.js"/);
  assert.equal(/<script(?![^>]*\ssrc=)/.test(html), false);
  assert.match(csp, /connect-src https:\/\/api\.github\.com https:\/\/api\.tvmaze\.com https:\/\/graphql\.anilist\.co/);
});

test('tracked files do not contain credential material', () => {
  const files = [
    'index.html', 'src/app.js', 'src/logic.js', 'src/github.js', 'src/storage.js',
    'scripts/mu_check.py', 'README.md', 'SECURITY.md',
    '.github/workflows/chapters.yml', '.github/workflows/ci.yml', '.github/workflows/codeql.yml'
  ];
  const pattern = /(ghp_|github_pat_|gho_|ghu_|xox[baprs]-|AKIA[0-9A-Z]{16}|-----BEGIN)/;
  for (const file of files) assert.doesNotMatch(read(file), pattern, file);
});
