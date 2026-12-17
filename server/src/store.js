import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { get, put } from "@vercel/blob";
import { getStore } from "@netlify/blobs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data");
const file = path.join(root, "gestion.json");
const blobPath = process.env.BLOB_DATA_PATH || "private/mi-gestion-voypati/gestion.json";
const empty = { manualTransport: [], referrals: [], marketManual: [], syncedTransport: [], syncedMarket: [], products: [] };
let cache = null;
let blobEtag = null;
let queue = Promise.resolve();

const normalize = data => ({ ...Object.fromEntries(Object.entries(empty).map(([key, fallback]) => [key, Array.isArray(data?.[key]) ? data[key] : fallback])), accounts: data?.accounts && typeof data.accounts === "object" && !Array.isArray(data.accounts) ? data.accounts : {} });
function mergeRows(existing, incoming, key) {
  const rows = [...existing];
  for (const item of incoming) {
    const value = item?.[key];
    const index = value == null ? -1 : rows.findIndex(row => String(row?.[key]) === String(value));
    if (index >= 0) rows[index] = { ...rows[index], ...item };
    else rows.push(item);
  }
  return rows;
}
function localBootstrap() {
  const encoded = process.env.BLOB_DATA_BOOTSTRAP_GZIP;
  if (!encoded) return null;
  try { return normalize(JSON.parse(gunzipSync(Buffer.from(encoded, "base64")).toString("utf8"))); }
  catch (error) { throw new Error("No se pudo leer la carga inicial de datos locales: " + error.message); }
}
function mergeBootstrap(existing, imported) {
  if (!imported) return existing;
  return {
    manualTransport: mergeRows(existing.manualTransport, imported.manualTransport, "id"),
    referrals: mergeRows(existing.referrals, imported.referrals, "id"),
    marketManual: mergeRows(existing.marketManual, imported.marketManual, "id"),
    syncedTransport: mergeRows(existing.syncedTransport, imported.syncedTransport, "externalId"),
    syncedMarket: mergeRows(existing.syncedMarket, imported.syncedMarket, "externalId"),
    products: mergeRows(existing.products, imported.products, "id"),
    accounts: existing.accounts || {}
  };
}

export async function initializeStore() {
  // Netlify Functions are efímeras: recargar el estado persistente en cada petición.
  if (process.env.NETLIFY === "true") {
    const store = getStore({ name: "mi-gestion-voypati-data", consistency: "strong" });
    const result = await store.getWithMetadata("gestion", { type: "json", consistency: "strong" });
    if (result?.data) {
      cache = normalize(result.data);
      blobEtag = result.etag;
    } else {
      cache = mergeBootstrap(normalize({}), localBootstrap());
      blobEtag = null;
      await persist(cache);
    }
    return cache;
  }
  if (cache) return cache;
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const blob = await get(blobPath, { access: "private", useCache: false });
    const existing = blob ? normalize(JSON.parse(await new Response(blob.stream).text())) : normalize({});
    cache = mergeBootstrap(existing, localBootstrap());
    if (!blob || process.env.BLOB_DATA_BOOTSTRAP_GZIP) await persist(cache);
  } else {
    try { cache = normalize(JSON.parse(await fs.readFile(file, "utf8"))); }
    catch (e) {
      if (e.code !== "ENOENT") throw e;
      cache = normalize({});
      await fs.mkdir(root, { recursive: true });
      await fs.writeFile(file, JSON.stringify(cache, null, 2));
    }
  }
  return cache;
}

export function readStore() {
  if (!cache) throw new Error("El almacenamiento todavía no está inicializado.");
  return cache;
}

async function persist(data) {
  if (process.env.NETLIFY === "true") {
    const store = getStore({ name: "mi-gestion-voypati-data", consistency: "strong" });
    if (blobEtag) {
      const result = await store.setJSON("gestion", data, { onlyIfMatch: blobEtag });
      blobEtag = result.etag;
    } else {
      const result = await store.setJSON("gestion", data, { onlyIfNew: true });
      blobEtag = result.etag;
    }
    return;
  }
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    await put(blobPath, JSON.stringify(data), {
      access: "private", addRandomSuffix: false, allowOverwrite: true,
      contentType: "application/json", token: process.env.BLOB_READ_WRITE_TOKEN
    });
  } else {
    await fs.mkdir(root, { recursive: true });
    const temp = file + ".tmp";
    await fs.writeFile(temp, JSON.stringify(data, null, 2));
    await fs.rename(temp, file);
  }
}

export function writeStore(data) {
  cache = normalize(data);
  const snapshot = JSON.stringify(cache);
  queue = queue.then(() => persist(JSON.parse(snapshot)));
  return queue;
}
