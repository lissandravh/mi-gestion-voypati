import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { initializeStore, readStore, writeStore } from "./store.js";

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, "../../.env") });
const app = express();
app.set("trust proxy", 1);
const sessions = new AsyncLocalStorage();
app.use(helmet());
app.use(cors({ origin(origin, callback) { if (!origin || origin === "http://localhost:5173" || /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) || /^https:\/\/(?:[a-z0-9-]+--)?[a-z0-9-]+\.netlify\.app$/i.test(origin) || origin === process.env.URL) return callback(null, true); return callback(new Error("Origen no autorizado.")); }, credentials: true }));
app.use(express.json({ limit: "1mb" }));
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 10 }));

const COOKIE = "voypati_session";
function key() {
  const secret = process.env.APP_SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("Configura APP_SESSION_SECRET con al menos 32 caracteres.");
  return crypto.createHash("sha256").update(secret).digest();
}
function encryptSession(data) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(v => v.toString("base64url")).join(".");
}
function decryptSession(value) {
  try {
    const parts = String(value || "").split(".");
    const iv = Buffer.from(parts[0], "base64url"), tag = Buffer.from(parts[1], "base64url"), body = Buffer.from(parts[2], "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key(), iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8"));
  } catch { return null; }
}
function cookies(header = "") {
  return Object.fromEntries(header.split(";").map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf("="); return [v.slice(0, i), decodeURIComponent(v.slice(i + 1))];
  }));
}
const cookieFlags = "Path=/; HttpOnly; " + (process.env.NODE_ENV === "production" ? "Secure; " : "") + "SameSite=Lax; Max-Age=43200";
let requestQueue = Promise.resolve();
app.use(async (_req, res, next) => {
  const previous = requestQueue;
  let release;
  requestQueue = new Promise(resolve => { release = resolve; });
  await previous;
  let released = false;
  const unlock = () => { if (!released) { released = true; release(); } };
  res.once("finish", unlock);
  res.once("close", unlock);
  try { await initializeStore(); next(); }
  catch (e) { unlock(); next(e); }
});
app.use((req, _res, next) => sessions.run(decryptSession(cookies(req.headers.cookie)[COOKIE]), next));

const id = () => crypto.randomUUID();
const str = v => String(v ?? "").trim();
const num = v => Number.isFinite(Number(v)) ? Number(v) : 0;

// Cada cuenta de Voypati tiene un espacio de datos independiente.
// Los datos históricos existentes se asignan a la cuenta original 55133787.
function currentAccountKey() {
  const username = str(sessions.getStore()?.user?.username);
  if (!username) throw new Error("La sesión de Voypati no devolvió el nombre de usuario.");
  return username.toLowerCase();
}
function accountStore() {
  const root = readStore();
  root.accounts ||= {};
  const legacyKeys = ["manualTransport", "referrals", "marketManual", "syncedTransport", "syncedMarket", "products"];
  const hasLegacy = legacyKeys.some(k => Array.isArray(root[k]) && root[k].length);
  if (!Object.keys(root.accounts).length && hasLegacy) {
    root.accounts["55133787"] = Object.fromEntries(legacyKeys.map(k => [k, root[k] || []]));
    for (const k of legacyKeys) root[k] = [];
  }
  const key = currentAccountKey();
  if (!root.accounts[key]) root.accounts[key] = { manualTransport: [], referrals: [], marketManual: [], syncedTransport: [], syncedMarket: [], products: [] };
  return root.accounts[key];
}
async function persistAccount(account) {
  const root = readStore();
  root.accounts ||= {};
  root.accounts[currentAccountKey()] = account;
  await writeStore(root);
}
const fail = (res, e, status = 500) => res.status(status).json({ error: e?.message || String(e) });

