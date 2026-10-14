// Shared request helpers for the API functions.
import { timingSafeEqual } from "node:crypto";
import { HttpError } from "./logic.js";

export function authorized(req) {
  const expected = process.env.APP_TOKEN;
  if (!expected) throw new HttpError(500, "APP_TOKEN is not set on the server");
  const got = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const a = Buffer.from(got), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function body(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") {
    try { return JSON.parse(req.body); } catch { throw new HttpError(400, "body must be JSON"); }
  }
  return req.body;
}
