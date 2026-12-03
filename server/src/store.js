import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { get, put } from "@vercel/blob";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data");
const file = path.join(root, "gestion.json");
const blobPath = process.env.BLOB_DATA_PATH || "private/mi-gestion-voypati/gestion.json";
const empty = { manualTransport: [], referrals: [], marketManual: [], syncedTransport: [], syncedMarket: [], products: [] };
let cache = null;
let queue = Promise.resolve();

const normalize = data => Object.fromEntries(Object.entries(empty).map(([key, fallback]) => [key, Array.isArray(data?.[key]) ? data[key] : fallback]));

export async function initializeStore() {
  if (cache) return cache;
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const blob = await get(blobPath, { access: "private", useCache: false });
    cache = blob ? normalize(JSON.parse(await new Response(blob.stream).text())) : normalize({});
    if (!blob) await persist(cache);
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
