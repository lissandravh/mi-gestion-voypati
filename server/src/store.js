import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data");
const file = path.join(root, "gestion.json");
const empty = { manualTransport: [], referrals: [], marketManual: [], syncedTransport: [], syncedMarket: [], products: [] };

function ensure() {
  fs.mkdirSync(root, { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(empty, null, 2), "utf8");
}

export function readStore() {
  ensure();
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  return Object.fromEntries(Object.entries(empty).map(([key, fallback]) => [
    key, Array.isArray(saved[key]) ? saved[key] : fallback
  ]));
}

export function writeStore(data) {
  ensure();
  const temp = file + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, file);
}
