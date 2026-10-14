// Storage: Neon Postgres (DATABASE_URL) or Upstash Redis (KV_REST_API_*) in production,
// a local JSON file in development and tests. The whole list is stored as one JSON document.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const KEY = "job-tracker:applications";

function redisConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}
const pgUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL || null;

async function redis(cmd) {
  const { url, token } = redisConfig();
  const r = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(`Redis error: ${j.error || r.status}`);
  return j.result;
}

// Tests replace this with a fake; production uses Neon's HTTP driver.
let sqlFactory = async (url) => (await import("@neondatabase/serverless")).neon(url);
export function _setSqlFactory(f) { sqlFactory = f; }
let sqlPromise = null, tableReady = null;
async function pg() {
  sqlPromise ??= sqlFactory(pgUrl());
  const sql = await sqlPromise;
  tableReady ??= sql`CREATE TABLE IF NOT EXISTS kv (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`;
  await tableReady;
  return sql;
}

const localFile = () => process.env.TRACKER_DB_FILE || join(ROOT, "data", "local-db.json");

async function loadSeed() {
  // A JS module (not a .json file read at runtime) so Vercel bundles it with the function.
  return structuredClone((await import("../data/seed.js")).default);
}

export function backend() {
  return pgUrl() ? "postgres" : redisConfig() ? "redis" : "file";
}

export async function getAll() {
  const b = backend();
  if (b === "file" && process.env.VERCEL) {
    throw new Error("Database not connected. In Vercel, open Storage, connect Neon Postgres to this project, then redeploy.");
  }
  let raw = null;
  if (b === "postgres") {
    const rows = await (await pg())`SELECT value FROM kv WHERE key = ${KEY}`;
    raw = rows[0]?.value ?? null;
  } else if (b === "redis") raw = await redis(["GET", KEY]);
  else raw = await readFile(localFile(), "utf8").catch(() => null);
  if (raw) return JSON.parse(raw);
  // First run: start from the seed so the tracker is never empty.
  const seed = await loadSeed();
  await saveAll(seed);
  return seed;
}

export async function saveAll(apps) {
  const json = JSON.stringify(apps);
  const b = backend();
  if (b === "postgres") {
    await (await pg())`INSERT INTO kv (key, value) VALUES (${KEY}, ${json})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    return;
  }
  if (b === "redis") {
    await redis(["SET", KEY, json]);
    return;
  }
  await mkdir(dirname(localFile()), { recursive: true });
  await writeFile(localFile(), json);
}
