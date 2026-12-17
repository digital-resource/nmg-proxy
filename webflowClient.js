// webflowClient.js
// Minimal Webflow API v2 client with retry/backoff for rate limits.
// Docs: https://developers.webflow.com/data/reference/rest-introduction

import fetch from "node-fetch";

const WEBFLOW_API_BASE = "https://api.webflow.com/v2";

function authHeaders() {
  const token = process.env.WEBFLOW_API_TOKEN;
  if (!token) {
    throw new Error("WEBFLOW_API_TOKEN is not set. Add it to your Render environment variables.");
  }
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "accept-version": "2.0.0",
  };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wrapper around fetch that retries on 429 (rate limit) with exponential backoff,
 * and throws a readable error on any other non-2xx response.
 */
async function webflowFetch(path, options = {}, attempt = 1) {
  const url = `${WEBFLOW_API_BASE}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: { ...authHeaders(), ...(options.headers || {}) },
  });

  if (res.status === 429 && attempt <= 5) {
    const retryAfter = Number(res.headers.get("retry-after")) || attempt * 2;
    console.warn(`[webflow] 429 rate limited on ${path}, retrying in ${retryAfter}s (attempt ${attempt})`);
    await wait(retryAfter * 1000);
    return webflowFetch(path, options, attempt + 1);
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new Error(`Webflow API ${options.method || "GET"} ${path} failed: ${res.status} ${bodyText}`);
  }

  if (res.status === 204) return null;
  return res.json();
}

// ---- Collection items ----

export async function listAllCollectionItems(collectionId) {
  const items = [];
  let offset = 0;
  const limit = 100;
  while (true) {
    const page = await webflowFetch(`/collections/${collectionId}/items?limit=${limit}&offset=${offset}`);
    items.push(...(page.items || []));
    if (!page.items || page.items.length < limit) break;
    offset += limit;
    await wait(150); // be polite between pagination calls
  }
  return items;
}

export async function createCollectionItem(collectionId, fieldData, { isDraft = false, isArchived = false } = {}) {
  return webflowFetch(`/collections/${collectionId}/items`, {
    method: "POST",
    body: JSON.stringify({ isDraft, isArchived, fieldData }),
  });
}

export async function updateCollectionItem(collectionId, itemId, fieldData, { isDraft, isArchived } = {}) {
  const body = { fieldData };
  if (typeof isDraft === "boolean") body.isDraft = isDraft;
  if (typeof isArchived === "boolean") body.isArchived = isArchived;
  return webflowFetch(`/collections/${collectionId}/items/${itemId}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export async function publishCollectionItems(collectionId, itemIds) {
  if (!itemIds.length) return { publishedItemIds: [] };
  // Webflow allows up to 100 ids per publish call — chunk defensively.
  const chunks = [];
  for (let i = 0; i < itemIds.length; i += 100) chunks.push(itemIds.slice(i, i + 100));
  const results = [];
  for (const chunk of chunks) {
    const result = await webflowFetch(`/collections/${collectionId}/items/publish`, {
      method: "POST",
      body: JSON.stringify({ itemIds: chunk }),
    });
    results.push(result);
    await wait(250);
  }
  return results;
}

// Removes an item from the live site (the CMS item itself is kept).
export async function unpublishLiveItem(collectionId, itemId) {
  try {
    await webflowFetch(`/collections/${collectionId}/items/${itemId}/live`, { method: "DELETE" });
  } catch (e) {
    if (!/ failed: 404 /.test(e.message)) throw e; // 404 = already not live
  }
}

export { wait };
