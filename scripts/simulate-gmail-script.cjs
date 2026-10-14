// Simulates scripts/gmail-sync.gs (Gmail/Drive faked) against a local tracker.
// Usage: APP_TOKEN=dev PORT=3128 node scripts/dev-server.mjs   then   node scripts/simulate-gmail-script.cjs
const fs = require("fs"), vm = require("vm"), { execFileSync } = require("child_process");
const drafts = {}; let nextId = 1; const sentMsgs = [];
const props = { TRACKER_URL: "http://localhost:3128", TRACKER_TOKEN: "dev", RESUME_FILE_ID: "https://drive.google.com/file/d/1wfK5fSsLVLHG2BWLt6A9vJ5JdhlaTmOP/view?usp=drivesdk", LAST_SYNC: String(Math.floor(Date.now()/1000)) };
const UrlFetchApp = { fetch(url, o) {
  const args = ["-s", "-X", (o.method || "get").toUpperCase(), "-w", "\n%{http_code}", url, "-H", "Content-Type: application/json"];
  for (const [k, v] of Object.entries(o.headers || {})) args.push("-H", `${k}: ${v}`);
  if (o.payload) args.push("--data-binary", o.payload);
  const out = execFileSync("curl", args).toString(); const i = out.lastIndexOf("\n");
  return { getResponseCode: () => +out.slice(i + 1), getContentText: () => out.slice(0, i) };
}};
const msg = (m) => ({ getTo: () => m.to, getCc: () => "", getDate: () => new Date(m.date), getFrom: () => m.from || "", getId: () => m.id, getSubject: () => "", getPlainBody: () => "" });
const GmailApp = {
  search(q) { if (q.startsWith("in:sent")) return [{ getMessages: () => sentMsgs.map(msg) }]; return []; },
  createDraft(to, su, body, opt) { const id = "r" + nextId++; drafts[id] = { to, su, body, opt }; return { getId: () => id, getMessage: () => ({ getId: () => "1a13bb42652b005e", getThread: () => ({ getId: () => "1a13bb42652b005e" }) }) }; },
  getDraft(id) { if (!drafts[id]) throw new Error("no draft"); return { getMessage: () => ({}), deleteDraft: () => { delete drafts[id]; } }; },
};
let driveAsked = null;
const DriveApp = { getFileById(id) { driveAsked = id; return { getBlob: () => ({ name: "ShivamPratapRaj_Resume.pdf" }) }; } };
const ctx = { UrlFetchApp, GmailApp, DriveApp, console, JSON, Date, Math, String, Object,
  PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => (props[k] = v) }) },
  Session: { getActiveUser: () => ({ getEmail: () => "me@gmail.com" }) },
  Utilities: { formatDate: (d) => d.toISOString().slice(0, 10) }, ScriptApp: {} };
vm.createContext(ctx); vm.runInContext(fs.readFileSync("scripts/gmail-sync.gs", "utf8"), ctx);
const get = () => JSON.parse(execFileSync("curl", ["-s", "-H", "Authorization: Bearer dev", "http://localhost:3128/api/applications"]).toString()).applications;
const patch = (id, body) => execFileSync("curl", ["-s", "-X", "PATCH", "-H", "Authorization: Bearer dev", "-H", "Content-Type: application/json", `http://localhost:3128/api/applications?id=${id}`, "--data-binary", JSON.stringify(body)]);

// queue two drafts
patch("concetto-labs", { subject: "Backend Developer for Concetto Labs", draft: "Hi team,\n\nSee https://github.com/ShivamPratap16/Reckon.\n\nThanks" });
patch("devstree", { subject: "Backend Developer for Devstree", draft: "Hi Devstree team,\n\nBody" });
ctx.makeDraftsNow();
let apps = get(); const c = apps.find(a => a.id === "concetto-labs");
console.log("1 drafts in gmail:", Object.keys(drafts).length, "| drive id:", driveAsked);
console.log("1 html:", drafts[c.gmailDraftId].opt.htmlBody);
console.log("1 attach:", drafts[c.gmailDraftId].opt.attachments[0].name, "| url:", c.gmailDraftUrl);
ctx.makeDraftsNow(); console.log("2 rerun creates none:", Object.keys(drafts).length);
// Claude rewrites concetto -> old draft retired and recreated
patch("concetto-labs", { draft: "Hi team,\n\nNew text" }); ctx.makeDraftsNow();
apps = get(); const c2 = apps.find(a => a.id === "concetto-labs");
console.log("3 after rewrite:", Object.keys(drafts).length, "drafts | new body:", JSON.stringify(drafts[c2.gmailDraftId].body), "| stale cleared:", !c2.gmailDraftStale);
// you send devstree's draft -> marked sent
const dv = apps.find(a => a.id === "devstree"); delete drafts[dv.gmailDraftId];
sentMsgs.push({ to: "HR <hr@devstree.com>", date: "2026-10-15T05:00:00Z", id: "s1" }); ctx.makeDraftsNow();
apps = get(); const dv2 = apps.find(a => a.id === "devstree");
console.log("4 devstree:", dv2.status, dv2.sentAt, "| followUp:", dv2.followUpDue, "| history:", dv2.history.at(-1).text, dv2.history.at(-1).source);
// you delete a draft without sending -> recreated
delete drafts[c2.gmailDraftId]; ctx.makeDraftsNow(); console.log("5 recreated after delete:", Object.keys(drafts).length === 1);
