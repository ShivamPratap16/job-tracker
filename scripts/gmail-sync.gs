/**
 * Job Hunt Tracker: Gmail auto-import (Google Apps Script).
 * Every 15 minutes it:
 *  - sends new job-related emails (application confirmations, replies, bounces) to your tracker,
 *  - turns each email Claude queued in the tracker into a Gmail draft with your resume attached,
 *  - marks a row "sent" once you've sent that email,
 *  - emails you a short "what to do today" summary every morning around 9 AM.
 * The only email it sends is that summary, to you. The only thing it deletes is its own drafts after Claude rewrote that email.
 *
 * Setup (once):
 *  1. Go to https://script.google.com -> New project. Paste this whole file. Save.
 *  2. Project Settings (gear) -> Script properties -> add:
 *       TRACKER_URL   = https://job-tracker-dun-sigma.vercel.app
 *       TRACKER_TOKEN = <your tracker password, the APP_TOKEN>
 *       RESUME_FILE_ID = 1wfK5fSsLVLHG2BWLt6A9vJ5JdhlaTmOP   (your resume in Google Drive; a Drive link works too)
 *  3. Back in the editor, pick the function "setup" and click Run. Allow access when Google asks.
 *     ("Google hasn't verified this app" is expected for your own script: Advanced -> Go to project.)
 * That's it. To stop: run "stop".
 */

var QUERY = [
  '(',
  'from:(linkedin.com OR naukri.com OR indeed.com OR wellfound.com OR instahyre.com OR internshala.com OR cutshort.io',
  ' OR hirist.tech OR foundit.in OR greenhouse.io OR greenhouse-mail.io OR lever.co OR myworkday.com OR ashbyhq.com',
  ' OR darwinbox.in OR smartrecruiters.com OR keka.com OR zohorecruit.com OR freshteam.com OR workablemail.com',
  ' OR pyjamahr.com OR pinpoint.email OR peopleforce.io OR unstop.com OR unstop.email)',
  ' OR subject:(application OR applying OR applied OR interview OR assessment OR shortlisted OR offer OR fresher OR backend)',
  ' OR from:mailer-daemon',
  ')',
  ' -in:sent -in:chats -category:promotions -category:social'
].join('');

function setup() {
  stop();
  ScriptApp.newTrigger('syncNow').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('morningSummary').timeBased().atHour(9).everyDays(1).inTimezone('Asia/Kolkata').create();
  // First run looks back 7 days so recent portal applications are picked up too.
  PropertiesService.getScriptProperties().setProperty('LAST_SYNC', String(Math.floor(Date.now() / 1000) - 7 * 86400));
  syncNow();
}

function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

function syncNow() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('TRACKER_URL'), token = props.getProperty('TRACKER_TOKEN');
  if (!url || !token) throw new Error('Set TRACKER_URL and TRACKER_TOKEN in Project Settings -> Script properties.');
  var since = Number(props.getProperty('LAST_SYNC') || Math.floor(Date.now() / 1000) - 86400);
  var started = Math.floor(Date.now() / 1000);

  var emails = [], me = (Session.getActiveUser().getEmail() || '').toLowerCase();
  // Overlap by an hour; the tracker ignores messages it has already seen.
  GmailApp.search(QUERY + ' after:' + (since - 3600), 0, 100).forEach(function (thread) {
    thread.getMessages().forEach(function (m) {
      if (m.getDate().getTime() / 1000 < since - 3600) return;
      if (me && m.getFrom().toLowerCase().indexOf(me) >= 0) return; // your own messages
      emails.push({
        id: m.getId(), threadId: thread.getId(), from: m.getFrom(), to: m.getTo(),
        subject: m.getSubject(), date: m.getDate().toISOString(),
        body: m.getPlainBody().slice(0, 3000)
      });
    });
  });

  if (emails.length) {
    var res = UrlFetchApp.fetch(url.replace(/\/$/, '') + '/api/ingest', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ emails: emails.slice(0, 300) })
    });
    if (res.getResponseCode() !== 200) throw new Error('Tracker said ' + res.getResponseCode() + ': ' + res.getContentText());
    console.log(res.getContentText());
  } else {
    console.log('No new job emails.');
  }
  props.setProperty('LAST_SYNC', String(started));
  syncDrafts(url.replace(/\/$/, ''), token);
}

// ---- Drafts with resume attached ----

