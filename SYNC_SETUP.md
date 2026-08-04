# BoatWizard → Webflow CMS Sync — Setup

## What changed

- `server.js` — the `/yachts` route is untouched (front-end keeps working exactly
  as before). Added: an automated sync loop and a manual `/sync-now` trigger.
- `sync.js` — new file. This is the actual sync logic: fetches the BoatWizard
  feed, matches against Webflow CMS items by `BoatWizard DocumentID`, creates
  missing items, updates changed ones, publishes everything, and archives boats
  that are sold or removed from the feed.
- `webflowClient.js` — new file. Small Webflow API v2 wrapper with rate-limit
  retry/backoff.
- The BoatWizard API key is no longer hardcoded — it now reads from
  `BOATWIZARD_API_KEY`.

## Already done on the Webflow side (no action needed)

- Added a `BoatWizard DocumentID` field (slug: `boatwizard-documentid`) to the
  Featured Listings collection.
- Backfilled it on the existing Pursuit OS 355 item.
- Manually created + published the missing PB50 item as an immediate stopgap.

## What you need to do

### 1. Push these files to the GitHub repo
Replace `server.js` and `package.json`, add `sync.js`, `webflowClient.js`, and
`.env.example` (don't commit a real `.env` — Render env vars handle secrets).

### 2. Get a Webflow API token
Webflow Dashboard → Site Settings → Apps & Integrations → API access →
Generate an API token (or create a Workspace app) with **CMS read, CMS write,
and Site publish** scopes for the NMG Yacht Sales site.

### 3. Set environment variables on Render
On the `yacht-proxy` service → Environment tab, add:

| Key | Value |
|---|---|
| `BOATWIZARD_API_KEY` | rotate the old key (it was hardcoded in a public repo — treat it as compromised) and put the new one here |
| `WEBFLOW_API_TOKEN` | the token from step 2 |
| `SYNC_INTERVAL_MINUTES` | `20` (or anything 15–30) |
| `SYNC_HIDE_SOLD` | `true` |
| `SYNC_POPULATE_IMAGES` | `true` |
| `SYNC_TRIGGER_SECRET` | any random string, e.g. generate one at randomkeygen.com |

### 4. Deploy
Render will redeploy automatically on push if auto-deploy is on. Watch the
Render logs — you should see:
```
Proxy running on port 3000
Scheduling BoatWizard -> Webflow sync every 20 minutes
[sync ...] Sync started
[sync ...] Fetched 56 boats from feed, 57 existing CMS items
[sync ...] Sync complete in 8.2s { created: 0, updated: 2, archived: 0, skipped: 0, errors: 0 }
```

### 5. Test it immediately without waiting 20 minutes
```bash
curl -X POST https://yacht-proxy.onrender.com/sync-now \
  -H "x-sync-secret: YOUR_SYNC_TRIGGER_SECRET"
```
This runs the sync on demand and returns a summary. Use this right after
deploy, and any time the client says a new boat isn't showing up yet, instead
of waiting for the next scheduled run.

## What the sync actually does, each run

1. Pulls all boats from the same BoatWizard/BoatsGroup feed the site already uses.
2. Pulls all existing Featured Listings CMS items.
3. Matches by `BoatWizard DocumentID` — not name or slug, so renames/typos in
   BoatWizard won't create duplicates.
4. Missing boats → created as new CMS items.
5. Existing boats with changed data → updated.
6. Every created/updated item gets published immediately (this is the step
   that was missing before — items no longer sit in "Queued to publish").
7. Boats marked `Sold` → archived and unpublished (toggle via `SYNC_HIDE_SOLD`).
8. Boats that disappear from the feed entirely (deleted in BoatWizard) →
   archived and unpublished.
9. `Sale Pending` boats stay live, same as `Active`.
10. Makes and Boat Classes referenced by a boat that don't exist yet in their
    respective CMS collections are auto-created.
11. Every boat is processed independently — one bad/malformed record logs an
    error and gets skipped, it doesn't stop the whole run.

## Things worth double-checking after deploy

- **`SYNC_HIDE_SOLD` behavior**: right now, sold boats get archived+unpublished
  entirely. If you'd rather keep sold boats visible with a "Sold" badge instead
  of hiding them, say so and I'll adjust the logic — this was my best guess at
  intended behavior, not something stated explicitly.
- **Image population**: this is best-effort (`SYNC_POPULATE_IMAGES`). If
  Webflow rejects the external image URL format for any reason, that one boat's
  create/update will fail — check the Render logs for `Failed processing
  DocumentID ...` and let me know if you see image-related errors, since I
  couldn't test this against the real Webflow API from outside Render's network.
- **Rotate the BoatWizard API key** if possible, since it was exposed in a
  public GitHub repo.
