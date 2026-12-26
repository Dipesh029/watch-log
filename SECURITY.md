# Security notes

This is a static page. The library stays in the browser. There is no application server and no account.

## GitHub token

Chapter checks are started with a fine-grained personal access token. The page keeps that token in memory and clears it when the tab is closed or refreshed. It is not written to `localStorage`, `sessionStorage`, cookies, or backup files.

That is not a complete protection. A token typed into a web page can be read by that page and by a browser extension while the page is open. There is no safer place to put it without adding a backend, which this app does not have. Prefer a short-lived fine-grained token for this one repository.

Minimum permissions:

| Permission | Access | Why |
| --- | --- | --- |
| Actions | Read and write | Start the chapter-check workflow and see when it finishes |
| Checks | Read-only | Read the result, which is stored as a check run |
| Metadata | Read-only | Included with every fine-grained token |
| Contents | No access | The workflow no longer reads or commits a result file |

Do not grant Administration, Secrets, or Contents write. A classic `repo` token also works and is broader than necessary; avoid it.

The workflow's own `GITHUB_TOKEN` only has `contents: read` and `checks: write`. It is not printed. Third-party actions are pinned to full commit SHAs.

## What a chapter check sends

The page sends a manga id, the search title (or the "Search as" text), and a MangaUpdates id if one was confirmed. It does not send chapters read, dates, ratings, or notes. AniList ids and MangaUpdates ids are stored separately. A search result is not saved as a match until you choose it.

## Public repository

This repository is public, and GitHub Pages is public. On a public repository, workflow inputs, logs, and check runs are visible to anyone. The chapter check therefore cannot be private. Making the repository private is the fix; this app will not change that setting. Reading progress still is not uploaded. If `latest.json` was committed by an older workflow, delete that file after you no longer need it. It is not used anymore.

Matched titles already stored in your browser are not removed by this change.

## Content Security Policy

Scripts load only from this site. There is no `unsafe-eval` and no inline script. Styles still allow inline style attributes, which the layout uses. Connections are limited to GitHub, TVmaze, and AniList.

## Repository settings you still turn on yourself

For a public repository, enable secret scanning and push protection under Settings → Code security. They are not stored in the repo, so this change cannot switch them on. CodeQL is configured in `.github/workflows/codeql.yml`. If you later make the repository private on a plan without GitHub Advanced Security, CodeQL, secret scanning, and push protection may stop being available; disable the CodeQL workflow if GitHub reports that.
