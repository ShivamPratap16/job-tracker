// Storage: Upstash Redis (REST) in production, a local JSON file in development and tests.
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

const localFile = () => process.env.TRACKER_DB_FILE || join(ROOT, "data", "local-db.json");

async function loadSeed() {
  // A JS module (not a .json file read at runtime) so Vercel bundles it with the function.
  return structuredClone((await import("../data/seed.js")).default);
}

export function backend() {
  return redisConfig() ? "redis" : "file";
}

export async function getAll() {
  if (!redisConfig() && process.env.VERCEL) {
    throw new Error("Database not connected. In Vercel, open Storage, add Upstash Redis to this project, then redeploy.");
  }
  let raw = null;
  if (redisConfig()) raw = await redis(["GET", KEY]);
  else raw = await readFile(localFile(), "utf8").catch(() => null);
  if (raw) return JSON.parse(raw);
  // First run: start from the seed so the tracker is never empty.
  const seed = await loadSeed();
  await saveAll(seed);
  return seed;
}

export async function saveAll(apps) {
  const json = JSON.stringify(apps);
  if (redisConfig()) {
    await redis(["SET", KEY, json]);
    return;
  }
  await mkdir(dirname(localFile()), { recursive: true });
  await writeFile(localFile(), json);
}