function api_(url, token, method, path, body) {
  var res = UrlFetchApp.fetch(url + path, {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, 'X-Source': 'gmail' },
    payload: body ? JSON.stringify(body) : undefined
  });
  if (res.getResponseCode() >= 300) throw new Error('Tracker said ' + res.getResponseCode() + ': ' + res.getContentText());
  return JSON.parse(res.getContentText());
}

function resumeId_() {
  var v = PropertiesService.getScriptProperties().getProperty('RESUME_FILE_ID') || '';
  var m = v.match(/\/d\/([\w-]{20,})/) || v.match(/id=([\w-]{20,})/);
  return m ? m[1] : v.trim();
}

// Plain text -> simple HTML with clickable links (so they stay exactly as written).
function toHtml_(text) {
  var esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  esc = esc.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, function (u) { return '<a href="' + u + '">' + u + '</a>'; });
  return '<div dir="ltr">' + esc.replace(/\n/g, '<br>') + '</div>';
}

function draftExists_(id) {
  try { GmailApp.getDraft(id).getMessage(); return true; } catch (e) { return false; }
}

function syncDrafts(url, token) {
  var fileId = resumeId_();
  if (!fileId) { console.log('RESUME_FILE_ID not set; skipping drafts.'); return; }
  var apps = api_(url, token, 'get', '/api/applications').applications;

  // Who you've emailed in the last 3 days (to mark rows sent automatically).
  var sentTo = {};
  GmailApp.search('in:sent newer_than:3d', 0, 200).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      (m.getTo() + ',' + m.getCc()).toLowerCase().split(',').forEach(function (r) {
        var e = (r.match(/[\w.+-]+@[\w-]+\.[\w.-]+/) || [])[0];
        if (e && !sentTo[e]) sentTo[e] = Utilities.formatDate(m.getDate(), 'Asia/Kolkata', 'yyyy-MM-dd');
      });
    });
  });

  var updates = [], created = 0, blob = null;
  apps.forEach(function (a) {
    var u = { id: a.id };
    if (a.gmailDraftStale) {                       // Claude rewrote the email: drop the old draft
      try { GmailApp.getDraft(a.gmailDraftStale).deleteDraft(); } catch (e) {}
      u.gmailDraftStale = '';
    }
    if (a.status === 'to_send' && a.email && sentTo[a.email.toLowerCase()]) {
      u.status = 'sent'; u.sentAt = sentTo[a.email.toLowerCase()]; u.gmailDraftId = ''; u.gmailDraftUrl = '';
    } else if (a.status === 'to_send' && a.email && a.draft) {
      if (a.gmailDraftId && !draftExists_(a.gmailDraftId)) { a.gmailDraftId = ''; }   // you deleted it: make a new one
      if (!a.gmailDraftId && created < 25) {
        blob = blob || DriveApp.getFileById(fileId).getBlob();
        var d = GmailApp.createDraft(a.email, a.subject || '', a.draft, { htmlBody: toHtml_(a.draft), attachments: [blob] });
        u.gmailDraftId = d.getId();
        // Same link format Gmail itself uses for a draft: thread id in decimal + draft id.
        u.gmailDraftUrl = 'https://mail.google.com/mail/u/0/#drafts?compose=thread-f:' +
          BigInt('0x' + d.getMessage().getThread().getId()).toString() + '%2Bmsg-a:' + d.getId();
        created++;
      }
    }
    if (Object.keys(u).length > 1) updates.push(u);
  });

  if (updates.length) api_(url, token, 'patch', '/api/applications', { updates: updates });
  console.log('Drafts created: ' + created + ', rows updated: ' + updates.length);
}

// ---- Morning summary (runs daily around 9 AM IST; run it by hand to see one now) ----

function morningSummary() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('TRACKER_URL').replace(/\/$/, ''), token = props.getProperty('TRACKER_TOKEN');
  try { syncNow(); } catch (e) { console.log('Sync before summary failed: ' + e); } // freshest numbers
  var s = api_(url, token, 'get', '/api/summary');
  var me = Session.getActiveUser().getEmail();
  GmailApp.sendEmail(me, s.subject, s.text, { htmlBody: s.html, name: 'Job Tracker' });
  console.log('Sent: ' + s.subject);
}

// Run this by hand to create drafts right away instead of waiting for the next 15-minute run.
function makeDraftsNow() {
  var props = PropertiesService.getScriptProperties();
  syncDrafts(props.getProperty('TRACKER_URL').replace(/\/$/, ''), props.getProperty('TRACKER_TOKEN'));
}
