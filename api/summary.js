// GET /api/summary -> today's morning summary {subject, html, text, ...} for the Gmail script to email you.
// Needs "Authorization: Bearer <APP_TOKEN>".
import { getAll } from "../lib/store.js";
import { authorized } from "../lib/http.js";
import { buildSummary, renderSummary } from "../lib/summary.js";
import { HttpError } from "../lib/logic.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!authorized(req)) throw new HttpError(401, "wrong or missing token");
    if (req.method !== "GET") throw new HttpError(405, "method not allowed");
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const s = buildSummary(await getAll(), { trackerUrl: host ? `https://${host}` : "" });
    return res.status(200).json({ ...s, ...renderSummary(s) });
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    return res.status(status).json({ error: e.message });
  }
}
