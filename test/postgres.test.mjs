// Runs the store against a fake tagged-template `sql` to check the Postgres code path.
import { test } from "node:test";
import assert from "node:assert/strict";

const table = new Map(), queries = [];
function fakeSql(strings, ...values) {
  const q = strings.join("?").replace(/\s+/g, " ").trim();
  queries.push(q);
  if (q.startsWith("CREATE TABLE")) return Promise.resolve([]);
  if (q.startsWith("SELECT")) return Promise.resolve(table.has(values[0]) ? [{ value: table.get(values[0]) }] : []);
  if (q.startsWith("INSERT")) { table.set(values[0], values[1]); return Promise.resolve([]); }
  throw new Error("unexpected query " + q);
}

process.env.DATABASE_URL = "postgres://fake";
delete process.env.KV_REST_API_URL;
const store = await import("../lib/store.js?pg");
store._setSqlFactory(async (url) => { assert.equal(url, "postgres://fake"); return fakeSql; });

test("uses Postgres when DATABASE_URL is set", async () => {
  assert.equal(store.backend(), "postgres");
  const first = await store.getAll();
  assert.equal(first.length, 87);                    // seeded on first read
  assert.equal(table.size, 1);                       // and written back
  await store.saveAll(first.slice(0, 3));
  assert.equal((await store.getAll()).length, 3);    // upsert replaces the document
  assert.equal(queries.filter((q) => q.startsWith("CREATE")).length, 1); // table created once
});
