// Pure helpers shared by the API, the CLI and the tests.

export const STATUSES = ["lead", "to_send", "sent", "applied", "replied", "interview", "offer", "rejected", "bounced", "closed"];
export const FOLLOW_UP_WORKING_DAYS = 6;

const EDITABLE = ["company", "email", "phone", "city", "batch", "status", "sentAt", "followUpAt", "role", "notes", "link",
  "source", "sourceUrl", "post", "externalKey", "subject", "draft", "gmailDraftId", "gmailDraftUrl", "gmailDraftStale", "interviewAt"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/; // IST wall-clock time, as a datetime-local input gives it

export function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function today() {
  // Dates are stored as IST calendar days.
  return new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
}

export function addWorkingDays(date, n) {
  const d = new Date(date + "T00:00:00Z");
  while (n > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) n--;
  }
  return d.toISOString().slice(0, 10);
}

// Follow-up date: explicit override, otherwise 6 working days after sending, only while waiting.
export function followUpDate(app) {
  if (app.status !== "sent") return null;
  if (app.followUpAt) return app.followUpAt;
  return app.sentAt ? addWorkingDays(app.sentAt, FOLLOW_UP_WORKING_DAYS) : null;
}

export function validate(fields, { partial = false } = {}) {
  const errors = [];
  if (!partial && !fields.company) errors.push("company is required");
  for (const k of Object.keys(fields)) {
    if (!EDITABLE.includes(k)) errors.push(`unknown field "${k}"`);
  }
  if (fields.status !== undefined && !STATUSES.includes(fields.status)) {
    errors.push(`status must be one of: ${STATUSES.join(", ")}`);
  }
  for (const k of ["sentAt", "followUpAt"]) {
    if (fields[k] && !DATE_RE.test(fields[k])) errors.push(`${k} must be YYYY-MM-DD`);
  }
  if (fields.interviewAt && !DATETIME_RE.test(fields.interviewAt)) errors.push("interviewAt must be YYYY-MM-DD or YYYY-MM-DDTHH:MM");
  if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) errors.push("email looks invalid");
  if (fields.subject && String(fields.subject).length > 200) errors.push("subject is too long (200 max)");
  if (fields.draft && String(fields.draft).length > 5000) errors.push("draft is too long (5000 max)");
  return errors;
}

function describe(before, patch) {
  return Object.entries(patch)
    .filter(([k, v]) => before[k] !== v)
    .map(([k, v]) => (["notes", "draft", "post"].includes(k) ? `${k === "draft" ? "email draft" : k} updated` : k.startsWith("gmailDraft") ? (k === "gmailDraftId" && v ? "Gmail draft with resume created" : "") : `${k === "interviewAt" ? "interview time" : k}: ${before[k] || "—"} → ${v || "—"}`))
    .filter(Boolean)
    .join("; ");
}

export function createApp(fields, existing, source = "web") {
  fields = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  const errors = validate(fields);
  if (errors.length) throw new HttpError(400, errors.join("; "));
  let id = slug(fields.company);
  for (let n = 2, base = id || "lead"; !id || existing.some((a) => a.id === id); n++) id = `${base}-${n}`;
  const app = { id, status: "to_send", batch: "manual", ...fields, updatedAt: new Date().toISOString(), history: [] };
  if ((app.status === "sent" || app.status === "applied") && !app.sentAt) app.sentAt = today();
  app.history.push({ at: app.updatedAt, text: `added (${app.source || source})`, source });
  return app;
}

export function applyPatch(app, patch, source = "web", note = "") {
  const errors = validate(patch, { partial: true });
  if (errors.length) throw new HttpError(400, errors.join("; "));
  const p = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  // Older copies of the Gmail script save "#drafts?compose=<message id>"; Gmail opens drafts reliably with its own
  // "thread-f:<decimal thread id>+msg-a:<draft id>" form, so convert (a new draft's message id is its thread id).
  const old = /#drafts\?compose=([0-9a-f]{16})$/.exec(p.gmailDraftUrl || "");
  if (old && p.gmailDraftId) {
    p.gmailDraftUrl = `https://mail.google.com/mail/u/0/#drafts?compose=thread-f:${BigInt("0x" + old[1])}%2Bmsg-a:${p.gmailDraftId}`;
  }
  // The Gmail draft (with resume) was built from the old text: retire it so the sync script rebuilds it.
  const textChanged = ["email", "subject", "draft"].some((k) => k in p && p[k] !== app[k]);
  if (textChanged && app.gmailDraftId && !("gmailDraftId" in p)) {
    Object.assign(p, { gmailDraftStale: app.gmailDraftId, gmailDraftId: "", gmailDraftUrl: "" });
  }
  if ((p.status === "sent" || p.status === "applied") && !p.sentAt && !app.sentAt) p.sentAt = today();
  const text = describe(app, p) + (note ? ` (${note})` : "");
  if (!Object.entries(p).some(([k, v]) => app[k] !== v)) return app;
  const at = new Date().toISOString();
  const history = text ? [...(app.history || []), { at, text, source }].slice(-30) : app.history || [];
  return { ...app, ...p, updatedAt: at, history };
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
