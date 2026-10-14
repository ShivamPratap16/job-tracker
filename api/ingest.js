// POST /api/ingest {emails:[{id, threadId, from, to, subject, date, body}]}  -> from the Gmail Apps Script or Claude
// POST /api/ingest {lead:{url, title, text}}                                 -> from the Share button / bookmarklet
// Every request needs "Authorization: Bearer <APP_TOKEN>".
import { getAll, saveAll, getDoc, setDoc } from "../lib/store.js";
import { authorized, body } from "../lib/http.js";
import { ingestEmails, ingestLead } from "../lib/ingest.js";
import { HttpError, followUpDate } from "../lib/logic.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!authorized(req)) throw new HttpError(401, "wrong or missing token");
    if (req.method !== "POST") throw new HttpError(405, "method not allowed");
    const b = body(req);
    const apps = await getAll();

    if (b.lead) {
      const r = ingestLead(apps, b.lead);
      if (!r.duplicate) await saveAll(r.apps);
      return res.status(r.duplicate ? 200 : 201).json({ duplicate: r.duplicate, app: { ...r.app, followUpDue: followUpDate(r.app) } });
    }

    if (Array.isArray(b.emails)) {
      if (b.emails.length > 300) throw new HttpError(400, "send at most 300 emails per request");
      const sync = await getDoc("sync", { seen: [] });
      const r = ingestEmails(apps, b.emails, sync.seen || []);
      if (r.summary.created.length || r.summary.updated.length) await saveAll(r.apps);
      await setDoc("sync", { seen: r.seen, lastSync: new Date().toISOString(), lastSummary: r.summary });
      return res.status(200).json(r.summary);
    }

    throw new HttpError(400, "send {emails:[...]} or {lead:{url,title,text}}");
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    return res.status(status).json({ error: e.message });
  }
}
