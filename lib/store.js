// Storage: Neon Postgres (DATABASE_URL) or Upstash Redis (KV_REST_API_*) in production,
// a local JSON file in development and tests. The whole list is stored as one JSON document.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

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

// Generic JSON documents by key (applications list, sync metadata).
async function readRaw(key) {
  const b = backend();
  if (b === "file" && process.env.VERCEL) {
    throw new Error("Database not connected. In Vercel, open Storage, connect Neon Postgres to this project, then redeploy.");
  }
  if (b === "postgres") {
    const rows = await (await pg())`SELECT value FROM kv WHERE key = ${key}`;
    return rows[0]?.value ?? null;
  }
  if (b === "redis") return redis(["GET", key]);
  const all = JSON.parse(await readFile(localFile(), "utf8").catch(() => "{}"));
  return all[key] ?? null;
}

async function writeRaw(key, json) {
  const b = backend();
  if (b === "postgres") {
    await (await pg())`INSERT INTO kv (key, value) VALUES (${key}, ${json})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    return;
  }
  if (b === "redis") {
    await redis(["SET", key, json]);
    return;
  }
  const all = JSON.parse(await readFile(localFile(), "utf8").catch(() => "{}"));
  all[key] = json;
  await mkdir(dirname(localFile()), { recursive: true });
  await writeFile(localFile(), JSON.stringify(all));
}

export async function getDoc(name, fallback = null) {
  const raw = await readRaw(`job-tracker:${name}`);
  return raw ? JSON.parse(raw) : fallback;
}

export async function setDoc(name, value) {
  await writeRaw(`job-tracker:${name}`, JSON.stringify(value));
}

export async function getAll() {
  const apps = await getDoc("applications");
  if (apps) return apps;
  // First run: start from the seed so the tracker is never empty.
  const seed = await loadSeed();
  await saveAll(seed);
  return seed;
}

export async function saveAll(apps) {
  await setDoc("applications", apps);
}
