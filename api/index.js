import app from "../server/src/index.js";

export default function handler(req, res) {
  const rawPath = req.query?.path;
  const apiPath = Array.isArray(rawPath) ? rawPath.join("/") : String(rawPath || "");
  const incoming = new URL(req.url, "https://vercel.internal");
  incoming.searchParams.delete("path");
  const query = incoming.searchParams.toString();
  req.url = "/api/" + apiPath.replace(/^\/+/, "") + (query ? "?" + query : "");
  return app(req, res);
}
