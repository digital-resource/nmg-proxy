// sync.js
// Pulls the live BoatWizard/BoatsGroup feed and reconciles it against the
// Webflow "Featured Listings" CMS collection, matched by BoatWizard DocumentID.
//
// Required env vars (set as GitHub Actions repo secrets, see .env.example
// and SYNC_SETUP.md):
//   BOATWIZARD_API_KEY
//   WEBFLOW_API_TOKEN
//   WEBFLOW_SITE_ID                (default below, override if the site is recreated)
//   WEBFLOW_FEATURED_COLLECTION_ID (default below)
//   WEBFLOW_MAKES_COLLECTION_ID    (default below)
//   WEBFLOW_CLASSES_COLLECTION_ID  (default below)
//
// Optional env vars:
//   SYNC_HIDE_SOLD=true            (default true) - archive+unpublish boats marked Sold
//   SYNC_POPULATE_IMAGES=true      (default true) - best-effort image population

import fetch from "node-fetch";
import {
  listAllCollectionItems,
  createCollectionItem,
  updateCollectionItem,
  publishCollectionItems,
  unpublishLiveItem,
  wait,
} from "./webflowClient.js";

const FEATURED_COLLECTION_ID =
  process.env.WEBFLOW_FEATURED_COLLECTION_ID || "68bf06eda3f51976475c322a";
const MAKES_COLLECTION_ID =
  process.env.WEBFLOW_MAKES_COLLECTION_ID || "68c1dfde308662a140db8f97";
const CLASSES_COLLECTION_ID =
  process.env.WEBFLOW_CLASSES_COLLECTION_ID || "68c1e002d29ec6e5c044ceb6";

// Known Option field IDs on Featured Listings (from current schema).
// If the site's option list ever changes, update these constants.
const TYPE_OPTIONS = { Power: "0f3d84e19d52eac8c773805be1a91023" };
const CONDITION_OPTIONS = {
  Used: "42cb4e749575bd0033ef59ece5e20bd4",
  New: "98c0260e3972009918efb37e171a9f7d",
};

const HIDE_SOLD = process.env.SYNC_HIDE_SOLD !== "false"; // default true
const POPULATE_IMAGES = process.env.SYNC_POPULATE_IMAGES !== "false"; // default true

function log(...args) {
  console.log(`[sync ${new Date().toISOString()}]`, ...args);
}
function warn(...args) {
  console.warn(`[sync ${new Date().toISOString()}]`, ...args);
}
function err(...args) {
  console.error(`[sync ${new Date().toISOString()}]`, ...args);
}

