# Watch Log (v3.3)

A static, private tracker for movies, TV shows, anime and manga. No account, server, API or build step.

## Upload to GitHub
1. Unzip on a computer. In the repository choose **Add file → Upload files**.
2. Drag in the *contents* of the `watch-log` folder, keeping `src/`, `icons/` and `tests/`.
3. Choose **Create a new branch** and open a pull request into `main`.
4. On that branch delete `chapters.yml` if present (uploading does not delete files).
When releasing a new version, update `?v=` in `index.html` so browsers fetch the new files.
5. Merge. Pages: **Settings → Pages → Deploy from a branch → main → /(root)**.

## Install on Android
Open the GitHub Pages address in Chrome, then tap **Install app** on the page, or the ⋮ menu → **Add to Home screen → Install**. When releasing a new version, also update the version in `sw.js`.

## Features
- Movies: watched year and date, repeat viewings. New watched titles without a year get the current year, and every new title records the date added.
- TV shows and anime: seasons, per-episode dates, Not started / In progress / Completed. `0` means an unknown episode count.
- Manga: manual chapter, yearly history, Not started / Reading / Completed.
- Favourites, ratings, notes, Korean flag, search, filters and sorting.

## Notes list import
One title per line. Headings (`Movies`, `TV Series`, `Korean TV Shows`, `Anime`, `Manga`…) set the category, a year on its own line applies below it, and `To watch` marks unwatched titles. A leading dash marks Korean unless you untick that option. Preview before importing.

## Data
Stored in `localStorage` under `watchlog.v1`. The text export is for reading in notes apps and can be re-imported, but only the JSON backup holds full episode history.

## Tests
`npm i playwright && npx playwright install chromium && node tests/e2e.cjs`
