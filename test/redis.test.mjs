// Runs the store against a fake Upstash REST endpoint to check the production code path.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const db = new Map(), seen = [];
const fake = createServer(async (req, res) => {
  let raw = ""; for await (const c of req) raw += c;
  seen.push(req.headers.authorization);
  const [cmd, key, val] = JSON.parse(raw);
  const result = cmd === "GET" ? (db.get(key) ?? null) : (db.set(key, val), "OK");
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ result }));
});
await new Promise((r) => fake.listen(0, r));
after(() => fake.close());

process.env.KV_REST_API_URL = `http://localhost:${fake.address().port}`;
process.env.KV_REST_API_TOKEN = "redis-secret";
const { getAll, saveAll, backend } = await import("../lib/store.js?redis");

test("uses Redis when the Vercel KV variables are set", async () => {
  assert.equal(backend(), "redis");
  const first = await getAll();
  assert.equal(first.length, 87);           // seeded on first read
  assert.ok(db.size === 1);                 // and written back
  await saveAll(first.slice(0, 2));
  assert.equal((await getAll()).length, 2); // reads what was saved
  assert.ok(seen.every((h) => h === "Bearer redis-secret"));
});
