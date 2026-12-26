# Watch Log — Basic Edition

A small, static personal tracker for movies, TV shows, anime and manga. It runs directly in a browser and can be hosted on GitHub Pages.

## Included

- Add, expand, and delete titles.
- Movies: release year and watched date are separate; mark watched or unwatched.
- TV and anime: manually enter season episode counts and tick watched episodes. Each tick stores the selected date; existing episode history is retained if a season count is reduced.
- Manga: manually track chapters read, last reading date, and yearly reading totals. No MangaUpdates or AniList automation.
- Ratings, notes, favourites, search and category filters.
- Notes-friendly plain-text list export (`.txt`) for keeping or pasting into Notes.\n- Full JSON backup export and validated import (merge or replace).
- Mobile-friendly dark blue interface.

## Storage and privacy

The library is stored in this browser's `localStorage` under `watchlog.v1`. There is no server, account, login, analytics, token, or cloud synchronisation. Browser data is not automatically shared across devices. Download the notes-friendly `.txt` list for easy reading and keeping in Notes. Also download the full `.json` backup regularly if you may want to restore the complete library, including episode-by-episode dates and structured history.

The app can read the previous Watch Log plain-list backup format and versioned backups containing an `items` array. Import validates the file before replacing or merging the library.

## Deploy on GitHub Pages

1. Extract the ZIP.
2. Upload the contents of the `watch-log-basic` folder to the root of your repository (not the enclosing folder).
3. Commit the files to `main`.
4. In GitHub, open **Settings → Pages** and publish from **Deploy from a branch → main → /(root)**.

No build step or dependencies are required.