async function voyFetch(url) {
  const session = sessions.getStore();
  if (!session?.access) throw new Error("Inicia sesión en Voypati primero.");
  const r = await fetch(url, { headers: { accept: "application/json", Authorization: `Bearer ${session.access}` } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.message || `Voypati respondió ${r.status}`);
  return data;
}
function rowsOf(data) {
  if (Array.isArray(data)) return data;
  for (const k of ["results", "items", "products", "orders"]) if (Array.isArray(data?.[k])) return data[k];
  if (data?.data && data.data !== data) return rowsOf(data.data);
  if (data?.result && data.result !== data) return rowsOf(data.result);
  return [];
}
function proxyUrl(base, target, params = {}) {
  const u = new URL(base); u.searchParams.set("target", target);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, String(v));
  return u.toString();
}
const norm = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
function isCancelled(item) {
  const raw = item?.status;
  const status = typeof raw === "object" ? (raw?.name ?? raw?.value ?? raw?.label ?? "") : raw;
  return /^(cancelad[oa]s?|cancell?ed|anulad[oa]s?)$/.test(norm(status));
}
function calcCommission(order, products) {
  const lines = ["items", "order_items", "products", "details", "lines", "order_details"].map(k => order?.[k]).find(Array.isArray) || [];
  if (!lines.length) return { commission: null, commissionStatus: "Pendiente: detalle de productos no disponible", commissionItems: [] };
  let total = 0, found = 0;
  const commissionItems = lines.map(line => {
    const nested = line.product && typeof line.product === "object" ? line.product : {};
    const pid = line.variant_id ?? line.variant?.id ?? line.product_variant_id ?? line.product_id ?? line.productId ?? line.provider_variant_id ?? nested.id ?? line.id_product;
    const name = line.product_name ?? line.name ?? line.title ?? nested.name ?? nested.title;
    const sku = line.sku ?? line.product_sku ?? nested.sku;
    const p = products.find(x => pid != null && (String(x.id) === String(pid) || String(x.product_id) === String(pid) || String(x.provider_variant_id) === String(pid)))
      || products.find(x => sku && x.sku && norm(x.sku) === norm(sku))
      || products.find(x => name && norm(x.name) === norm(name));
    const quantity = Math.max(1, num(line.quantity ?? line.qty ?? line.amount_units ?? 1));
    const per = p?.commission == null || p.commission === "" ? null : num(p.commission);
    if (per !== null) { total += per * quantity; found++; }
    return { name: name || p?.name || "Producto sin identificar", sku: line.sku || p?.sku || "", quantity,
      commissionPerUnit: per, commissionTotal: per === null ? null : per * quantity, matched: per !== null };
  });
  return { commission: found === lines.length ? total : null,
    commissionStatus: found === lines.length ? "Calculada por producto" : `Pendiente: ${found} de ${lines.length} productos identificados`,
    commissionItems };
}
async function fetchProducts(url) {
  const first = new URL(url), size = Math.max(1, Number(first.searchParams.get("page_size") || 100));
  let page = Math.max(1, Number(first.searchParams.get("page") || 1)), all = [];
  for (let i = 0; i < 200; i++, page++) {
    const u = new URL(first); u.searchParams.set("page", String(page));
    const data = await voyFetch(u.toString()), rows = rowsOf(data); all.push(...rows);
    const count = Number(data?.count ?? data?.pagination?.count ?? data?.meta?.count);
    if (!rows.length || rows.length < size || (count > 0 && all.length >= count)) break;
  }
  return all;
}
async function fetchOrders(url) {
  const first = new URL(url); let current = url, all = [], seen = new Set(), pages = 0, complete = false;
  for (; pages < 200; pages++) {
    const data = await voyFetch(current), rows = rowsOf(data); all.push(...rows);
    const cursor = data?.next_cursor ?? data?.nextCursor ?? data?.pagination?.next_cursor ?? data?.pagination?.nextCursor ?? data?.meta?.next_cursor ?? data?.cursor_next ?? data?.next;
    const state = data?.cursor ?? data?.pagination?.cursor ?? data?.meta?.cursor;
    if (state?.done === true || data?.has_more === false || data?.hasMore === false) { complete = true; pages++; break; }
    if (!cursor || seen.has(String(cursor))) {
      complete = rows.length < Math.max(1, Number(first.searchParams.get("limit") || 20));
      pages++; break;
    }
    seen.add(String(cursor));
    if (typeof cursor === "string" && /^https?:\/\//i.test(cursor)) current = cursor;
    else { const u = new URL(first); u.searchParams.set("cursor", typeof cursor === "object" ? JSON.stringify(cursor) : cursor); current = u.toString(); }
  }
  return { rows: all, pages, paginationComplete: complete };
}
async function orderDetail(order, base) {
  const oid = order.id ?? order.uuid; if (!oid) return order;
  const d = await voyFetch(proxyUrl(base, "orders_detail", { id: oid }));
  let item = d?.order ?? d?.data?.order ?? d?.data?.results ?? d?.data ?? d?.result ?? d?.results ?? d;
  if (Array.isArray(item)) item = item[0] || {};
  return { ...order, ...(item && typeof item === "object" ? item : {}) };
}

app.get("/api/health", (_q, r) => r.json({ ok: true, voypatiConnected: Boolean(sessions.getStore()?.access) }));
app.get("/api/config/status", (_q, r) => r.json({
  envLoadedFromProjectRoot: true, transportUrlConfigured: Boolean(process.env.VOYPATI_TRANSPORT_URL),
  productsUrlConfigured: Boolean(process.env.VOYPATI_PRODUCTS_URL), marketOrdersUrlConfigured: Boolean(process.env.VOYPATI_MARKET_ORDERS_URL),
  csrfTokenConfigured: Boolean(process.env.VOYPATI_CSRF_TOKEN), voySessionActive: Boolean(sessions.getStore()?.access)
}));
app.post("/api/auth/login", async (req, res) => {
  try {
    const username = str(req.body?.username), password = String(req.body?.password ?? "");
    if (!username || !password) return res.status(400).json({ error: "Introduce usuario y contraseña." });
    const upstream = await fetch("https://api.7casa.com/api/v1/auth/", { method: "POST",
      headers: { accept: "*/*", "content-type": "application/json", ...(process.env.VOYPATI_CSRF_TOKEN ? { "X-CSRFTOKEN": process.env.VOYPATI_CSRF_TOKEN } : {}) },
      body: JSON.stringify({ username, password }) });
    const d = await upstream.json().catch(() => ({}));
    if (!upstream.ok || !d.access) { const reason = d.message || d.detail || d.error || d.details?.detail || d.details?.message || `Respuesta HTTP ${upstream.status}`; return res.status(401).json({ error: `Voypati: ${reason}` }); }
    const session = { access: d.access, refresh: d.refresh || null, user: { first_name: d.user?.first_name, last_name: d.user?.last_name, username: d.user?.username }, client: { range: d.client?.range ? { name: d.client.range.name } : null } };
    res.setHeader("Set-Cookie", COOKIE + "=" + encodeURIComponent(encryptSession(session)) + "; " + cookieFlags);
    res.json({ connected: true, user: { first_name: d.user?.first_name, last_name: d.user?.last_name, username: d.user?.username }, range: d.client?.range?.name || null });
  } catch (e) { fail(res, e, 502); }
});
app.get("/api/auth/session", (_q, r) => { const v=sessions.getStore(); r.json({ connected:Boolean(v?.access), user:v?.user || null }); });
app.post("/api/auth/logout", (_q, r) => { r.setHeader("Set-Cookie", COOKIE + "=; Path=/; HttpOnly; " + (process.env.NODE_ENV === "production" ? "Secure; " : "") + "SameSite=Lax; Max-Age=0"); r.json({ ok: true }); });
app.use("/api", (q, r, next) => { const open=["/health","/config/status","/auth/login","/auth/session","/auth/logout"].includes(q.path); if(open) return next(); if(!sessions.getStore()?.access) return r.status(401).json({error:"Inicia sesión en Voypati para acceder a la gestión."}); next(); });

app.get("/api/summary", (_q, r) => {
  const s = accountStore(), transport = [...s.syncedTransport, ...s.manualTransport], market = [...s.syncedMarket, ...s.marketManual];
  const activeTransport = transport.filter(x => !isCancelled(x));
  const total = activeTransport.reduce((a, x) => a + num(x.price), 0);
  r.json({ transportCount: activeTransport.length, transportTotal: total, transportFivePercent: total * .05,
    marketCount: market.filter(x => !isCancelled(x)).length, marketCommission: market.filter(x => !isCancelled(x)).reduce((a, x) => a + num(x.commission), 0),
    referralCommission: s.referrals.reduce((a, x) => a + num(x.commission), 0), connected: Boolean(sessions.getStore()?.access) });
});
app.get("/api/transport", (_q, r) => { const s = accountStore(); r.json([...s.syncedTransport, ...s.manualTransport].filter(x => !isCancelled(x)).sort((a,b) => String(b.date).localeCompare(String(a.date)))); });
app.post("/api/transport/manual", async (q, r) => {
  const { date, type, reference, price, description } = q.body || {};
  if (!date || !type || price === "" || price == null || !Number.isFinite(Number(price)) || Number(price) < 0) return r.status(400).json({ error: "Fecha, tipo y precio válido son obligatorios." });
  const s = accountStore(), item = { id: id(), source: "manual", date, type: str(type), reference: str(reference), price: num(price), description: str(description), createdAt: new Date().toISOString() };
  s.manualTransport.push(item); await persistAccount(s); r.status(201).json(item);
});
app.delete("/api/transport/manual/:id", async (q, r) => { const s=accountStore(), n=s.manualTransport.length; s.manualTransport=s.manualTransport.filter(x=>x.id!==q.params.id); await persistAccount(s); r.json({deleted:n!==s.manualTransport.length}); });
app.get("/api/referrals", (_q, r) => { const items = accountStore().referrals.slice().sort((a, b) => String(b.date).localeCompare(String(a.date))); r.json(items); });
app.post("/api/referrals", async (q,r) => {
  const {date,referralName,orderNumber,description,commission,status}=q.body||{};
  if(!date||!str(referralName)||!str(orderNumber)||commission===""||commission==null||num(commission)<0) return r.status(400).json({error:"Completa referido, orden, fecha y comisión."});
  const s=accountStore(), item={id:id(),date,referralName:str(referralName),orderNumber:str(orderNumber),description:str(description),commission:num(commission),status:str(status)||"Acreditada",createdAt:new Date().toISOString()};
  s.referrals.push(item);await persistAccount(s);r.status(201).json(item);
});
app.delete("/api/referrals/:id",async(q,r)=>{const s=accountStore(),n=s.referrals.length;s.referrals=s.referrals.filter(x=>x.id!==q.params.id);await persistAccount(s);r.json({deleted:n!==s.referrals.length});});
app.get("/api/market",(_q,r)=>{const s=accountStore();r.json({orders:s.syncedMarket.filter(x=>!isCancelled(x)),manual:s.marketManual});});
app.post("/api/market/manual-commission",async(q,r)=>{
  const {date,orderNumber,description,commission,kind}=q.body||{};
  if(!date||!str(orderNumber)||commission===""||commission==null||num(commission)<0)return r.status(400).json({error:"Fecha, número de orden y comisión son obligatorios."});
  const s=accountStore(),item={id:id(),date,orderNumber:str(orderNumber),description:str(description),commission:num(commission),kind:str(kind)||"Propia",createdAt:new Date().toISOString()};
  s.marketManual.push(item);await persistAccount(s);r.status(201).json(item);
});
app.delete("/api/market/manual-commission/:id",async(q,r)=>{const s=accountStore(),n=s.marketManual.length;s.marketManual=s.marketManual.filter(x=>x.id!==q.params.id);await persistAccount(s);r.json({deleted:n!==s.marketManual.length});});

app.post("/api/sync/transport",async(q,r)=>{
  try{
    const base=process.env.VOYPATI_TRANSPORT_URL;
    if(!base)return r.status(501).json({error:"Configura VOYPATI_TRANSPORT_URL."});
    const page=Math.max(1,Number(q.body?.page)||1);
    const first=new URL(base);
    // Evita pedir miles de viajes en una sola respuesta; Vercel tiene un límite de ejecución.
    const pageSize=100;
    first.searchParams.set("page_size",String(pageSize));
    first.searchParams.set("page",String(page));
    const payload=await voyFetch(first.toString()),items=rowsOf(payload);
    const next=payload?.next??payload?.pagination?.next??payload?.meta?.next;
    const count=Number(payload?.count??payload?.pagination?.count??payload?.meta?.count);
    let nextPage=null;
    if(next){
      if(typeof next==="string"&&/^https?:\/\//i.test(next)){
        try{const nextUrl=new URL(next);nextPage=Number(nextUrl.searchParams.get("page"))||page+1;}
        catch{nextPage=page+1;}
      }else nextPage=page+1;
    }else if(Number.isFinite(count)&&count>page*pageSize) nextPage=page+1;
    else if(items.length>=pageSize) nextPage=page+1;
    const store=accountStore();let added=0,updated=0;
    for(const x of items){
      const externalId=x.id??x.uuid??x.tracking_code??x.tracking_number;if(externalId==null)continue;
      const record={externalId,source:"voypati",date:x.scheduled_date||x.created_at||x.date,reference:x.tracking_code||x.tracking_number||x.order_number||externalId,
        type:x.shipment_type||x.service_type||"Transporte",status:typeof x.status==="object"?(x.status?.name||x.status?.value||"Sin estado"):(x.status||"Sin estado"),
        price:num(x.pricing?.original_price??x.original_price??x.price),currency:x.pricing?.currency||x.currency||"CUP",origin:x.origin||"",destination:x.destination||""};
      const existing=store.syncedTransport.find(v=>String(v.externalId)===String(externalId));
      if(existing){Object.assign(existing,record);updated++;}else{store.syncedTransport.push({id:id(),...record});added++;}
    }
    await persistAccount(store);
    r.json({received:items.length,pages:1,page,added,updated,nextPage,done:nextPage==null});
  }catch(e){fail(r,e,502);}
});
app.post("/api/sync/market-orders",async(q,r)=>{
  const ordersUrl=process.env.VOYPATI_MARKET_ORDERS_URL,productsUrl=process.env.VOYPATI_PRODUCTS_URL;
  if(!ordersUrl)return r.status(501).json({error:"Falta configurar VOYPATI_MARKET_ORDERS_URL."});
  if(!productsUrl)return r.status(501).json({error:"Falta configurar VOYPATI_PRODUCTS_URL como referencia interna de comisiones."});
  try{
    const s=accountStore();
    const page=Math.max(1,Number(q.body?.page)||1);
    const cursor=q.body?.cursor;
    const requestUrl=new URL(ordersUrl);
    requestUrl.searchParams.set("limit","10");
    if(cursor){
      if(typeof cursor==="string"&&/^https?:\/\//i.test(cursor)) requestUrl.href=cursor;
      else requestUrl.searchParams.set("cursor",typeof cursor==="object"?JSON.stringify(cursor):String(cursor));
    } else requestUrl.searchParams.set("page",String(page));
    const payload=await voyFetch(requestUrl.toString());
    const orders=rowsOf(payload);
    const nextCursor=payload?.next_cursor??payload?.nextCursor??payload?.pagination?.next_cursor??payload?.pagination?.nextCursor??payload?.meta?.next_cursor??payload?.cursor_next??payload?.next??null;
    const products=s.products?.length?s.products:await (async()=> {
      const raw=await fetchProducts(productsUrl);
      return raw.flatMap(p=>{
        const vs=Array.isArray(p.variants)?p.variants:[];
        if(vs.length)return vs.map(v=>({id:v.id,product_id:p.id,provider_variant_id:v.id,sku:v.sku||p.sku||"",name:v.name||p.name||p.title||p.product_name||"",commission:(v.commission??p.commission)==null||(v.commission??p.commission)===""?null:num(v.commission??p.commission)}));
        return [{id:p.id,product_id:p.id,provider_variant_id:p.provider_variant_id,sku:p.sku,name:p.name||p.title||p.product_name||"",commission:p.commission==null||p.commission===""?null:num(p.commission)}];
      });
    })();
    let added=0,updated=0,pending=0,detailsFetched=0,detailsFailed=0;
    let i=0;const detailed=new Array(orders.length);
    await Promise.all(Array.from({length:Math.min(5,orders.length)},async()=>{while(i<orders.length){const j=i++;try{detailed[j]=await orderDetail(orders[j],ordersUrl);detailsFetched++;}catch{detailed[j]=orders[j];detailsFailed++;}}}));
    for(const order of detailed){
      const externalId=order.id??order.uuid??order.number;if(externalId==null)continue;
      const old=s.syncedMarket.find(x=>String(x.externalId)===String(externalId));
      if(isCancelled(order)){
        if(old) s.syncedMarket=s.syncedMarket.filter(x=>String(x.externalId)!==String(externalId));
        continue;
      }
      const calc=calcCommission(order,products);if(calc.commission==null)pending++;
      const record={externalId,source:"voypati",date:order.created_at||order.date,orderNumber:order.number||order.order_number||String(externalId),
        status:typeof order.status==="object"?(order.status?.name||"Sin estado"):(order.status||"Sin estado"),
        total:num(order.pricing?.total??order.total),currency:order.pricing?.currency||order.currency||"USD",
        commission:calc.commission,commissionStatus:calc.commissionStatus,commissionItems:calc.commissionItems};
      if(old) { Object.assign(old,record); updated++; } else { s.syncedMarket.push({id:id(),...record}); added++; }
    }
    s.products=products;
    await persistAccount(s);
    const cursorValue=nextCursor && (typeof nextCursor==="object"?JSON.stringify(nextCursor):String(nextCursor));
    const nextPage=cursorValue ? page+1 : (orders.length===10?page+1:null);
    r.json({received:orders.length,pages:1,page,nextPage,nextCursor:cursorValue,added,updated,detailsFetched,detailsFailed,productsReferenced:products.length,pendingCommission:pending,
      paginationComplete:!cursorValue&&orders.length<10,note:"Sincronización por bloques; vuelve a consultar la siguiente página para continuar."});
  }catch(e){fail(r,e,502);}
});
app.get("/api/reports/transport",(q,r)=>{
  const start=str(q.query.start),end=str(q.query.end);if(!start||!end)return r.status(400).json({error:"Indica start y end en formato YYYY-MM-DD."});
  const s=accountStore(),rows=[...s.syncedTransport,...s.manualTransport].filter(x=>!isCancelled(x)&&String(x.date).slice(0,10)>=start&&String(x.date).slice(0,10)<=end).sort((a,b)=>{const as=String(a.status||"").toLowerCase().includes("schedul"),bs=String(b.status||"").toLowerCase().includes("schedul");return Number(as)-Number(bs)||String(a.date).localeCompare(String(b.date));});
  const total=rows.reduce((a,x)=>a+num(x.price),0);r.json({start,end,rows,total,fivePercent:total*.05,currency:"CUP"});
});

// Health check para el balanceador de Northflank.
app.get("/api/health", (_req, res) => {
  res.status(200).json({ ok: true, service: "mi-gestion-voypati" });
});

// Northflank: sirve el frontend compilado desde el mismo origen que la API.
const clientDist = path.resolve(here, "../../client/dist");
app.use(express.static(clientDist));
app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api/")) return next();
  res.sendFile(path.join(clientDist, "index.html"), error => {
    if (error) next(error);
  });
});

if (process.env.NETLIFY !== "true" && process.env.VERCEL !== "1") {
  const port = Number(process.env.PORT || 4000);
  app.listen(port, () => console.log(`API lista en http://localhost:${port}`));
}

export default app;
