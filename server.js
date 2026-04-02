// server.js
import express from "express";
import fetch from "node-fetch";

const app = express();

const API_KEY = "TgXECZ3GZ0ZAhox5Aou30UG7VzxMHL";

app.get("/yachts", async (req, res) => {
  try {
    const baseURL = "https://api.boats.com/inventory/search";

    const queryParams = new URLSearchParams(req.query);
    queryParams.set("key", API_KEY);

    // Use plain text - URLSearchParams will encode spaces automatically
    if (!queryParams.has("status")) {
      queryParams.set("status", "sale pending,active,sold");
    }

    const finalURL = `${baseURL}?${queryParams.toString()}`;

    console.log("Fetching URL:", finalURL); // Debug log

    const response = await fetch(finalURL, {
      headers: {
        "Accept": "application/vnd.dmm-v1+json"
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("API Error:", response.status, errorText);
      return res.status(response.status).json({ 
        error: "API request failed", 
        status: response.status,
        details: errorText 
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Proxy running on port ${PORT}`);
});
