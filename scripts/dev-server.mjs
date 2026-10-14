// Local server that behaves like Vercel: serves public/ and runs api/applications.js.
// Usage: APP_TOKEN=dev node scripts/dev-server.mjs   (data goes to data/local-db.json)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import handler from "../api/applications.js";
import ingest from "../api/ingest.js";
import summary from "../api/summary.js";

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };

export function start(port = Number(process.env.PORT) || 3000) {
  const server = createServer(async (req, res) => {
    // Minimal shim of Vercel's Node helpers.
    res.status = (c) => { res.statusCode = c; return res; };
    res.json = (o) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(o)); };
    const api = req.url.startsWith("/api/applications") ? handler : req.url.startsWith("/api/ingest") ? ingest : req.url.startsWith("/api/summary") ? summary : null;
    if (api) {
      let raw = "";
      for await (const c of req) raw += c;
      req.body = raw || undefined;
      return api(req, res);
    }
    const path = req.url === "/" ? "/index.html" : req.url.split("?")[0];
    try {
      const file = await readFile(join(PUBLIC, path));
      res.setHeader("Content-Type", TYPES[extname(path)] || "application/octet-stream");
      res.end(file);
    } catch {
      res.statusCode = 404; res.end("not found");
    }
  });
  return new Promise((r) => server.listen(port, () => r(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await start();
  console.log(`Tracker running at http://localhost:${s.address().port}`);
}
