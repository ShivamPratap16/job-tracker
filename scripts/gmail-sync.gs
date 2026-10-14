/**
 * Job Hunt Tracker: Gmail auto-import (Google Apps Script).
 * Every 15 minutes it sends new job-related emails (application confirmations, replies, bounces)
 * to your tracker, which decides what to add or update. It only reads mail; it never sends or deletes anything.
 *
 * Setup (once):
 *  1. Go to https://script.google.com -> New project. Paste this whole file. Save.
 *  2. Project Settings (gear) -> Script properties -> add:
 *       TRACKER_URL   = https://job-tracker-dun-sigma.vercel.app
 *       TRACKER_TOKEN = <your tracker password, the APP_TOKEN>
 *  3. Back in the editor, pick the function "setup" and click Run. Allow access when Google asks.
 *     ("Google hasn't verified this app" is expected for your own script: Advanced -> Go to project.)
 * That's it. To stop: run "stop".
 */

var QUERY = [
  '(',
  'from:(linkedin.com OR naukri.com OR indeed.com OR wellfound.com OR instahyre.com OR internshala.com OR cutshort.io',
  ' OR hirist.tech OR foundit.in OR greenhouse.io OR greenhouse-mail.io OR lever.co OR myworkday.com OR ashbyhq.com',
  ' OR darwinbox.in OR smartrecruiters.com OR keka.com OR zohorecruit.com OR freshteam.com)',
  ' OR subject:(application OR applying OR applied OR interview OR assessment OR shortlisted OR offer OR fresher OR backend)',
  ' OR from:mailer-daemon',
  ')',
  ' -in:sent -in:chats -category:promotions -category:social'
].join('');

function setup() {
  stop();
  ScriptApp.newTrigger('syncNow').timeBased().everyMinutes(15).create();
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
}
