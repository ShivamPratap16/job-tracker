import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSummary, renderSummary } from "../lib/summary.js";
import seed from "../data/seed.js";

const NOW = new Date("2026-10-21T03:30:00Z"); // 9:00 IST on the day batch-1 follow-ups fall due

test("summary: queue, follow-ups, replies and leads", () => {
  let apps = structuredClone(seed);
  const i = apps.findIndex((a) => a.id === "concetto-labs");
  apps[i] = { ...apps[i], subject: "S", draft: "D", gmailDraftUrl: "https://mail.google.com/mail/u/0/#drafts?compose=x" };
  const k = apps.findIndex((a) => a.id === "ksolves");
  const hourAgo = new Date(NOW.getTime() - 3600e3).toISOString();
  apps[k] = { ...apps[k], status: "interview", history: [...apps[k].history, { at: hourAgo, text: "status: sent → interview", source: "gmail" }] };
  apps.push({ id: "groww", company: "Groww", status: "lead", history: [{ at: hourAgo, text: "added (share)" }] });

  const s = buildSummary(apps, { now: NOW, trackerUrl: "https://t.example" });
  assert.equal(s.send.length, 1);
  assert.equal(s.send[0].resumeAttached, true);
  assert.ok(s.followUps.length >= 28);                 // batch 1 sent 13 Oct -> due 21 Oct
  assert.ok(s.followUps.every((f) => f.link.includes("mail.google.com")));
  assert.equal(s.important[0].company, "Ksolves");
  assert.deepEqual(s.newLeads, ["Groww"]);
  assert.match(s.subject, /^Job hunt today: 1 to send · \d+ follow-ups · 1 reply \(interview!\) · 1 new lead$/);

  const r = renderSummary(s);
  assert.match(r.html, /Replies: read these first/);
  assert.match(r.html, /Ksolves<\/b>: interview \/ test/);
  assert.match(r.text, /SEND TODAY\n- Concetto Labs: https:\/\/mail\.google\.com/);
  assert.ok(!/<script/i.test(r.html));
});

test("summary: quiet day", () => {
  const s = buildSummary([{ id: "a", company: "A", status: "rejected", history: [] }], { now: NOW });
  assert.equal(s.subject, "Job hunt today: 0 to send · 0 follow-ups");
  assert.match(renderSummary(s).html, /Nothing queued/);
});

test("summary: company names are escaped in HTML", () => {
  const apps = [{ id: "x", company: "<b>Evil</b>", email: "a@b.co", status: "to_send", draft: "d", history: [] }];
  assert.ok(!renderSummary(buildSummary(apps, { now: NOW })).html.includes("<b>Evil</b>"));
});
