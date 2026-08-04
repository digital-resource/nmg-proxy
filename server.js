// server.js
import express from "express";
import fetch from "node-fetch";
import { runSync } from "./sync.js";

const app = express();

// SECURITY: the BoatWizard key now comes from an environment variable.
// Set BOATWIZARD_API_KEY in Render's Environment settings — do not hardcode it here.
const API_KEY = process.env.BOATWIZARD_API_KEY;
if (!API_KEY) {
  console.error("FATAL: BOATWIZARD_API_KEY is not set. Set it in Render's environment variables.");
}

app.get("/yachts", async (req, res) => {
  try {
    const baseURL = "https://api.boats.com/inventory/search";
    const queryParams = new URLSearchParams(req.query);
    queryParams.set("key", API_KEY);
    if (!queryParams.has("status")) {
      queryParams.set("status", "sale pending,active,sold");
    }
    const finalURL = `${baseURL}?${queryParams.toString()}`;
    console.log("Fetching URL:", finalURL);
    const response = await fetch(finalURL, {
      headers: { Accept: "application/vnd.dmm-v1+json" },
    });
    if (!response.ok) {
      const errorText = await response.text();
      console.error("API Error:", response.status, errorText);
      return res.status(response.status).json({
        error: "API request failed",
        status: response.status,
        details: errorText,
      });
    }
    const data = await response.json();
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json(data);
  } catch (err) {
    console.error("Proxy Error:", err);
    res.status(500).json({ error: "Proxy server error" });
  }
});

// --- Automated BoatWizard -> Webflow CMS sync ---

let syncInProgress = false;

async function triggerSync(source) {
  if (syncInProgress) {
    console.log(`[sync] Skipped (${source}) — a sync is already running`);
    return { skipped: true };
  }
  syncInProgress = true;
  try {
    return await runSync();
  } finally {
    syncInProgress = false;
  }
}

// Manual trigger for testing / immediate re-sync after a listing change.
// Protect it with a shared secret so it isn't a public "hammer this endpoint" route.
app.post("/sync-now", express.json(), async (req, res) => {
  const secret = req.headers["x-sync-secret"];
  if (!process.env.SYNC_TRIGGER_SECRET || secret !== process.env.SYNC_TRIGGER_SECRET) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const result = await triggerSync("manual");
    res.json({ ok: true, result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Proxy running on port ${PORT}`);

  const intervalMinutes = Number(process.env.SYNC_INTERVAL_MINUTES) || 20;
  console.log(`Scheduling BoatWizard -> Webflow sync every ${intervalMinutes} minutes`);

  // Run once shortly after boot, then on the interval.
  setTimeout(() => triggerSync("startup").catch((e) => console.error("[sync] startup run failed:", e)), 15000);
  setInterval(
    () => triggerSync("scheduled").catch((e) => console.error("[sync] scheduled run failed:", e)),
    intervalMinutes * 60 * 1000
  );
});
