/**
 * Runs in Alina's personal Google account (the one with the "Echipa" contact label), as its own
 * Apps Script project. Sends the names and emails of the contacts labelled "Echipa" to the Supabase
 * ingest function, which gives each consultant access to their own sales.
 *
 * Script properties needed (same values as the Gmail script):
 *   INGEST_URL, INGEST_SECRET
 */

var TEAM_LABEL = 'Echipa';

/** Run by hand any time the Echipa label changes; also runs every morning after installTrigger. */
function syncTeamContacts() {
  var groups = People.ContactGroups.list({ pageSize: 1000 }).contactGroups || [];
  var group = groups.filter(function (g) {
    return (g.formattedName || g.name) === TEAM_LABEL;
  })[0];
  if (!group) throw new Error('No contact label named "' + TEAM_LABEL + '"');

  var resourceNames = People.ContactGroups.get(group.resourceName, { maxMembers: 2000 }).memberResourceNames || [];
  var members = [];
  for (var i = 0; i < resourceNames.length; i += 200) {
    var batch = People.People.getBatchGet({
      resourceNames: resourceNames.slice(i, i + 200),
      personFields: 'names,emailAddresses',
    });
    (batch.responses || []).forEach(function (r) {
      var person = r.person || {};
      members.push({
        name: person.names && person.names.length ? person.names[0].displayName : '',
        emails: (person.emailAddresses || []).map(function (e) {
          return e.value;
        }),
      });
    });
  }

  var props = PropertiesService.getScriptProperties();
  var response = UrlFetchApp.fetch(props.getProperty('INGEST_URL'), {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-ingest-secret': props.getProperty('INGEST_SECRET') },
    payload: JSON.stringify({ syncTeam: members }),
    muteHttpExceptions: true,
  });
  console.log('Sent ' + members.length + ' contacts. ' + response.getResponseCode() + ' ' + response.getContentText());
}

/** Run once by hand to sync every morning at 7. */
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncTeamContacts') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncTeamContacts').timeBased().everyDays(1).atHour(7).create();
}
