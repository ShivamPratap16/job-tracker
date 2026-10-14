#!/usr/bin/env node
// Command-line access to the tracker, used by Claude (or you) to make changes.
//   node scripts/tracker.mjs list [status]
//   node scripts/tracker.mjs get <id>
//   node scripts/tracker.mjs set <id> status=interview "notes=Round 1 on 20 Oct, 11am"
//   node scripts/tracker.mjs add company="Acme" email=hr@acme.com city=Pune
//   node scripts/tracker.mjs bulk changes.json      ({"updates":[{"id":"...","status":"..."}]})
//   node scripts/tracker.mjs ingest emails.json     ({"emails":[{id, threadId, from, subject, date, body}]})
//   node scripts/tracker.mjs leads                  (shared posts waiting to be processed)
//   node scripts/tracker.mjs queue emails.json      ([{company, email, city, subject, draft}] -> "To send" with Gmail button)
// Reads TRACKER_URL and TRACKER_TOKEN from the environment or from .env.local.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const envFile = join(dirname(fileURLToPath(import.meta.url)), "..", ".env.local");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const BASE = (process.env.TRACKER_URL || "http://localhost:3000").replace(/\/$/, "");
const TOKEN = process.env.TRACKER_TOKEN;
if (!TOKEN) { console.error("Set TRACKER_TOKEN (same value as APP_TOKEN in Vercel)."); process.exit(1); }

async function call(method, qs = "", body, path = "/api/applications") {
  const r = await fetch(`${BASE}${path}${qs}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", "X-Source": "agent" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) { console.error(`Error ${r.status}: ${j.error}`); process.exit(1); }
  return j;
}
const kv = (args) => Object.fromEntries(args.map((a) => { const i = a.indexOf("="); return [a.slice(0, i), a.slice(i + 1)]; }));
const line = (a) => `${a.id.padEnd(28)} ${a.status.padEnd(10)} ${(a.sentAt || "").padEnd(10)} ${a.followUpDue ? "follow-up " + a.followUpDue : ""}`;

const [cmd, ...args] = process.argv.slice(2);
if (cmd === "list") {
  const { applications } = await call("GET");
  applications.filter((a) => !args[0] || a.status === args[0]).forEach((a) => console.log(line(a)));
} else if (cmd === "get") {
  const { applications } = await call("GET");
  console.log(JSON.stringify(applications.find((a) => a.id === args[0]) || null, null, 2));
} else if (cmd === "set") {
  const { updated } = await call("PATCH", `?id=${encodeURIComponent(args[0])}`, kv(args.slice(1)));
  console.log("updated:", line(updated[0]));
} else if (cmd === "add") {
  const { created } = await call("POST", "", kv(args));
  console.log("added:", line(created[0]));
} else if (cmd === "bulk") {
  const { updated } = await call("PATCH", "", JSON.parse(readFileSync(args[0], "utf8")));
  updated.forEach((a) => console.log("updated:", line(a)));
} else if (cmd === "ingest") {
  console.log(JSON.stringify(await call("POST", "", JSON.parse(readFileSync(args[0], "utf8")), "/api/ingest"), null, 2));
} else if (cmd === "queue") {
  // Add written emails to the "To send" queue. Never touches companies already contacted.
  const items = JSON.parse(readFileSync(args[0], "utf8"));
  const { applications } = await call("GET");
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const updates = [], create = [], skipped = [];
  for (const it of items) {
    const m = applications.find((a) => (it.email && a.email && a.email.toLowerCase() === it.email.toLowerCase()) || norm(a.company) === norm(it.company));
    if (m && !["to_send", "lead"].includes(m.status)) { skipped.push(`${it.company} (already ${m.status})`); continue; }
    const fields = Object.fromEntries(["company", "email", "city", "role", "subject", "draft", "link", "source", "batch", "phone"].filter((k) => it[k] !== undefined).map((k) => [k, it[k]]));
    if (m) updates.push({ id: m.id, ...fields, status: "to_send" });
    else create.push({ status: "to_send", source: "Cold email", ...fields });
  }
  if (updates.length) await call("PATCH", "", { updates });
  if (create.length) await call("POST", "", { items: create });
  console.log(`queued: ${create.length} new, ${updates.length} updated` + (skipped.length ? `\nskipped (already contacted): ${skipped.join(", ")}` : ""));
} else if (cmd === "leads") {
  const { applications } = await call("GET");
  for (const a of applications.filter((x) => x.status === "lead")) {
    console.log(`
${a.id} | ${a.company} | ${a.source} | ${a.sourceUrl || ""}${a.email ? " | " + a.email : ""}
  ${(a.post || "").slice(0, 400)}`);
  }
} else {
  console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 11).join("\n"));
}
