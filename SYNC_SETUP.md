# BoatWizard → Webflow CMS Sync — Setup

## How it works

- `server.js` — unchanged for visitors: still serves the live `/yachts`
  proxy route exactly as before. It no longer runs any sync scheduling
  itself.
- `sync.js` — the sync logic: fetches the BoatWizard feed, matches against
  Webflow CMS items by `BoatWizard DocumentID`, creates missing items,
  updates changed ones, publishes everything, and archives boats that are
  sold or removed from the feed.
- `webflowClient.js` — small Webflow API v2 wrapper with rate-limit
  retry/backoff.
- `run-sync.js` — standalone entrypoint that runs one sync pass and exits.
  Used by GitHub Actions (and available locally via `npm run sync`).
- `.github/workflows/sync.yml` — runs `run-sync.js` automatically every 20
  minutes, and can also be triggered manually from the GitHub Actions tab.

This intentionally does **not** touch Render. The sync runs entirely from
GitHub, using GitHub's own repo secrets — no client/Render access needed for
this feature. Render is only used for the pre-existing `/yachts` proxy,
which already has the BoatWizard key it needs and requires no changes.

## One-time setup (GitHub only, ~2 minutes)

1. Go to `github.com/digital-resource/nmg-proxy` → **Settings** → **Secrets
   and variables** → **Actions** → **New repository secret**.
2. Add two secrets:
   - `BOATWIZARD_API_KEY`
   - `WEBFLOW_API_TOKEN` — generate at Webflow Site Settings → Apps &
     Integrations → API access, with **CMS read, CMS write, and Site
     publish** scopes for the NMG Yacht Sales site.
3. Push this repo to GitHub (if not already up to date).

That's it — no Render dashboard, no client access required.

## Running it

- **Automatic**: every 20 minutes, no action needed.
- **Manual / immediate** (e.g. right after a new boat is added, or to test):
  GitHub repo → **Actions** tab → **BoatWizard -> Webflow CMS sync** →
  **Run workflow**. Check the run's logs for the summary.
- **Locally** (optional, for debugging): copy `.env.example` to `.env`, fill
  in the two keys, then `npm install && npm run sync`.

## What each run actually does

1. Pulls all boats from the BoatWizard/BoatsGroup feed.
2. Pulls all existing Featured Listings CMS items.
3. Matches by `BoatWizard DocumentID` — not name/slug, so renames/typos in
   BoatWizard won't create duplicates.
4. Missing boats → created as new CMS items.
5. Existing boats with changed data → updated.
6. Every created/updated item gets published immediately.
7. Boats marked `Sold` → archived and unpublished (toggle via
   `SYNC_HIDE_SOLD`).
8. Boats that disappear from the feed entirely (deleted in BoatWizard) →
   archived and unpublished.
9. `Sale Pending` boats stay live, same as `Active`.
10. Makes and Boat Classes referenced by a boat that don't exist yet in
    their respective CMS collections are auto-created.
11. Every boat is processed independently — one bad/malformed record logs
    an error and gets skipped without stopping the whole run.

## Already done (as of the last setup pass)

- Added a `BoatWizard DocumentID` field (slug: `boatwizard-documentid`) to
  the Featured Listings collection.
- Backfilled that field on the 23 existing CMS items that already matched a
  current feed boat by name, so the first real sync updates them instead of
  creating duplicates. Verified via a read-only dry run before the first
  live sync: 0 unexpected creates, 23 updates, 0 duplicate risk.

## Things worth double-checking after the first live run

- **`SYNC_HIDE_SOLD` behavior**: sold boats get archived+unpublished
  entirely. If sold boats should instead stay visible with a "Sold" badge,
  say so and this can be adjusted.
- **Image population**: best-effort (`SYNC_POPULATE_IMAGES`). If Webflow
  rejects an image URL for any reason, that one boat's create/update fails —
  check the GitHub Actions run logs for `Failed processing DocumentID ...`.
- **Rotate the BoatWizard API key** when possible — the current key was
  previously hardcoded in this repo's public git history.