function slugify(str) {
  return String(str)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function parsePrice(priceStr) {
  if (!priceStr) return 0;
  const n = parseFloat(String(priceStr).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function formatPrice(n) {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

// --- Fetch the live feed via the same upstream endpoint the /yachts route uses ---
// The API caps each response at 25 results (via `numResults` in the payload),
// so we page through with `offset` until every boat has been fetched. Without
// this, boats outside the first page never get re-synced (price, status, etc.
// stay frozen at whatever they were when first created).
async function fetchFeed() {
  const baseURL = "https://api.boats.com/inventory/search";
  const results = [];
  let expected = 0;
  let offset = 0;
  while (true) {
    const params = new URLSearchParams();
    params.set("key", process.env.BOATWIZARD_API_KEY);
    params.set("status", "sale pending,active,sold");
    params.set("offset", String(offset));
    const res = await fetch(`${baseURL}?${params.toString()}`, {
      headers: { Accept: "application/vnd.dmm-v1+json" },
    });
    if (!res.ok) {
      throw new Error(`BoatWizard feed fetch failed: ${res.status} ${await res.text()}`);
    }
    const data = await res.json();
    const page = data.results || [];
    results.push(...page);
    expected = data.numResults || 0;
    if (!page.length || results.length >= expected) break;
    offset += page.length;
    await wait(150); // be polite between pagination calls
  }
  // Never act on an empty or partial feed: missing boats get archived below.
  const unique = new Set(results.map((b) => String(b.DocumentID))).size;
  if (!unique || unique < expected) {
    throw new Error(`Incomplete BoatWizard feed: got ${unique} of ${expected} boats`);
  }
  return results;
}

// --- Reference collection helpers (Makes / Classes), auto-create on first sight ---
async function buildReferenceCache(collectionId) {
  const items = await listAllCollectionItems(collectionId);
  const cache = new Map();
  for (const item of items) {
    const name = item.fieldData?.name;
    if (name) cache.set(name.trim().toLowerCase(), item.id);
  }
  return cache;
}

async function getOrCreateReference(cache, collectionId, name) {
  if (!name) return null;
  const key = name.trim().toLowerCase();
  if (cache.has(key)) return cache.get(key);
  log(`Creating new reference item in collection ${collectionId}: "${name}"`);
  const created = await createCollectionItem(
    collectionId,
    { name: name.trim(), slug: slugify(name) },
    { isDraft: false }
  );
  cache.set(key, created.id);
  await publishCollectionItems(collectionId, [created.id]);
  return created.id;
}

// --- Map one BoatWizard record to Webflow fieldData ---
async function mapBoatToFieldData(boat, makeCache, classCache, existingSlugs) {
  const make = boat.MakeStringExact || boat.MakeString || "";
  const model = boat.ModelExact || boat.Model || "";
  const name = `${boat.ModelYear || ""} ${make} ${model}`.replace(/\s+/g, " ").trim();
  let slug = slugify(name);

  // Avoid slug collisions between unrelated boats (e.g. two boats with identical
  // year/make/model on the lot). DocumentID is the real key; slug just needs to
  // stay unique and stable per-boat.
  const existingOwner = existingSlugs.get(slug);
  if (existingOwner && existingOwner !== boat.DocumentID) {
    slug = `${slug}-${String(boat.DocumentID).slice(-5)}`;
  }
  existingSlugs.set(slug, boat.DocumentID);

  const priceNumber = parsePrice(boat.Price) || parsePrice(boat.OriginalPrice);
  const lengthOverall = boat.LengthOverall || boat.NominalLength || "";
  const lengthRounded = lengthOverall
    ? String(Math.round(parseFloat(lengthOverall)))
    : "";

  const typeOptionId = TYPE_OPTIONS[boat.BoatCategoryCode];
  if (boat.BoatCategoryCode && !typeOptionId) {
    warn(
      `Unmapped BoatCategoryCode "${boat.BoatCategoryCode}" on DocumentID ${boat.DocumentID} — leaving Type field unset. Add a matching Option in Webflow and update TYPE_OPTIONS in sync.js.`
    );
  }
  const conditionOptionId = CONDITION_OPTIONS[boat.SaleClassCode];
  if (boat.SaleClassCode && !conditionOptionId) {
    warn(
      `Unmapped SaleClassCode "${boat.SaleClassCode}" on DocumentID ${boat.DocumentID} — leaving Condition field unset.`
    );
  }

  const makeId = await getOrCreateReference(makeCache, MAKES_COLLECTION_ID, make);
  const classIds = [];
  for (const className of boat.BoatClassCode || []) {
    const id = await getOrCreateReference(classCache, CLASSES_COLLECTION_ID, className);
    if (id) classIds.push(id);
  }

  const description = Array.isArray(boat.GeneralBoatDescription)
    ? boat.GeneralBoatDescription.join("")
    : boat.GeneralBoatDescription || "";

  const additionalInfo = Array.isArray(boat.AdditionalDetailDescription)
    ? boat.AdditionalDetailDescription.join(",")
    : "";

  const fieldData = {
    name,
    slug,
    "boatwizard-documentid": String(boat.DocumentID),
    price: priceNumber ? formatPrice(priceNumber) : "",
    "price-number": priceNumber || 0,
    location: boat.BoatLocation
      ? `${boat.BoatLocation.BoatCityName || ""}, ${boat.BoatLocation.BoatStateCode || ""}`.replace(
          /^, |, $/,
          ""
        )
      : "",
    year: boat.ModelYear || null,
    lenght: lengthOverall,
    "lenght-rounded": lengthRounded,
    description,
    "additional-info": additionalInfo,
    status: boat.SalesStatus || "",
    make: makeId || null,
    classes: classIds.length ? classIds : null,
  };
  if (typeOptionId) fieldData.type = typeOptionId;
  if (conditionOptionId) fieldData.condition = conditionOptionId;

  if (POPULATE_IMAGES && Array.isArray(boat.Images) && boat.Images.length) {
    const sorted = [...boat.Images].sort(
      (a, b) => Number(a.Priority || 0) - Number(b.Priority || 0)
    );
    fieldData.image = { url: sorted[0].Uri };
    fieldData.images = sorted.slice(0, 25).map((img) => ({ url: img.Uri }));
  }

  return fieldData;
}

export async function runSync() {
  const startedAt = Date.now();
  const summary = { created: 0, updated: 0, archived: 0, skipped: 0, errors: 0 };
  log("Sync started");

  try {
    const [feed, existingItems, makeCache, classCache] = await Promise.all([
      fetchFeed(),
      listAllCollectionItems(FEATURED_COLLECTION_ID),
      buildReferenceCache(MAKES_COLLECTION_ID),
      buildReferenceCache(CLASSES_COLLECTION_ID),
    ]);

    log(`Fetched ${feed.length} boats from feed, ${existingItems.length} existing CMS items`);

    // Index existing CMS items by DocumentID (only items this sync manages)
    const byDocId = new Map();
    const existingSlugs = new Map();
    for (const item of existingItems) {
      const docId = item.fieldData?.["boatwizard-documentid"];
      if (item.fieldData?.slug) {
        existingSlugs.set(item.fieldData.slug, docId || `__manual__${item.id}`);
      }
      if (docId) byDocId.set(String(docId), item);
    }

    // Live items with no DocumentID (created by hand or by another tool), by slug.
    // The sync adopts a matching one instead of creating a duplicate.
    const unlinked = new Map(
      existingItems
        .filter((i) => !i.isArchived && !i.fieldData?.["boatwizard-documentid"])
        .map((i) => [i.fieldData?.slug, i])
    );

    const feedDocIds = new Set(feed.map((b) => String(b.DocumentID)));
    const toPublish = [];

    for (const boat of feed) {
      const docId = String(boat.DocumentID);
      try {
        let existing = byDocId.get(docId);
        if (!existing && boat.SalesStatus !== "Sold") {
          const make = boat.MakeStringExact || boat.MakeString || "";
          const model = boat.ModelExact || boat.Model || "";
          const key = slugify(`${boat.ModelYear || ""} ${make} ${model}`);
          existing = unlinked.get(key);
          if (existing) {
            unlinked.delete(key);
            existingSlugs.set(key, boat.DocumentID);
            log(`Linking existing item "${key}" to DocumentID ${docId}`);
          }
        }
        const fieldData = await mapBoatToFieldData(boat, makeCache, classCache, existingSlugs);
        // Keep the URL of an existing page stable; the site links to it.
        if (existing) delete fieldData.slug;
        const isSold = HIDE_SOLD && boat.SalesStatus === "Sold";

        if (existing) {
          await updateCollectionItem(FEATURED_COLLECTION_ID, existing.id, fieldData, {
            isDraft: isSold ? true : false,
            isArchived: isSold,
          });
          summary.updated++;
          if (!isSold) toPublish.push(existing.id);
          else {
            // Archiving only changes the staged item; this takes the live page down now.
            if (existing.lastPublished) await unpublishLiveItem(FEATURED_COLLECTION_ID, existing.id);
            summary.archived++;
            log(`Archived (sold): ${fieldData.name} [${docId}]`);
          }
        } else if (!isSold) {
          const created = await createCollectionItem(FEATURED_COLLECTION_ID, fieldData, {
            isDraft: false,
          });
          summary.created++;
          toPublish.push(created.id);
          log(`Created: ${fieldData.name} [${docId}]`);
        } else {
          summary.skipped++;
        }
        await wait(200); // gentle pacing between boats
      } catch (e) {
        summary.errors++;
        err(`Failed processing DocumentID ${docId} ("${boat.BoatName || ""}"):`, e.message);
      }
    }

    // Boats that vanished from the feed entirely (deleted/expired in BoatWizard)
    for (const [docId, item] of byDocId.entries()) {
      if (!feedDocIds.has(docId)) {
        try {
          await updateCollectionItem(
            FEATURED_COLLECTION_ID,
            item.id,
            {},
            { isDraft: true, isArchived: true }
          );
          if (item.lastPublished) await unpublishLiveItem(FEATURED_COLLECTION_ID, item.id);
          summary.archived++;
          log(`Archived (removed from feed): ${item.fieldData?.name} [${docId}]`);
        } catch (e) {
          summary.errors++;
          err(`Failed archiving removed DocumentID ${docId}:`, e.message);
        }
      }
    }

    if (toPublish.length) {
      log(`Publishing ${toPublish.length} items...`);
      await publishCollectionItems(FEATURED_COLLECTION_ID, toPublish);
    }

    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
    log(`Sync complete in ${seconds}s`, summary);
    return summary;
  } catch (e) {
    err("Sync run failed entirely:", e);
    throw e;
  }
}
