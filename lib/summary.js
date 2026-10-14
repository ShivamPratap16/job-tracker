// The morning summary: what to do today and what changed since yesterday. Pure function, so it's testable.
import { followUpDate } from "./logic.js";

const DAILY_SEND = 18;
const CHANGE_WORDS = { replied: "replied", interview: "interview / test", offer: "offer", rejected: "rejected", bounced: "bounced", applied: "new portal application" };

const gmailSearch = (q) => `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q)}`;

export function buildSummary(apps, { now = new Date(), trackerUrl = "" } = {}) {
  const day = new Date(now.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10); // IST calendar day
  const since = new Date(now.getTime() - 24 * 3600e3).toISOString();

  const ready = apps.filter((a) => a.status === "to_send" && a.email && a.draft);
  const send = ready.slice(0, DAILY_SEND).map((a) => ({
    company: a.company, email: a.email,
    link: a.gmailDraftUrl || `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(a.email)}`,
    resumeAttached: !!a.gmailDraftUrl,
  }));

  const followUps = apps
    .map((a) => ({ a, due: followUpDate(a) }))
    .filter(({ due }) => due && due <= day)
    .sort((x, y) => x.due.localeCompare(y.due))
    .map(({ a, due }) => ({ company: a.company, email: a.email, due, overdue: due < day, link: gmailSearch(`to:${a.email} in:sent`) }));

  // Status changes in the last 24 hours (from Gmail sync, Claude or you), newest first.
  const changes = [];
  for (const a of apps) {
    for (const h of a.history || []) {
      if (h.at < since) continue;
      const m = /status: [\w—]+ → (\w+)/.exec(h.text) || (/^added/.test(h.text) && a.status === "applied" ? [null, "applied"] : null);
      if (!m || !CHANGE_WORDS[m[1]] || m[1] === "sent") continue;
      changes.push({ company: a.company, status: m[1], what: CHANGE_WORDS[m[1]], at: h.at, link: a.link && a.link.includes("mail.google") ? a.link : gmailSearch(a.company) });
    }
  }
  changes.sort((x, y) => y.at.localeCompare(x.at));
  const important = changes.filter((c) => ["interview", "offer", "replied"].includes(c.status));
  const newLeads = apps.filter((a) => a.status === "lead" && (a.history || []).some((h) => h.at >= since && /^added/.test(h.text)));
  const leadsWaiting = apps.filter((a) => a.status === "lead").length;

  const parts = [`${send.length} to send`, `${followUps.length} follow-up${followUps.length === 1 ? "" : "s"}`];
  if (important.length) parts.push(`${important.length} repl${important.length === 1 ? "y" : "ies"}${important.some((c) => c.status === "interview") ? " (interview!)" : ""}`);
  if (newLeads.length) parts.push(`${newLeads.length} new lead${newLeads.length === 1 ? "" : "s"}`);

  return {
    date: day,
    subject: `Job hunt today: ${parts.join(" · ")}`,
    send, readyTotal: ready.length, followUps, changes, important, newLeads: newLeads.map((a) => a.company), leadsWaiting,
    trackerUrl,
  };
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Email-safe HTML (inline styles only) plus a plain-text version.
export function renderSummary(s) {
  const fmt = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  const h2 = (t) => `<h2 style="font:600 16px system-ui,Segoe UI,sans-serif;margin:22px 0 8px;color:#17202a">${t}</h2>`;
  const li = (inner) => `<li style="margin:4px 0">${inner}</li>`;
  const a = (href, text) => `<a href="${esc(href)}" style="color:#2747b8">${esc(text)}</a>`;
  let html = `<div style="font:14px/1.5 system-ui,Segoe UI,sans-serif;color:#17202a;max-width:560px">`;
  const text = [s.subject, ""];

  if (s.important.length) {
    html += h2("Replies: read these first") + `<ul style="padding-left:18px;margin:0">${s.important.map((c) => li(`<b>${esc(c.company)}</b>: ${esc(c.what)} · ${a(c.link, "open email")}`)).join("")}</ul>`;
    text.push("REPLIES", ...s.important.map((c) => `- ${c.company}: ${c.what} ${c.link}`), "");
  }
  html += h2(`Send today (${s.send.length}${s.readyTotal > s.send.length ? ` of ${s.readyTotal} ready` : ""})`);
  html += s.send.length
    ? `<ol style="padding-left:20px;margin:0">${s.send.map((x) => li(`${a(x.link, x.company)}${x.resumeAttached ? "" : " (attach resume)"}`)).join("")}</ol><p style="color:#5b6673;margin:6px 0 0">Each link opens the draft with your resume attached. Press Send; the tracker marks it sent.</p>`
    : `<p style="margin:0;color:#5b6673">Nothing queued. Ask Claude to research more companies.</p>`;
  text.push("SEND TODAY", ...(s.send.length ? s.send.map((x) => `- ${x.company}: ${x.link}`) : ["- nothing queued"]), "");

  html += h2(`Follow up (${s.followUps.length})`);
  html += s.followUps.length
    ? `<ul style="padding-left:18px;margin:0">${s.followUps.map((f) => li(`${a(f.link, f.company)} · due ${fmt(f.due)}${f.overdue ? " <b style='color:#a8323a'>(overdue)</b>" : ""}`)).join("")}</ul><p style="color:#5b6673;margin:6px 0 0">Reply in the same thread: a 2-line nudge, once only.</p>`
    : `<p style="margin:0;color:#5b6673">None due.</p>`;
  text.push("FOLLOW UP", ...(s.followUps.length ? s.followUps.map((f) => `- ${f.company} (due ${f.due}) ${f.link}`) : ["- none"]), "");

  const other = s.changes.filter((c) => !s.important.includes(c));
  if (other.length) {
    const n = (st) => other.filter((c) => c.status === st).length;
    const line = [["applied", "new portal applications"], ["rejected", "rejections"], ["bounced", "bounced"]]
      .filter(([st]) => n(st)).map(([st, w]) => `${n(st)} ${w}`).join(" · ");
    html += h2("Since yesterday") + `<p style="margin:0">${esc(line)}</p>`;
    text.push("SINCE YESTERDAY", line, "");
  }
  if (s.leadsWaiting) {
    html += h2("Leads") + `<p style="margin:0">${s.newLeads.length ? `${s.newLeads.length} new (${esc(s.newLeads.join(", "))}). ` : ""}${s.leadsWaiting} waiting. Tell Claude "process my leads".</p>`;
    text.push(`LEADS: ${s.leadsWaiting} waiting`, "");
  }
  if (s.trackerUrl) {
    html += `<p style="margin:24px 0 0">${a(s.trackerUrl, "Open tracker")}</p>`;
    text.push(`Tracker: ${s.trackerUrl}`);
  }
  html += `</div>`;
  return { subject: s.subject, html, text: text.join("\n") };
}
