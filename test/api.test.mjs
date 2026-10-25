import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWorkingDays, followUpDate, applyPatch, validate } from "../lib/logic.js";

const dir = mkdtempSync(join(tmpdir(), "tracker-"));
process.env.TRACKER_DB_FILE = join(dir, "db.json");
process.env.APP_TOKEN = "test-token";
delete process.env.KV_REST_API_URL; delete process.env.UPSTASH_REDIS_REST_URL;

const { start } = await import("../scripts/dev-server.mjs");
let server, base;
before(async () => { server = await start(0); base = `http://localhost:${server.address().port}`; });
after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const call = (method, qs = "", body, token = "test-token") =>
  fetch(`${base}/api/applications${qs}`, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, body: await r.json() }));

test("working days skip weekends", () => {
  assert.equal(addWorkingDays("2026-10-13", 6), "2026-10-21"); // Tue -> next Wed
  assert.equal(addWorkingDays("2026-10-16", 1), "2026-10-19"); // Fri -> Mon
});

test("follow-up only while waiting for a reply", () => {
  assert.equal(followUpDate({ status: "sent", sentAt: "2026-10-14" }), "2026-10-22");
  assert.equal(followUpDate({ status: "replied", sentAt: "2026-10-14" }), null);
  assert.equal(followUpDate({ status: "sent", sentAt: "2026-10-14", followUpAt: "2026-10-30" }), "2026-10-30");
});

test("validation rejects bad status, dates and unknown fields", () => {
  assert.match(validate({ status: "hired" }, { partial: true })[0], /status must be one of/);
  assert.match(validate({ sentAt: "14/10/2026" }, { partial: true })[0], /YYYY-MM-DD/);
  assert.match(validate({ salary: 1 }, { partial: true })[0], /unknown field/);
});

test("interview time accepts a date or a date and time, and can be cleared", () => {
  assert.deepEqual(validate({ interviewAt: "2026-10-27T10:00" }, { partial: true }), []);
  assert.deepEqual(validate({ interviewAt: "2026-10-27" }, { partial: true }), []);
  assert.deepEqual(validate({ interviewAt: "" }, { partial: true }), []);
  assert.match(validate({ interviewAt: "27 Oct 10am" }, { partial: true })[0], /interviewAt must be/);
  const b = applyPatch({ id: "x", status: "interview", history: [] }, { interviewAt: "2026-10-27T10:00" });
  assert.equal(b.history.at(-1).text, "interview time: — → 2026-10-27T10:00");
});

test("patch records history and no-op patches change nothing", () => {
  const a = { id: "x", status: "sent", history: [] };
  const b = applyPatch(a, { status: "interview" }, "agent");
  assert.equal(b.history.at(-1).text, "status: sent → interview");
  assert.equal(b.history.at(-1).source, "agent");
  assert.equal(applyPatch(b, { status: "interview" }), b);
});

test("requests without the right token are refused", async () => {
  assert.equal((await call("GET", "", null, "wrong")).status, 401);
  assert.equal((await call("GET", "", null, "")).status, 401);
});

test("first GET returns the seed with follow-up dates", async () => {
  const r = await call("GET");
  assert.equal(r.status, 200);
  assert.equal(r.body.backend, "file");
  assert.equal(r.body.applications.length, 87);
  const ks = r.body.applications.find((a) => a.id === "ksolves");
  assert.equal(ks.status, "sent");
  assert.equal(ks.followUpDue, "2026-10-22");
  assert.equal(r.body.applications.find((a) => a.id === "mindbowser").status, "rejected");
});

test("PATCH one application persists across requests", async () => {
  const r = await call("PATCH", "?id=ksolves", { status: "interview", notes: "Round 1 on 20 Oct" });
  assert.equal(r.status, 200);
  assert.equal(r.body.updated[0].followUpDue, null);
  const again = (await call("GET")).body.applications.find((a) => a.id === "ksolves");
  assert.equal(again.status, "interview");
  assert.equal(again.notes, "Round 1 on 20 Oct");
});

test("bulk PATCH is all-or-nothing", async () => {
  const bad = await call("PATCH", "", { updates: [{ id: "systango", status: "replied" }, { id: "nope", status: "sent" }] });
  assert.equal(bad.status, 404);
  const sys = (await call("GET")).body.applications.find((a) => a.id === "systango");
  assert.equal(sys.status, "sent");
  const ok = await call("PATCH", "", { updates: [{ id: "systango", status: "replied" }, { id: "concetto-labs", status: "sent" }] });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.updated[1].sentAt.length, 10); // sentAt filled in automatically
});

