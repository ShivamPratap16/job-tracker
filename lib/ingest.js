// Turns raw emails (sent by the Gmail Apps Script, or by Claude) and shared links into tracker changes.
// Pure functions: they take the current list and return the new list plus a summary.
import { createApp, applyPatch, slug } from "./logic.js";

const PORTALS = [
  ["LinkedIn", /linkedin\.com/i], ["Naukri", /naukri\.com|ambitionbox\.com/i], ["Indeed", /indeed\.com/i],
  ["Wellfound", /wellfound\.com|angel\.co/i], ["Instahyre", /instahyre\.com/i], ["Internshala", /internshala\.com/i],
  ["Unstop", /unstop\.(com|email)/i], ["Cutshort", /cutshort\.io/i], ["Hirist", /hirist\.(com|tech)/i],
  ["Foundit", /foundit\.in|monsterindia/i], ["Greenhouse", /greenhouse(-mail)?\.io/i], ["Lever", /lever\.co/i],
  ["Workday", /myworkday(jobs)?\.com|workday\.com/i], ["Ashby", /ashbyhq\.com/i], ["Darwinbox", /darwinbox/i],
  ["SmartRecruiters", /smartrecruiters\.com/i], ["Workable", /workable(mail)?\.com/i], ["Keka", /keka\.com/i],
  ["Zoho Recruit", /zohorecruit/i], ["Freshteam", /freshteam/i], ["PyjamaHR", /pyjamahr\.com/i],
  ["Pinpoint", /pinpoint\.email|pinpointhq/i], ["PeopleForce", /peopleforce\.io/i], ["Ceipal", /ceipal(mail)?\.com/i],
];

