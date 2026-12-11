/**
 * Runs inside the gatesteusorcuthermomix@gmail.com account (script.google.com).
 * Every few minutes it sends new Vorwerk emails to the Supabase "ingest-email" function,
 * then moves each processed conversation out of the inbox into the "scanned" label.
 *
 * Setup: see docs/sales-app.md. Script properties needed:
 *   INGEST_URL     https://<project-ref>.supabase.co/functions/v1/ingest-email
 *   INGEST_SECRET  same value as the INGEST_SECRET secret in Supabase
 */

var SEARCH = 'in:inbox (from:vorwerk-romania@mail.usemechanic.com OR from:customercare.vorwerk.com OR from:customercare.romania@vorwerk.com)';
var LABEL = 'scanned';
var BATCH = 50; // conversations per run; the 5-minute trigger picks up the rest
var IGNORED_KEY = 'ignoredMessageIds';

function processInbox() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('INGEST_URL');
  var secret = props.getProperty('INGEST_SECRET');
  if (!url || !secret) throw new Error('Set INGEST_URL and INGEST_SECRET in Project Settings > Script properties');

  var ignored = JSON.parse(props.getProperty(IGNORED_KEY) || '[]');
  var label = GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL);
  var me = Session.getActiveUser().getEmail().toLowerCase();

  GmailApp.search(SEARCH, 0, BATCH).forEach(function (thread) {
    var processed = 0;
    var failed = 0;

    thread.getMessages().forEach(function (message) {
      var id = message.getId();
      if (ignored.indexOf(id) !== -1) return;
      if (message.getFrom().toLowerCase().indexOf(me) !== -1) return; // our own replies and forwards

      var payload = {
        messageId: id,
        threadId: thread.getId(),
        from: message.getFrom(),
        to: message.getTo(),
        cc: message.getCc(),
        subject: message.getSubject(),
        date: message.getDate().toISOString(),
        plainBody: message.getPlainBody(),
      };
      var response = UrlFetchApp.fetch(url, {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-ingest-secret': secret },
        payload: JSON.stringify(payload),
        muteHttpExceptions: true,
      });
      var result = {};
      try {
        result = JSON.parse(response.getContentText());
      } catch (e) {
        result = { ok: false, error: response.getContentText() };
      }

      if (!result.ok) {
        failed++;
        console.error('Failed ' + id + ' "' + payload.subject + '": ' + result.error);
      } else if (result.kind === 'ignored') {
        ignored.push(id); // stays in the inbox, but is not sent again
      } else {
        processed++;
      }
    });

    // Move only when something was stored and nothing failed; failures are retried next run.
    if (processed > 0 && failed === 0) {
      thread.addLabel(label);
      thread.moveToArchive();
    }
  });

  props.setProperty(IGNORED_KEY, JSON.stringify(ignored.slice(-2000)));
}

/** Run by hand after a parser fix: re-reads every email already stored in Supabase. */
function reprocessStoredEmails() {
  var props = PropertiesService.getScriptProperties();
  var response = UrlFetchApp.fetch(props.getProperty('INGEST_URL'), {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-ingest-secret': props.getProperty('INGEST_SECRET') },
    payload: JSON.stringify({ reprocessAll: true }),
    muteHttpExceptions: true,
  });
  console.log(response.getResponseCode() + ' ' + response.getContentText());
}

/** Run once by hand to start the 5-minute schedule. */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'processInbox') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('processInbox').timeBased().everyMinutes(5).create();
}
