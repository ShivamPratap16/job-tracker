import { test } from "node:test";
import assert from "node:assert/strict";
import { ingestEmails, ingestLead, parseConfirmation } from "../lib/ingest.js";
import seed from "../data/seed.js";

const base = () => structuredClone(seed);
let n = 0;
const mail = (from, subject, body = "", date = "2026-10-15T05:00:00Z") => ({ id: `m${++n}`, threadId: `t${n}`, from, subject, body, date });

test("portal confirmations become 'applied' rows with the portal as source", () => {
  const { apps, summary } = ingestEmails(base(), [
    mail("LinkedIn <jobs-noreply@linkedin.com>", "Shivam, your application was sent to Razorpay", "Your application was sent to Razorpay\nBackend Engineer\nBengaluru"),
    mail("Naukri <info@naukri.com>", "You have applied to Java Developer at Zeta Suite", ""),
    mail("Postman Hiring <no-reply@us.greenhouse-mail.io>", "Thank you for applying to the Software Engineer I position at Postman", ""),
    mail("Indeed <indeedapply@indeed.com>", "Indeed Application: Backend Developer", "Your application has been submitted to Acko"),
    mail("Careers <careers@freshworks.com>", "Thanks for applying to Freshworks", ""),
  ]);
  const by = (c) => apps.find((a) => a.company === c);
  assert.deepEqual(summary.created, ["Razorpay (LinkedIn)", "Zeta Suite – Java Developer (Naukri)", "Postman – Software Engineer I (Greenhouse)", "Acko (Indeed)", "Freshworks (Company site)"]);
  assert.equal(by("Zeta Suite").role, "Java Developer");
  assert.equal(by("Postman").role, "Software Engineer I");
  assert.equal(by("Razorpay").status, "applied");
  assert.equal(by("Razorpay").sentAt, "2026-10-15");
  assert.match(by("Razorpay").link, /mail\.google\.com/);
  assert.equal(by("Razorpay").followUpDue, undefined); // no follow-up nagging for portal applications
});

test("job alerts and recommendations are ignored", () => {
  const { summary } = ingestEmails(base(), [
    mail("LinkedIn <jobalerts-noreply@linkedin.com>", "New jobs similar to Backend Developer", ""),
    mail("Naukri <info@naukri.com>", "Jobs you may be interested in", ""),
    mail("LinkedIn <jobs-noreply@linkedin.com>", "Razorpay is hiring: apply now", ""),
  ]);
  assert.equal(summary.created.length + summary.updated.length, 0);
});

test("same email twice is processed once", () => {
  const m = mail("LinkedIn <jobs-noreply@linkedin.com>", "Shivam, your application was sent to CRED", "");
  const first = ingestEmails(base(), [m]);
  const again = ingestEmails(first.apps, [m], first.seen);
  assert.equal(again.summary.created.length, 0);
  assert.equal(again.apps.length, first.apps.length);
});

test("replies from a company we cold-emailed update its status", () => {
  const { apps, summary } = ingestEmails(base(), [
    mail("Priya <priya.k@ksolves.com>", "Re: Backend Developer (Fresher 2026) for Ksolves", "Hi Shivam, we'd like to schedule a technical interview this Friday."),
    mail("HR <hr@systango.com>", "Re: Backend Developer", "Unfortunately we are not moving forward at this time."),
    mail("Rapidops <talent@rapidops.com>", "Re: application", "Thanks Shivam, we have received your email and will get back."),
  ]);
  const by = (id) => apps.find((a) => a.id === id);
  assert.equal(by("ksolves").status, "interview");
  assert.equal(by("systango").status, "rejected");
  assert.equal(by("rapidops").status, "replied");
  assert.match(by("ksolves").notes, /interview email from Priya/);
  assert.equal(by("ksolves").history.at(-1).source, "gmail");
  assert.equal(summary.updated.length, 3);
});

test("status never moves backwards", () => {
  const apps = base();
  apps.find((a) => a.id === "ksolves").status = "interview";
  const r = ingestEmails(apps, [mail("HR <hr@ksolves.com>", "Re: hello", "Thanks for your email.")]);
  assert.equal(r.apps.find((a) => a.id === "ksolves").status, "interview");
});

test("bounces mark the emailed address as bounced", () => {
  const { apps } = ingestEmails(base(), [
    mail("Mail Delivery Subsystem <mailer-daemon@googlemail.com>", "Delivery Status Notification (Failure)",
      "Your message wasn't delivered to hr@tecorb.com because the address couldn't be found."),
  ]);
  assert.equal(apps.find((a) => a.id === "tecorb").status, "bounced");
});

test("unrelated mail and personal addresses are skipped", () => {
  const { summary } = ingestEmails(base(), [
    mail("Friend <someone@gmail.com>", "Re: Backend Developer", "lol"),
    mail("Swiggy <noreply@swiggy.in>", "Your order is on the way", ""),
  ]);
  assert.equal(summary.created.length + summary.updated.length, 0);
});

test("a confirmation for a saved lead upgrades the lead instead of duplicating it", () => {
  let apps = ingestLead(base(), { url: "https://x.com/a/status/1", text: "Juspay is hiring backend interns! DM or mail hiring@juspay.in" }).apps;
  const r = ingestEmails(apps, [mail("Juspay Careers <careers@juspay.in>", "Thank you for applying to Juspay", "")]);
  const j = r.apps.filter((a) => a.company === "Juspay");
  assert.equal(j.length, 1);
  assert.equal(j[0].status, "applied");
});

