// Pure helpers shared by the API, the CLI and the tests.

export const STATUSES = ["to_send", "sent", "replied", "interview", "offer", "rejected", "bounced", "closed"];
export const FOLLOW_UP_WORKING_DAYS = 6;

const EDITABLE = ["company", "email", "phone", "city", "batch", "status", "sentAt", "followUpAt", "role", "notes", "link"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
  if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) errors.push("email looks invalid");
  return errors;
}

function describe(before, patch) {
  return Object.entries(patch)
    .filter(([k, v]) => before[k] !== v)
    .map(([k, v]) => (k === "notes" ? "notes updated" : `${k}: ${before[k] || "—"} → ${v || "—"}`))
    .join("; ");
}

export function createApp(fields, existing) {
  const errors = validate(fields);
  if (errors.length) throw new HttpError(400, errors.join("; "));
  let id = slug(fields.company);
  if (existing.some((a) => a.id === id)) id = `${id}-${existing.length + 1}`;
  const app = { id, status: "to_send", batch: "manual", ...fields, updatedAt: new Date().toISOString(), history: [] };
  if (app.status === "sent" && !app.sentAt) app.sentAt = today();
  app.history.push({ at: app.updatedAt, text: "added" });
  return app;
}

export function applyPatch(app, patch, source = "web") {
  const errors = validate(patch, { partial: true });
  if (errors.length) throw new HttpError(400, errors.join("; "));
  const p = { ...patch };
  if (p.status === "sent" && !p.sentAt && !app.sentAt) p.sentAt = today();
  const text = describe(app, p);
  if (!text) return app;
  const at = new Date().toISOString();
  return { ...app, ...p, updatedAt: at, history: [...(app.history || []), { at, text, source }].slice(-30) };
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