test("POST adds, validates, avoids duplicate ids; DELETE removes", async () => {
  const add = await call("POST", "", { company: "Acme Labs", email: "hr@acme.dev", city: "Pune" });
  assert.equal(add.status, 201);
  assert.equal(add.body.created[0].id, "acme-labs");
  const dup = await call("POST", "", { company: "Acme Labs" });
  assert.notEqual(dup.body.created[0].id, "acme-labs");
  assert.equal((await call("POST", "", { email: "x@y.z" })).status, 400);
  assert.equal((await call("DELETE", "?id=acme-labs")).status, 200);
  assert.equal((await call("DELETE", "?id=acme-labs")).status, 404);
});

test("page is served", async () => {
  const r = await fetch(base + "/");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /<title>Job Hunt Tracker<\/title>/);
});

const ingest = (body, token = "test-token") =>
  fetch(`${base}/api/ingest`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));

test("ingest: auth, Gmail emails, sync time, and dedupe across calls", async () => {
  assert.equal((await ingest({ emails: [] }, "nope")).status, 401);
  const emails = [{ id: "g1", threadId: "t1", from: "LinkedIn <jobs-noreply@linkedin.com>", subject: "Shivam, your application was sent to Zepto", date: "2026-10-15T06:00:00Z", body: "" }];
  const r1 = await ingest({ emails });
  assert.deepEqual(r1.body.created, ["Zepto (LinkedIn)"]);
  const r2 = await ingest({ emails });
  assert.equal(r2.body.created.length, 0);
  const list = (await call("GET")).body;
  assert.ok(list.lastSync);
  assert.equal(list.applications.find((a) => a.company === "Zepto").status, "applied");
});

test("ingest: shared lead is saved once", async () => {
  const lead = { url: "https://www.linkedin.com/posts/xyz", text: "Meesho is hiring backend interns" };
  const a = await ingest({ lead });
  assert.equal(a.status, 201);
  assert.equal(a.body.app.company, "Meesho");
  assert.equal(a.body.app.status, "lead");
  const b = await ingest({ lead });
  assert.equal(b.body.duplicate, true);
  assert.equal((await ingest({ nothing: 1 })).status, 400);
});

test("share page and manifest are served", async () => {
  assert.equal((await fetch(base + "/share.html")).status, 200);
  const m = await (await fetch(base + "/manifest.webmanifest")).json();
  assert.equal(m.share_target.action, "/share.html");
});

test("drafts: subject and email text are stored, length-checked, and kept out of history text", async () => {
  const r = await call("PATCH", "?id=concetto-labs", { subject: "Backend Developer (Fresher 2026)", draft: "Hi team,\n\nI'm Shivam..." });
  assert.equal(r.status, 200);
  assert.equal(r.body.updated[0].draft, "Hi team,\n\nI'm Shivam...");
  assert.equal(r.body.updated[0].history.at(-1).text.includes("I'm Shivam"), false);
  assert.equal((await call("PATCH", "?id=concetto-labs", { draft: "x".repeat(5001) })).status, 400);
  const sent = await call("PATCH", "?id=concetto-labs", { status: "sent" });
  assert.equal(sent.body.updated[0].sentAt.length, 10);
  assert.ok(sent.body.updated[0].followUpDue);
});

test("gmail drafts: rewriting an email retires its Gmail draft; draft fields don't clutter history", async () => {
  await call("PATCH", "?id=devstree", { subject: "S", draft: "D" });
  const made = await call("PATCH", "?id=devstree", { gmailDraftId: "r1", gmailDraftUrl: "https://mail.google.com/x" });
  assert.equal(made.body.updated[0].history.at(-1).text, "Gmail draft with resume created");
  const rw = await call("PATCH", "?id=devstree", { draft: "D2" });
  assert.equal(rw.body.updated[0].gmailDraftStale, "r1");
  assert.equal(rw.body.updated[0].gmailDraftId, "");
  const cleared = await call("PATCH", "?id=devstree", { gmailDraftStale: "" });
  assert.equal(cleared.body.updated[0].gmailDraftStale, "");
  assert.notEqual(cleared.body.updated[0].history.at(-1).text, "");
});

test("gmail drafts: old-style draft links are converted to Gmail's own format", async () => {
  const r = await call("PATCH", "?id=tecorb", { gmailDraftId: "r8777992915502159497", gmailDraftUrl: "https://mail.google.com/mail/u/0/#drafts?compose=1a13bb42652b005e" });
  assert.equal(r.body.updated[0].gmailDraftUrl, "https://mail.google.com/mail/u/0/#drafts?compose=thread-f:1879051363383181406%2Bmsg-a:r8777992915502159497");
});
