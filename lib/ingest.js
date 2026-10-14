// Turns raw emails (sent by the Gmail Apps Script, or by Claude) and shared links into tracker changes.
// Pure functions: they take the current list and return the new list plus a summary.
import { createApp, applyPatch, slug } from "./logic.js";

const PORTALS = [
  ["LinkedIn", /linkedin\.com/i], ["Naukri", /naukri\.com/i], ["Indeed", /indeed\.com/i],
  ["Wellfound", /wellfound\.com|angel\.co/i], ["Instahyre", /instahyre\.com/i], ["Internshala", /internshala\.com/i],
  ["Cutshort", /cutshort\.io/i], ["Hirist", /hirist\.(com|tech)/i], ["Foundit", /foundit\.in|monsterindia/i],
  ["Greenhouse", /greenhouse(-mail)?\.io/i], ["Lever", /lever\.co/i], ["Workday", /myworkday(jobs)?\.com|workday\.com/i],
  ["Ashby", /ashbyhq\.com/i], ["Darwinbox", /darwinbox/i], ["SmartRecruiters", /smartrecruiters\.com/i],
  ["Keka", /keka\.com/i], ["Zoho Recruit", /zohorecruit/i], ["Freshteam", /freshteam/i],
];

// Subject/body patterns that mean "you just applied" (not job alerts or recommendations).
const CONFIRM = [
  /your application was sent to (?<company>.+?)$/i,
  /application (?:submitted|sent|received) (?:to|at|for) (?<company>.+?)$/i,
  /thank(?:s| you) for (?:your )?appl(?:ying|ication)(?: to| at| for)?(?: the)? (?<role>.+?) (?:position |role |job )?at (?<company>.+?)$/i,
  /thank(?:s| you) for (?:your )?appl(?:ying|ication) (?:to|at|with) (?<company>.+?)$/i,
  /you(?:'ve| have)? applied (?:to|for) (?<role>.+?) at (?<company>.+?)$/i,
  /applied successfully(?: for| to)? (?<role>.+?) at (?<company>.+?)$/i,
  /application (?:for|to) (?:the )?(?<role>.+?) (?:position |role )?at (?<company>.+?)(?: has been| was|$)/i,
  /we(?:'ve| have) received your application(?: for (?:the )?(?<role>.+?))?(?: at (?<company>.+?))?$/i,
  /your application has been submitted to (?<company>.+?)$/i,
];
const ALERT = /jobs? (?:you may|for you|alert|recommend)|new jobs|is hiring|apply now|job matches|people viewed|similar jobs|newsletter/i;

const REJECT = /unfortunately|not (?:be )?(?:moving|proceed)|regret|no (?:current )?openings|not (?:been )?shortlisted|other candidates|position (?:has been|is) filled|not a fit|decided not to/i;
const INTERVIEW = /interview|schedul|assessment|assignment|test link|hackerrank|coding (?:test|round)|technical round|shortlisted|next steps?|availability|call with/i;
const OFFER = /offer letter|pleased to offer|job offer|offer of employment/i;
const GENERIC_DOMAINS = /^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|rediffmail|proton(mail)?)\./i;

const RANK = { lead: 0, to_send: 0, sent: 1, applied: 1, replied: 2, interview: 3, offer: 4 };

const clean = (s) => String(s || "").replace(/\s+/g, " ").replace(/^["'“]|["'”.!,:;\s]+$/g, "").trim();
const domainOf = (addr) => (String(addr).match(/@([\w.-]+)/) || [])[1]?.toLowerCase() || "";
const rootDomain = (d) => d.split(".").slice(-2).join(".");
const senderName = (from) => clean(String(from).replace(/<.*>/, "").replace(/(hiring|talent|recruit\w*|careers?|hr|team|jobs?|noreply|no-reply)/gi, ""));

export function portalOf(msg) {
  const hay = `${msg.from} ${msg.body || ""}`.slice(0, 4000);
  return (PORTALS.find(([, re]) => re.test(msg.from)) || PORTALS.find(([, re]) => re.test(hay)) || [null])[0];
}

export function parseConfirmation(msg) {
  const subject = clean(msg.subject).replace(/^(re|fwd?):\s*/i, "");
  if (ALERT.test(subject)) return null;
  const firstLines = String(msg.body || "").split(/\n+/).map(clean).filter(Boolean).slice(0, 6);
  for (const text of [subject.replace(/^[^,]{1,30}, /, ""), ...firstLines]) {
    for (const re of CONFIRM) {
      const m = text.match(re);
      if (!m) continue;
      const portal = portalOf(msg);
      let company = clean(m.groups.company || "");
      if (!company || /^(us|our team|the team)$/i.test(company)) {
        const n = senderName(msg.from);
        company = n && !portal ? n : "";
      }
      if (!company) continue;
      return { company: company.slice(0, 80), role: clean(m.groups.role || "").slice(0, 100), portal };
    }
  }
  return null;
}

function classifyReply(msg) {
  const text = `${msg.subject} ${msg.body || ""}`.slice(0, 3000);
  if (OFFER.test(text)) return "offer";
  if (REJECT.test(text)) return "rejected";
  if (INTERVIEW.test(text)) return "interview";
  return "replied";
}

function findByCompany(apps, company) {
  const s = slug(company);
  return apps.find((a) => slug(a.company) === s) ||
    apps.find((a) => s.length > 3 && (slug(a.company).startsWith(s) || s.startsWith(slug(a.company))));
}

function shouldMove(current, next) {
  if (next === "rejected" || next === "bounced") return !["offer", "rejected", "bounced", "closed"].includes(current);
  return (RANK[next] ?? 0) > (RANK[current] ?? 0);
}

// msgs: [{id, threadId, from, to, subject, date (ISO), body}]
export function ingestEmails(apps, msgs, seen = []) {
  const next = [...apps];
  const seenSet = new Set(seen);
  const summary = { created: [], updated: [], skipped: 0 };
  const sorted = [...msgs].sort((a, b) => String(a.date).localeCompare(String(b.date)));

  for (const msg of sorted) {
    if (!msg.id || seenSet.has(msg.id)) { summary.skipped++; continue; }
    seenSet.add(msg.id);
    const day = String(msg.date || "").slice(0, 10) || undefined;
    const link = msg.threadId ? `https://mail.google.com/mail/u/0/#all/${msg.threadId}` : "";
    const fromDomain = domainOf(msg.from);

    // 1. Bounce for an address we emailed.
    if (/mailer-daemon|postmaster/i.test(msg.from)) {
      const addr = (String(msg.body || msg.subject).match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) || [])
        .find((e) => next.some((a) => a.email && a.email.toLowerCase() === e.toLowerCase()));
      const i = addr ? next.findIndex((a) => a.email.toLowerCase() === addr.toLowerCase()) : -1;
      if (i >= 0 && shouldMove(next[i].status, "bounced")) {
        next[i] = applyPatch(next[i], { status: "bounced" }, "gmail", "delivery failed");
        summary.updated.push(`${next[i].company}: bounced`);
      } else summary.skipped++;
      continue;
    }

    // 2. "You applied" confirmation from a portal or a company ATS.
    const conf = parseConfirmation(msg);
    if (conf) {
      const existing = next.find((a) => a.externalKey === msg.id) ||
        next.find((a) => slug(a.company) === slug(conf.company) && (a.role || "") === (conf.role || a.role || "") && a.status !== "to_send" && a.status !== "lead");
      if (existing) { summary.skipped++; continue; }
      const lead = next.findIndex((a) => slug(a.company) === slug(conf.company) && (a.status === "lead" || a.status === "to_send"));
      if (lead >= 0) {
        next[lead] = applyPatch(next[lead], { status: "applied", sentAt: day, source: conf.portal || next[lead].source || "Company site" }, "gmail", "application confirmed");
        summary.updated.push(`${next[lead].company}: applied`);
        continue;
      }
      const app = createApp({
        company: conf.company, role: conf.role || "", status: "applied", sentAt: day, batch: "portal",
        source: conf.portal || "Company site", link, externalKey: msg.id, email: "",
      }, next, "gmail");
      next.push(app);
      summary.created.push(`${app.company} (${app.source})`);
      continue;
    }

    // 3. A reply from a company we applied to or emailed.
    if (!fromDomain || GENERIC_DOMAINS.test(fromDomain) || portalOf({ from: msg.from })) {
      // Portal messages that aren't confirmations (e.g. LinkedIn "your application was viewed") are ignored.
      summary.skipped++;
      continue;
    }
    let i = next.findIndex((a) => a.email && rootDomain(domainOf(a.email)) === rootDomain(fromDomain));
    if (i < 0) {
      const byName = findByCompany(next, senderName(msg.from)) || findByCompany(next, fromDomain.split(".").slice(-2)[0]);
      i = byName ? next.indexOf(byName) : -1;
    }
    if (i < 0) { summary.skipped++; continue; }
    const status = classifyReply(msg);
    const from = clean(msg.from).slice(0, 80);
    if (shouldMove(next[i].status, status)) {
      const notes = [next[i].notes, `${day}: ${status === "rejected" ? "rejection" : status} email from ${from}`].filter(Boolean).join("\n");
      next[i] = applyPatch(next[i], { status, notes }, "gmail", `email: ${clean(msg.subject).slice(0, 60)}`);
      summary.updated.push(`${next[i].company}: ${status}`);
    } else summary.skipped++;
  }
  return { apps: next, summary, seen: [...seenSet].slice(-2000) };
}

// A link shared from the phone (Web Share Target) or the bookmarklet.
export function ingestLead(apps, { url = "", title = "", text = "" }) {
  // Page titles like "Post | LinkedIn" or "(3) Home / X" carry no information.
  if (/^(\(\d+\) )?(post|home|feed|notifications)?\s*[|/]?\s*(linkedin|x)$/i.test(title.trim())) title = "";
  const shared = `${title}\n${text}`;
  url = url || (shared.match(/https?:\/\/\S+/) || [""])[0];
  if (url && apps.some((a) => a.sourceUrl === url)) return { apps, app: apps.find((a) => a.sourceUrl === url), duplicate: true };
  const source = /linkedin\.com/i.test(url) ? "LinkedIn" : /(x|twitter)\.com/i.test(url) ? "X" : PORTALS.find(([, re]) => re.test(url))?.[0] || "Web";
  const guess = shared.match(/(?:^|\s)([A-Z][\w&.-]*(?: [A-Z][\w&.-]*){0,3}) (?:is hiring|are hiring|hiring)/) ||
    shared.match(/(?:hiring|join) (?:at |us at )?@?([A-Z][\w&.-]*(?: [A-Z][\w&.-]*){0,2})/) ||
    shared.match(/at ([A-Z][\w&.-]*(?: [A-Z][\w&.-]*){0,2})/);
  const email = (shared.match(/[\w.+-]+@[\w-]+\.[\w.-]+/) || [""])[0].replace(/[.,;:)]+$/, "");
  const company = clean(guess?.[1] || "") || `${source} lead`;
  const app = createApp({
    company, status: "lead", batch: "lead", source, sourceUrl: url, email,
    post: clean(shared).slice(0, 1500), notes: guess ? "" : "Company not detected. Ask Claude to process this lead.",
  }, apps, "share");
  return { apps: [...apps, app], app, duplicate: false };
}
