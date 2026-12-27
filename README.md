# Watch Log (v5.4)

A private tracker for movies, TV shows, anime and manga. A static site: no backend, account or build step.

## Features
- Movies: release year, watched year and date, repeat viewings, watched with an unknown year, or to watch.
- TV shows and anime: seasons, per-episode dates, Not started / In progress / Completed. `0` means an unknown episode count.
- Manga: **Record reading** counts new chapters; **Correct current chapter** and **Correct yearly history** fix mistakes without inventing reading.
- Korean flag, favourites, ratings, notes, search, filters and sorting.

## Data
Everything is in this browser's `localStorage` under `watchlog.v1`. Clearing site data erases it. Before the first change a one-time copy is kept under `watchlog.v1.pre-update`. Unreadable data is left untouched and can be downloaded.

## Backup and restore
**Backup** downloads a full JSON copy or a readable text list. Restore validates the whole file first, then offers **Merge** or **Replace**. Merge combines history, takes the larger chapter counts, keeps both notes and lists values it will change. If completion differs, this device wins.

## Notes import
One title per line. Headings (`Movies`, `TV Series`, `Korean TV Shows`, `Anime`, `Manga`…) set the category, a year on its own line applies below it, and `To watch` marks unwatched titles. A leading dash marks Korean unless unticked. Preview before importing.

## GitHub Pages and updates
Upload all files, then use **Settings → Pages → Deploy from a branch → main → /(root)**. Uploading does not delete files: remove `chapters.yml` and `icons/Tt` if they are still in the repository. For each release change the version in `index.html`, `sw.js`, `package.json` and this file.

## Install and offline
Open the Pages address in Chrome and choose **Install app**. It loads from the network first and uses the saved copy when offline.

## Tests
Needs Node 18+.

    npm install
    npx playwright install chromium
    npm test

## Limitations
- One device and one browser: there is no sync.
- Other sites on the same `github.io` account share its browser storage, so only host pages you trust there.
- The text list omits individual episode dates and yearly manga counts. Use JSON for backups.
- One date is kept per watched episode.
- Limits: 5,000 titles, 2,000 episodes per title, 100,000 episodes in total, 10 MB per backup.

## Updates (release checks)
Link a show (TVmaze) or anime (AniList) in **Updates** and confirm the match. Linked titles are checked on opening, at most every 12 hours. Linking adds aired seasons to your show; nothing is marked watched unless you confirm. **Find matches for all** proposes exact-title matches (40 at a time). Bulk marking records no watch date. **Upcoming** lists dated future episodes. **Stopped** titles keep their history but are not checked or listed in Updates. Anime can use TVmaze (all seasons) or AniList. Titles you search are sent to these services. Linked shows display their posters, which load from those services and are not saved for offline use.

Limits: no manga chapter checks (MangaDex and MangaUpdates do not serve browser pages reliably), no specials, no announced-season view, no notifications. TVmaze numbering may differ from yours. AniList has one entry per season and only dates the next episode. Links and cached results are not in JSON backups.
