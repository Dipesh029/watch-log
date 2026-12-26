# Watch Log

A static personal tracker for movies, TV shows, anime and manga. No account, server or build step.

## Features
- Add, edit, delete, favourite, rate and annotate titles.
- Movies: release year and watched date are separate.
- TV and anime: per-episode watched dates and progress. Use `0` for a season with an unknown episode count.
- Manga: manual last-read chapter and chapters per year.
- Search, category, status and favourite filters, with sorting.
- Text list export, JSON backup, and validated restore (merge or replace).

## Data
Stored in this browser's `localStorage` under `watchlog.v1`. Before the first change, a one-time copy of existing data is kept under `watchlog.v1.pre-update` if space allows. If stored data cannot be read, the app leaves it untouched and offers it as a download.

## Deploy
GitHub **Settings → Pages → Deploy from a branch → main → /(root)**.
