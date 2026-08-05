// server.js
import express from "express";
import fetch from "node-fetch";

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

// Note: the BoatWizard -> Webflow CMS sync runs separately, on a schedule,
// via the GitHub Actions workflow in .github/workflows/sync.yml — not in
// this process. See sync.js and SYNC_SETUP.md.

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Proxy running on port ${PORT}`);
});
