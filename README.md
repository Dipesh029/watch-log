# Watch log

A small page for movies, shows, anime, and manga you have watched or read. It runs on GitHub Pages. Your list stays in this browser.

## What is stored where

- The library is saved in `localStorage` under `watchlog.v1`, as a list, so a previous version of the page can still read it.
- Backups are version 2: `{ "schemaVersion": 2, "exportedAt": "...", "items": [] }`.
- A backup made by the previous page (a plain list) still imports. After you check the preview, choose **Merge** or **Replace**. A file that fails validation does not change the library.
- The GitHub token is not part of the library or the backup. See [SECURITY.md](SECURITY.md) for the token permissions and the public-repository limit.
- IndexedDB is not used. The list is small, and moving it would risk the copies already in `localStorage`.

## Chapter checks

The workflow is `.github/workflows/chapters.yml`. It asks MangaUpdates and publishes the result as a GitHub check run. It does not commit `latest.json`, so an unchanged result has nothing to push and two checks cannot overwrite each other's files.

The workflow has to be on the repository's default branch before the page can start it. Until this branch is merged, checks still use the workflow on `main`.

AniList and MangaUpdates are different ids. Looking a title up on AniList does not assign a MangaUpdates series. Confirm that match yourself.

## Checks

```sh
node --test
python3 -m unittest discover -s test -v
```

## Rolling back

The live library stays a list in `localStorage`. Loading the previous page still shows it. Backups exported by this version have to be imported by this version. Merge leaves titles that are not in the file; replace only happens after the preview.