// Patterns that mean "you applied" (checked against the subject, then the first lines of the body).
const CONFIRM = [
  /you(?:'ve| have)? applied (?:for a job at|to) (?<company>.+?) on naukri/i,
  /you(?:'ve| have)? applied (?:to|for) (?<role>.+?) at (?<company>.+?)$/i,
  /applied successfully(?: for| to)? (?<role>.+?) at (?<company>.+?)$/i,
  /thank(?:s| you) for (?:your )?appl(?:ying|ication) to (?:the )?(?<role>.+?) (?:position|role|job) at (?<company>.+?)(?:[.!](?=\s|$)|$)/i,
  /your application was sent to (?<company>.+?)$/i,
  /your application with (?<company>.+?) for (?:the )?(?<role>.+?)$/i,
  /your application to (?<role>.+?) at (?<company>.+?)$/i,
  /your application for (?:the )?(?:job: ?|position of )?(?<role>.+?) at (?<company>.+?)(?: (?:is|has been|was|successfully)\b.*)?$/i,
  /application received\s*[-–:]\s*(?<role>.+?) at (?<company>.+?)$/i,
  /thank(?:s| you) for (?:your )?appl(?:ying|ication) for (?:the |a )?(?<role>.+?) (?:position |role )?at (?<company>.+?)(?:[.!](?=\s|$)|$)/i,
  /thank(?:s| you) for (?:your )?appl(?:ying|ication) (?:to|at|with) (?<company>.+?)(?:[.!](?=\s|$)|$)/i,
  /thank(?:s| you) for submitting your application (?:to|at) (?<company>.+?)(?:[.!](?=\s|$)|$)/i,
  /(?:next step|update)s? for your application at (?<company>.+?)$/i,
  /we(?:'ve| have) received your application(?: for (?:the )?(?<role>.+?))?(?: at (?<company>.+?))?(?:[.!](?=\s|$)|$)/i,
  /your application has been submitted to (?<company>.+?)$/i,
  /first step towards a career at (?<company>.+?) by applying/i,
  /thank(?:s| you) for (?:your )?appl(?:ying|ication)/i, // company comes from the body or the sender
];
// Not applications: digests, ads, unfinished applications, "viewed" notices.
const IGNORE = /jobs? (?:you may|for you|alert|recommend)|new jobs|is hiring|apply now|job matches|people viewed|similar jobs|newsletter|could(?:'ve| have) applied|complete your application|finish your application|stay in draft|reviews? (?:&|and) salar|application was viewed|has a status they never show/i;

const REJECT = /unfortunately|not (?:be )?(?:moving|proceed)|won't be able to proceed|regret|no (?:current )?openings|not (?:been )?shortlisted|other candidates|direction that better fits|position (?:has been|is) filled|not a fit|decided not to/i;
const INTERVIEW = /interview|schedul|assessment|assignment|test link|hackerearth|coding (?:test|round)|technical round|shortlisted|next steps?|availability|call with/i;
// Inside an automatic confirmation only strong signals count ("next steps" appears in most of them).
const INTERVIEW_STRONG = /hackerearth|online (?:test|assessment)|coding (?:test|assessment)|move you to the next stage|interview (?:invite|invitation|scheduled)|schedule (?:an |your )?interview/i;
const OFFER = /offer letter|pleased to offer|job offer|offer of employment/i;
const GENERIC_DOMAINS = /^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|rediffmail|proton(mail)?)\./i;

const RANK = { lead: 0, to_send: 0, sent: 1, applied: 1, replied: 2, interview: 3, offer: 4 };

const clean = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
  .replace(/\s+/g, " ").replace(/^["'“\s]+|["'”.!,:;\s]+$/g, "").trim();
const domainOf = (addr) => (String(addr).match(/@([\w.-]+)/) || [])[1]?.toLowerCase() || "";
const rootDomain = (d) => d.split(".").slice(-2).join(".");
const isPortal = (s) => PORTALS.some(([, re]) => re.test(s));

export function portalOf(msg) {
  const hay = `${msg.from} ${msg.body || ""}`.slice(0, 4000);
  return (PORTALS.find(([, re]) => re.test(msg.from)) || PORTALS.find(([, re]) => re.test(hay)) || [null])[0];
}

export function cleanCompany(s) {
  let c = clean(s)
    .split(/(?<!\b(?:Pvt|Ltd|Inc|Co|Corp|Pte|LLC|St))\.\s|!\s|\s+(?:is received|has been|successfully|for an opportunity|on naukri|however|by applying)\b/i)[0]
    .replace(/\s+-\s+.*$/, "");
  c = clean(c);
  if (/^(us|our team|the team|a job|an? opportunity)$/i.test(c) || c.length < 2 || /@/.test(c)) return "";
  return c.slice(0, 80);
}

export function cleanRole(s) {
  let r = clean(s).replace(/^(?:the |our |a |an |job: ?|position of |role of )+/i, "")
    .split(/\s*\((?:job number|req)|\.\s|"|\s+position$|\s+role$/i)[0];
  r = clean(r);
  return /^(job|role|position|opportunity)$/i.test(r) ? "" : r.slice(0, 100);
}

// Company named in a confirmation body, e.g. "your interest in Linde!" or "joining our teams ... part of Ubisoft."
function companyFromBody(body) {
  const m = String(body || "").match(/(?:interest in|part of|career at|applying to|application to|applying for a job at|here at|position at|role at) ([A-Z][\w&.'\- ]{1,50}?)(?:[!.,]| for | on |$)/);
  return m ? cleanCompany(m[1]) : "";
}

// "Light & Wonder <lnw@myworkday.com>" -> "Light & Wonder"; "elevate@careers.linde.com" -> "Linde".
function companyFromSender(from) {
  const name = clean(String(from).replace(/<.*>/, "")).replace(/\b(hiring|talent|recruit\w*|careers?|hr|team|jobs?|no-?reply|notifications?)\b/gi, "").trim();
  if (name && !/@/.test(name) && !isPortal(from)) return cleanCompany(name);
  const d = domainOf(from);
  if (!d || GENERIC_DOMAINS.test(d) || isPortal(d)) return "";
  const base = rootDomain(d).split(".")[0];
  return base.charAt(0).toUpperCase() + base.slice(1);
}

export function parseConfirmation(msg) {
  const subject = clean(msg.subject).replace(/^(re|fwd?):\s*/i, "");
  const body = String(msg.body || "");
  if (IGNORE.test(subject) || IGNORE.test(body.slice(0, 200))) return null;
  // "Pvt. Ltd." is not a sentence end.
  const lines = [subject.replace(/^[^,]{1,30}, /, "").replace(/\b(Pvt|Ltd|Inc|Co|Corp|Pte|LLC)\./g, "$1"), ...body.replace(/\b(Pvt|Ltd|Inc|Co|Corp|Pte|LLC)\./g, "$1").split(/\n+|(?<=[.!?])\s+/).map(clean).filter(Boolean).slice(0, 8)];
  for (const text of lines) {
    for (const re of CONFIRM) {
      const m = text.match(re);
      if (!m) continue;
      const g = m.groups || {};
      let role = cleanRole(g.role || "");
      let company = cleanCompany(g.company || "");
      // "HackerRank - Forward Deployed Engineer": company before the dash, role after.
      const dash = clean(g.company || "").match(/^(.+?)\s+-\s+(.+)$/);
      if (dash && !role) role = cleanRole(dash[2]);
      company = company || companyFromBody(body) || companyFromSender(msg.from);
      if (!company) continue;
      if (!role) {
        const r = body.match(/(?:for the|for a|for|position of) (?:position of )?([A-Z][\w&/+,()\- ]{2,60}?) (?:role|position|job)\b/);
        role = r ? cleanRole(r[1]) : "";
      }
      return { company, role, portal: portalOf(msg) };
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

function classifyConfirmation(msg) {
  const text = `${msg.subject} ${msg.body || ""}`.slice(0, 3000);
  if (OFFER.test(text)) return "offer";
  if (REJECT.test(text)) return "rejected";
  if (INTERVIEW_STRONG.test(text)) return "interview";
  return "applied";
}

function findByCompany(apps, company) {
  const s = slug(company);
  if (!s) return undefined;
  return apps.find((a) => slug(a.company) === s) ||
    apps.find((a) => s.length > 3 && slug(a.company).length > 3 && (slug(a.company).startsWith(s + "-") || s.startsWith(slug(a.company) + "-") || slug(a.company).startsWith(s) || s.startsWith(slug(a.company))));
}

// An email from a company's own domain that we cold-emailed (e.g. hr@radixweb.com) belongs to that row.
function findByDomain(apps, from) {
  const d = domainOf(from);
  if (!d || GENERIC_DOMAINS.test(d) || isPortal(d)) return undefined;
  return apps.find((a) => a.email && rootDomain(domainOf(a.email)) === rootDomain(d));
}

function shouldMove(current, next) {
  if (next === "rejected" || next === "bounced") return !["offer", "rejected", "bounced", "closed"].includes(current);
  return (RANK[next] ?? 0) > (RANK[current] ?? 0);
}

const sameRole = (a, b) => !a || !b || slug(a) === slug(b);

// msgs: [{id, threadId, from, to, subject, date (ISO), body}]
export function ingestEmails(apps, msgs, seen = []) {
  const next = [...apps];
  const seenSet = new Set(seen);
  const summary = { created: [], updated: [], skipped: 0 };
  const sorted = [...msgs].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const note = (i, text) => { next[i] = applyPatch(next[i], { notes: [next[i].notes, text].filter(Boolean).join("\n") }, "gmail"); };

  for (const msg of sorted) {
    if (!msg.id || seenSet.has(msg.id)) { summary.skipped++; continue; }
    seenSet.add(msg.id);
    const day = String(msg.date || "").slice(0, 10) || undefined;
    const link = msg.threadId ? `https://mail.google.com/mail/u/0/#all/${msg.threadId}` : "";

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

    // 2. "You applied" confirmation (portal or company ATS), possibly carrying a rejection or test invite.
    if (IGNORE.test(clean(msg.subject)) || IGNORE.test(String(msg.body || "").slice(0, 200))) { summary.skipped++; continue; }
    const conf = parseConfirmation(msg);
    if (conf) {
      const status = classifyConfirmation(msg);
      const byDomain = findByDomain(next, msg.from);
      const near = (a) => {
        const role = a.role === "Backend Developer (fresher/intern)" ? "" : a.role;
        if (role && conf.role) return slug(role) === slug(conf.role);
        // One side has no role: same application only if the emails are a few days apart, or it's an unsent/cold-email row.
        if (status !== "applied" || ["lead", "to_send", "sent"].includes(a.status) || !a.sentAt || !day) return true;
        return Math.abs(new Date(a.sentAt) - new Date(day)) <= 3 * 86400e3;
      };
      const sameName = (a) => slug(a.company) === slug(conf.company) || a === findByCompany([a], conf.company);
      const candidates = next.filter((a) => sameName(a) && near(a));
      const match = byDomain || candidates.find((a) => a.role && conf.role && slug(a.role) === slug(conf.role)) || candidates.at(-1);
      if (match) {
        const i = next.indexOf(match);
        const patch = {};
        if (shouldMove(match.status, status)) patch.status = status;
        else if (match.status === "lead" || match.status === "to_send") patch.status = "applied";
        if (patch.status === "applied" && !match.sentAt) patch.sentAt = day;
        if (!match.role && conf.role) patch.role = conf.role;
        if (!match.link && link) patch.link = link;
        if (Object.keys(patch).length) {
          next[i] = applyPatch(match, patch, "gmail", `email: ${clean(msg.subject).slice(0, 60)}`);
          if (patch.status) summary.updated.push(`${match.company}: ${patch.status}`);
          else summary.skipped++;
        } else summary.skipped++;
        if (byDomain && status === "applied" && match.status === "sent") note(i, `${day}: automatic acknowledgment received`);
        continue;
      }
      const app = createApp({
        company: conf.company, role: conf.role || "", status, sentAt: day, batch: "portal",
        source: conf.portal || "Company site", link, externalKey: msg.id, email: "",
      }, next, "gmail");
      next.push(app);
      summary.created.push(`${app.company}${app.role ? " – " + app.role : ""} (${app.source}${status !== "applied" ? ", " + status : ""})`);
      continue;
    }

    // 3. A reply from a company we applied to or emailed.
    const fromDomain = domainOf(msg.from);
    if (!fromDomain || GENERIC_DOMAINS.test(fromDomain) || isPortal(msg.from)) { summary.skipped++; continue; }
    let i = next.indexOf(findByDomain(next, msg.from));
    if (i < 0) {
      const name = slug(companyFromSender(msg.from));
      i = name ? next.findIndex((a) => slug(a.company) === name) : -1;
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
  return { apps: next, summary, seen: [...seenSet].slice(-3000) };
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
