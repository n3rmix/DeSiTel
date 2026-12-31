# DeSiTel — DeSinformation Telegram Reader & WatchList

DeSiTel (short for **DeSinformation Telegram**) is an unofficial reader and watchlist for public Telegram channels. Paste the channels you want to follow, choose how far back to look, and press **Get new posts**. DeSiTel reads the public preview pages at `t.me/s/<channel>` and saves the posts, categorized feeds and archive marks in a backend workspace, so they survive reloads and show up in any tab or browser pointed at the same backend. No account is needed.

## Run locally

```bash
npm install
npm start
# open http://localhost:5000
```

## Run in the background

```bash
./start.sh   # start on http://localhost:5000
./stop.sh    # stop the background server
```

`start.sh` detaches the Node process, writes its PID to `.run/desitel.pid`, appends output to `logs/desitel.log`, and waits for `/api/health` before reporting success. `stop.sh` sends `SIGTERM`, waits up to 10 seconds and falls back to `SIGKILL` if needed. Both `.run/` and `logs/` are ignored by git.

Set `PORT=8080` before `./start.sh` to use another port. `DESITEL_PID_FILE` and `DESITEL_LOG_FILE` override the PID and log locations for both scripts; `DESITEL_DATA_FILE` overrides the workspace file.

## API

The Express backend in `server/index.js` serves the static frontend in `site/` and these JSON endpoints:

- `GET /api/channel/:username?before=<messageId>` reads and parses one public preview page.
- `GET /api/forward/:username/:messageId` looks up the forward credit when Telegram hides it on the preview page.
- `GET /api/state` returns the saved workspace.
- `PUT /api/state` validates and saves the workspace (JSON body `{ "state": ... }`, up to 8 MB).
- `DELETE /api/state` clears the saved workspace.
- `GET /api/health` reports backend and storage status.

Telegram fetches happen only when you press **Get new posts**, look up hidden forward credits, or refresh a view that needs it. Private channels, invite links, groups and chats are rejected. A channel only works when Telegram exposes a public web preview for it.

## Views

- **Feed** — every loaded post in the active feed, newest first.
- **Trending** — names and two-word topics mentioned by more distinct channels today than their recent per-topic baseline, with a new-topic lift and signal chart.
- **Popular** — the most-viewed posts, folding matching copies into one entry.
- **Random** — a deterministic, channel-balanced shuffle; press Shuffle again for another mix.
- **Spotlight** — each channel's own most-viewed post, falling back to its newest.

## Feeds, categories, search and data

- **Feeds** keep separate channel selections and views. Each feed belongs to one topic category such as Geopolitics or Cybersecurity. Categories group feeds in the sidebar and can be renamed or merged from the category header. Posts are stored once in the workspace and reused across feeds; deleting a feed does not delete the saved posts.
- **Categories** are editable in the feed editor. Type an existing name to file the feed there, or type a new name to create a category. Older workspaces and backups without categories are placed in **General**.
- **Search** scans loaded posts in the browser, oldest first. Short tokens match whole words; longer tokens can match inside words. Every word must match.
- **Suggested** groups forward credits already saved from the feed, and can check recent hidden forward credits on demand. Only sources Telegram exposes or confirms are counted.
- **Archive** opens `archive.ph` in a new tab with the post URL. archive.ph may ask for a human check; DeSiTel records only that you asked to archive the post and when.
- **Backup** downloads every category, feed, post, channel detail and archive mark as JSON. Restore reads the file in the browser and replaces the saved workspace. Backups exported before the rename are still accepted.

## Data backend

The backend keeps one workspace per deployment in a server-side JSON file at `data/state.json` (override with `DESITEL_DATA_FILE`). Writes are serialized and atomic, and the file is excluded from git. `site/store.js` loads and saves that workspace through `/api/state`; the top bar shows **Saved to backend**, or **Backend not saving** if a write fails.

There are no accounts, cookies, analytics or per-person isolation. Anyone who can open the deployment can read and change its single workspace. The backend also keeps short-lived in-memory request counters to limit abuse. For a shared deployment, put it behind authentication and restrict who can reach `/api/state`. If the state grows past the 8 MB request limit, download a backup and start a fresh workspace.

In the hosted preview, the backend stays in this workspace and is reached through the deployment proxy. For a durable public deployment, run `server/index.js` on a host with a persistent disk for `data/state.json`.

## Tests

```bash
npm test
```

The suite covers channel input parsing, channel storage normalisation, trends, popular deduplication, random mixing, spotlight, search, suggestions, CSV escaping, archive URL construction, the file-backed state store and the `/api/state` endpoints.