test("shared posts become leads with source, email and company guess", () => {
  const li = ingestLead(base(), { title: "Post | LinkedIn", text: "Groww is hiring SDE-1 Backend (2026 grads). Send CV to campus@groww.in https://www.linkedin.com/posts/abc" });
  assert.equal(li.app.company, "Groww");
  assert.equal(li.app.source, "LinkedIn");
  assert.equal(li.app.email, "campus@groww.in");
  assert.equal(li.app.sourceUrl, "https://www.linkedin.com/posts/abc");
  const x = ingestLead(li.apps, { url: "https://x.com/someone/status/42", text: "we're looking for backend folks, dm me" });
  assert.equal(x.app.company, "X lead");
  assert.equal(x.app.source, "X");
  const dup = ingestLead(x.apps, { url: "https://x.com/someone/status/42" });
  assert.equal(dup.duplicate, true);
});

test("parseConfirmation reads the body when the subject is generic", () => {
  const c = parseConfirmation({ from: "no-reply@lever.co", subject: "Application received", body: "Thank you for applying for the Backend Engineer role at Setu.\nWe will review..." });
  assert.deepEqual({ company: c.company, role: c.role, portal: c.portal }, { company: "Setu", role: "Backend Engineer", portal: "Lever" });
});

test("generic page titles are not stored as post text", () => {
  const r = ingestLead(base(), { title: "Post | LinkedIn", text: "Zomato is hiring", url: "https://www.linkedin.com/posts/q" });
  assert.equal(r.app.post, "Zomato is hiring");
});

// Regression cases taken from real confirmation emails (Oct 2026).
test("real-world: LinkedIn + company ATS emails for one application become one row", () => {
  const { apps } = ingestEmails(base(), [
    mail("jobs-noreply@linkedin.com", "Shivam, your application was sent to Swiggy", "Your application was sent to Swiggy", "2026-10-09T22:00:30Z"),
    mail("notification@careers.swiggy.in", "Welcome! Your Application for Software Dev Engineer I at SWIGGY is Received", "Dear Shivam, Thank you for applying", "2026-10-09T22:00:58Z"),
  ]);
  const rows = apps.filter((a) => /swiggy/i.test(a.company));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].role, "Software Dev Engineer I");
});

test("real-world: a later rejection updates the earlier LinkedIn application", () => {
  const { apps } = ingestEmails(base(), [
    mail("jobs-noreply@linkedin.com", "Shivam, your application was sent to Verloop.io", "", "2026-09-29T10:06:00Z"),
    mail("mrugal.raut@verloop.pyjamahr.com", "Thank you for applying with Verloop.io", "Thank you for giving us the opportunity to consider you. Unfortunately, we will not be moving forward", "2026-10-13T11:17:26Z"),
  ]);
  const rows = apps.filter((a) => /verloop/i.test(a.company));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "rejected");
});

test("real-world: rejections and test invites inside confirmations, Pvt. Ltd names, sender-only companies", () => {
  const { apps } = ingestEmails(base(), [
    mail("no-reply@stripe.com", "Your application for our Software Engineer, Intern role at Stripe", "Thank you so much for your application. Unfortunately we are going in a direction that better fits"),
    mail("rutuja.nerkar_ch@external.swiggy.in", "Your application with Swiggy for SDE I - Golang + AI", "We have received your application and are pleased to move you to the next stage. An online HackerEarth assessment"),
    mail("notification@smartrecruiters.com", "Thank you for applying to Vivify Healthcare Pvt. Ltd.", ""),
    mail("elevate@careers.linde.com", "Careers at Linde - Your application", "Thank you for your interest in Linde! We have received your application"),
  ]);
  const by = (re) => apps.find((a) => re.test(a.company));
  assert.equal(by(/stripe/i).status, "rejected");
  assert.equal(by(/stripe/i).role, "Software Engineer, Intern");
  assert.equal(by(/swiggy/i).status, "interview");
  assert.equal(by(/vivify/i).company, "Vivify Healthcare Pvt Ltd");
  assert.equal(by(/linde/i).company, "Linde");
});

test("real-world: reminders, digests and 'viewed' notices are not applications", () => {
  const { summary } = ingestEmails(base(), [
    mail("talentjourney@brillio.com", "Brillio: Complete Your Application – We Look Forward to Moving Ahead", "Thank you for applying to Brillio"),
    mail("reviews@ambitionbox.com", "Reviews & Salaries of Capgemini, and Other Companies you Applied to", ""),
    mail("jobs-noreply@linkedin.com", "Your application was viewed by Asymmetric Labs", ""),
    mail("jobalerts@alerts.hireft.com", "Our AI could've applied to 144 jobs for you today", ""),
  ]);
  assert.equal(summary.created.length + summary.updated.length, 0);
});

test("real-world: an auto-acknowledgment of a cold email doesn't create a new row", () => {
  const { apps, summary } = ingestEmails(base(), [
    mail("haimanty.sarkar@radixweb.com", "We have received your application", "Thank you for your application. We appreciate your interest in RADIX SOFTWARE SERVICES PRIVATE LIMITED."),
  ]);
  assert.equal(summary.created.length, 0);
  assert.match(apps.find((a) => a.id === "radixweb").notes, /acknowledgment/);
});
