// GET    /api/applications            -> all applications
// POST   /api/applications            -> add one ({company, email, ...}) or many ({items:[...]})
// PATCH  /api/applications?id=<id>    -> change fields of one ({status:"interview", notes:"..."})
// PATCH  /api/applications            -> change many ({updates:[{id, ...fields}]}), all-or-nothing
// DELETE /api/applications?id=<id>    -> remove one
// Every request needs "Authorization: Bearer <APP_TOKEN>".
import { timingSafeEqual } from "node:crypto";
import { getAll, saveAll, backend } from "../lib/store.js";
import { createApp, applyPatch, followUpDate, HttpError } from "../lib/logic.js";

function authorized(req) {
  const expected = process.env.APP_TOKEN;
  if (!expected) throw new HttpError(500, "APP_TOKEN is not set on the server");
  const got = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(got), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function body(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { throw new HttpError(400, "body must be JSON"); }
  }
  return req.body;
}

const withFollowUp = (a) => ({ ...a, followUpDue: followUpDate(a) });

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!authorized(req)) throw new HttpError(401, "wrong or missing token");
    const url = new URL(req.url, "http://x");
    const id = url.searchParams.get("id");
    const apps = await getAll();

    if (req.method === "GET") {
      return res.status(200).json({ backend: backend(), applications: apps.map(withFollowUp) });
    }

    if (req.method === "POST") {
      const b = body(req);
      const items = Array.isArray(b.items) ? b.items : [b];
      const created = [];
      for (const fields of items) {
        const app = createApp(fields, [...apps, ...created]);
        created.push(app);
      }
      await saveAll([...apps, ...created]);
      return res.status(201).json({ created: created.map(withFollowUp) });
    }

    if (req.method === "PATCH") {
      const b = body(req);
      const updates = id ? [{ ...b, id }] : b.updates;
      if (!Array.isArray(updates) || !updates.length) throw new HttpError(400, "send ?id=<id> or {updates:[{id,...}]}");
      const source = req.headers["x-source"] === "agent" ? "agent" : "web";
      const next = [...apps];
      const changed = [];
      for (const { id: uid, ...patch } of updates) {
        const i = next.findIndex((a) => a.id === uid);
        if (i < 0) throw new HttpError(404, `no application with id "${uid}"`);
        next[i] = applyPatch(next[i], patch, source);
        changed.push(next[i]);
      }
      await saveAll(next);
      return res.status(200).json({ updated: changed.map(withFollowUp) });
    }

    if (req.method === "DELETE") {
      if (!id) throw new HttpError(400, "send ?id=<id>");
      if (!apps.some((a) => a.id === id)) throw new HttpError(404, `no application with id "${id}"`);
      await saveAll(apps.filter((a) => a.id !== id));
      return res.status(200).json({ deleted: id });
    }

    throw new HttpError(405, "method not allowed");
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    return res.status(status).json({ error: e.message });
  }
}
