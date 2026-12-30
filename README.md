# Trawl — Telegram Reader & WatchList

Trawl is an unofficial, local-first reader for public Telegram channels. You paste the channels you want to follow, choose how far back to look, and press **Get new posts**. Trawl reads the public preview pages at `t.me/s/<channel>` and keeps the posts in your browser, not in an account.

## Run locally

```bash
npm install
npm start
# open http://localhost:5000
```

The Express helper in `server/index.js` serves the static frontend in `site/` and two stateless JSON endpoints:

- `GET /api/channel/:username?before=<messageId>` reads and parses one public preview page.
- `GET /api/forward/:username/:messageId` looks up the forward credit when Telegram hides it on the preview page.

The helper stores no posts or channel history. It only keeps a short-lived in-memory request counter to limit abuse. Private channels, invite links, groups and chats are rejected. A channel only works when Telegram exposes a public web preview for it.

## Views

- **Feed** — every loaded post in the active list, newest first.
- **Trending** — names and two-word topics mentioned by more distinct channels today than their recent per-topic baseline, with a new-topic lift and signal chart.
- **Popular** — the most-viewed posts, folding matching copies into one entry.
- **Random** — a deterministic, channel-balanced shuffle; press Shuffle again for another mix.
- **Spotlight** — each channel's own most-viewed post, falling back to its newest.

## Lists, search and data

- **Lists** keep separate channel selections and views. Posts are stored once per browser and reused across lists; deleting a list does not delete the saved posts.
- **Search** scans loaded posts locally, oldest first. Short tokens match whole words; longer tokens can match inside words. Every word must match.
- **Suggested** groups forward credits already saved from the list, and can check recent hidden forward credits on demand. Only sources Telegram exposes or confirms are counted.
- **Archive** opens `archive.ph` in a new tab with the post URL. archive.ph may ask for a human check; Trawl records only that you asked to archive the post and when.
- **Backup** downloads every list, post, channel detail and archive mark as JSON. Restore reads the file locally.

## Storage

In `site/`, state is saved in IndexedDB, falling back to localStorage and then to a per-tab session copy. The top bar always says which mode is in use. Nothing is sent to a server for safekeeping.

## Hosted preview build

The preview host's validator blocks browser storage APIs inside embedded previews. `npm run build:preview` therefore generates `preview-site/` from `site/` and swaps the storage layer for a session-only adapter backed by `window.name`. That build labels itself **Preview session only** and keeps lists, posts and archive marks for the open tab only. The fetch helper still runs locally and is reached through the deployment proxy. Use **Backup** to keep a copy, or run the full version locally for durable browser storage.

To rebuild and deploy the preview, run `npm run build:preview`, keep `npm start` running, and upload `preview-site/`.

## Tests

```bash
npm test
```

The suite covers channel input parsing, channel storage normalisation, trends, popular deduplication, random mixing, spotlight, search, suggestions, CSV escaping and archive URL construction.
