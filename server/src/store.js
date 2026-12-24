import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../data");
const file = path.join(root, "gestion.json");
const gistFile = "manual-transport.json";
const accountKey = value => String(value || "").trim().toLowerCase().replace(/^\+?53(?=\d{8}$)/, "");
const empty = { manualTransport: [], referrals: [], marketManual: [], syncedTransport: [], syncedMarket: [], products: [] };
let cache = null;
let queue = Promise.resolve();
const manualRefreshState = new Map();
const MANUAL_REFRESH_TTL_MS = 60_000;
const MANUAL_REFRESH_ERROR_COOLDOWN_MS = 5 * 60_000;

const useGist = () => Boolean(process.env.GITHUB_GIST_ID && process.env.GITHUB_TOKEN);
const normalize = data => ({
  ...Object.fromEntries(Object.entries(empty).map(([key, fallback]) => [key, Array.isArray(data?.[key]) ? data[key] : fallback])),
  accounts: data?.accounts && typeof data.accounts === "object" && !Array.isArray(data.accounts) ? data.accounts : {}
});
const normalizeManualFile = data => {
  const accounts = data?.accounts && typeof data.accounts === "object" && !Array.isArray(data.accounts) ? data.accounts : {};
  return Object.fromEntries(Object.entries(accounts).map(([username, value]) => [
    accountKey(username),
    { manualTransport: Array.isArray(value?.manualTransport) ? value.manualTransport : [] }
  ]));
};

async function gistRequest(method, body) {
  const response = await fetch(`https://api.github.com/gists/${encodeURIComponent(process.env.GITHUB_GIST_ID)}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reset = Number(response.headers.get("x-ratelimit-reset"));
    const retryAfter = Number(response.headers.get("retry-after"));
    const retryAt = reset > 0 ? new Date(reset * 1000) : retryAfter > 0 ? new Date(Date.now() + retryAfter * 1000) : null;
    const waitMessage = retryAt ? ` GitHub permite reintentar después de ${retryAt.toLocaleString("es-ES")}.` : "";
    const error = new Error(`GitHub Gist respondió ${response.status}: ${payload.message || "No se pudo acceder al archivo JSON."}${waitMessage}`);
    error.status = response.status === 403 || response.status === 429 ? 503 : 502;
    throw error;
  }
  return payload;
}

async function readGistManual() {
  const gist = await gistRequest("GET");
  const raw = gist.files?.[gistFile]?.content;
  if (typeof raw !== "string") throw new Error(`El Gist no contiene el archivo ${gistFile}.`);
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error(`El archivo ${gistFile} no contiene JSON válido. Corrígelo antes de continuar.`); }
  return normalizeManualFile(parsed);
}

async function persistGistManual(data) {
  const accounts = {};
  for (const [username, account] of Object.entries(data.accounts || {})) {
    accounts[accountKey(username)] = { manualTransport: Array.isArray(account?.manualTransport) ? account.manualTransport : [] };
  }
  const content = JSON.stringify({ version: 1, accounts }, null, 2);
  await gistRequest("PATCH", { files: { [gistFile]: { content } } });
}

export async function initializeStore() {
  if (cache) return cache;
  if (useGist()) {
    const accounts = await readGistManual();
    cache = normalize({ accounts: Object.fromEntries(Object.entries(accounts).map(([username, value]) => [
      username, { ...empty, manualTransport: value.manualTransport }
    ])) });
  } else {
    try { cache = normalize(JSON.parse(await fs.readFile(file, "utf8"))); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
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

export async function refreshManualTransport(username) {
  if (!useGist() || !username) return;
  const key = accountKey(username);
  const now = Date.now();
  const state = manualRefreshState.get(key);
  if (state?.inFlight) return state.inFlight;
  if (state && now < state.nextAttemptAt) return;

  const entry = { nextAttemptAt: now + MANUAL_REFRESH_TTL_MS, inFlight: null };
  entry.inFlight = (async () => {
    try {
      const accounts = await readGistManual();
      const account = readStore().accounts[key] ||= { ...empty };
      account.manualTransport = accounts[key]?.manualTransport || [];
      entry.nextAttemptAt = Date.now() + MANUAL_REFRESH_TTL_MS;
    } catch (error) {
      // Keep serving the last in-memory copy and avoid hammering GitHub during a rate limit.
      entry.nextAttemptAt = Date.now() + MANUAL_REFRESH_ERROR_COOLDOWN_MS;
      console.warn("No se pudo actualizar transportes manuales desde Gist; se conserva la caché:", error.message);
    } finally {
      entry.inFlight = null;
    }
  })();
  manualRefreshState.set(key, entry);
  return entry.inFlight;
}

async function persist(data) {
  if (useGist()) {
    await persistGistManual(data);
    return;
  }
  await fs.mkdir(root, { recursive: true });
  const temp = file + ".tmp";
  await fs.writeFile(temp, JSON.stringify(data, null, 2));
  await fs.rename(temp, file);
}

export function writeStore(data) {
  cache = normalize(data);
  const snapshot = JSON.stringify(cache);
  // Una escritura fallida no debe dejar la cola rechazada para siempre.
  // La siguiente operación podrá intentarlo de nuevo cuando GitHub libere el límite.
  queue = queue.catch(() => {}).then(() => persist(JSON.parse(snapshot)));
  return queue;
}
