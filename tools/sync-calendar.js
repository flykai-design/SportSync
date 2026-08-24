// Writes the events ticked in SportSync into a calendar of the Calendar app.
// Runs through macOS automation (JXA) - nothing is put on the network.
// Invoked by bin/sportsync-calendar.
//
// Recognition: the Calendar app offers no hidden field to store our match id in.
// It therefore used to sit visibly in the notes ("[sportsync:...]"). Instead we
// now remember the UID that the Calendar app assigns to every event in a file of
// our own - which keeps the note clean. Legacy entries carrying the old marker
// are adopted on the first run.
function run(argv) {
  ObjC.import('Foundation');

  const jsonPath = argv[0];
  const calName = argv[1] || 'SportSync';
  const mapPath = argv[2]; // data/calendar-map.json - match id -> calendar UID

  function readJson(filePath) {
    if (!filePath) return null;
    const raw = $.NSString.stringWithContentsOfFileEncodingError(
      $(filePath),
      $.NSUTF8StringEncoding,
      null
    );
    if (!raw) return null;
    try {
      return JSON.parse(raw.js);
    } catch (e) {
      return null;
    }
  }

  function writeJson(filePath, obj) {
    if (!filePath) return;
    const text = $.NSString.alloc.initWithUTF8String(JSON.stringify(obj, null, 2) + '\n');
    text.writeToFileAtomicallyEncodingError($(filePath), true, $.NSUTF8StringEncoding, null);
  }

  const wanted = readJson(jsonPath);
  if (!wanted) throw new Error('Data file not readable: ' + jsonPath);

  const Cal = Application('Calendar');
  const candidates = Cal.calendars.whose({ name: calName })();
  if (!candidates.length) {
    throw new Error(
      `Calendar "${calName}" not found. Please create a calendar with exactly this ` +
        `name under iCloud in the Calendar app.`
    );
  }
  // A subscribed calendar is read-only - catch that up front, otherwise the
  // write attempt fails later with a cryptic message
  const cal =
    candidates.find((c) => {
      try {
        return c.writable() === true;
      } catch (e) {
        return false;
      }
    }) || null;

  if (!cal) {
    throw new Error(
      `The calendar "${calName}" is read-only - probably a subscription. Please ` +
        `remove the subscription and create a normal iCloud calendar with this name.`
    );
  }

  // Bulk queries instead of individual access: one Apple event per property for
  // the whole calendar is many times faster than 50 separate ones.
  const events = cal.events;
  const uids = events.uid();
  const summaries = events.summary();
  const descriptions = events.description();
  const starts = events.startDate();

  const map = readJson(mapPath) || {}; // match id -> calendar UID
  const byUid = {};
  const legacyMarker = {}; // legacy: match id -> [index, ...]
  const byTitleAndStart = {}; // "title|start" -> index, for a lost map file

  for (let i = 0; i < uids.length; i++) {
    byUid[uids[i]] = i;
    const m = (descriptions[i] || '').match(/\[sportsync:([^\]]+)\]/);
    if (m) {
      if (!legacyMarker[m[1]]) legacyMarker[m[1]] = [];
      legacyMarker[m[1]].push(i);
    }
    const key = summaries[i] + '|' + new Date(starts[i]).getTime();
    if (!(key in byTitleAndStart)) byTitleAndStart[key] = i;
  }

  let created = 0;
  let updated = 0;
  let removed = 0;
  let duplicates = 0;
  let adopted = 0;
  const seen = {};
  const claimed = {}; // index -> match id, for the clean-up at the end
  const nextMap = {};

  for (const w of wanted) {
    if (seen[w.id]) continue; // the same id twice in the list
    seen[w.id] = true;

    const start = new Date(w.start);
    const end = new Date(start.getTime() + w.durationMin * 60000);
    const summary = w.summary;
    // The server builds the note (competition, broadcast, conference pairings);
    // the fallback keeps this script working against an older server.
    const note = w.note || w.league + (w.tv ? '\nBroadcast: ' + w.tv : '');

    // Lookup order: remembered UID -> legacy entry with marker -> same event
    // (title and start time). The last step covers a lost map file - without it
    // every match would be duplicated.
    let index = -1;
    if (map[w.id] !== undefined && byUid[map[w.id]] !== undefined) {
      index = byUid[map[w.id]];
    } else if (legacyMarker[w.id] && legacyMarker[w.id].length) {
      index = legacyMarker[w.id][0];
      adopted++;
      // Clear duplicates from earlier runs
      for (const surplus of legacyMarker[w.id].slice(1)) {
        events[surplus].delete();
        duplicates++;
      }
      legacyMarker[w.id] = [];
    } else {
      const key = summary + '|' + start.getTime();
      if (byTitleAndStart[key] !== undefined && claimed[byTitleAndStart[key]] === undefined) {
        index = byTitleAndStart[key];
        adopted++;
      }
    }

    if (index >= 0) {
      const existing = events[index];
      claimed[index] = w.id;
      nextMap[w.id] = uids[index];
      let changed = false;
      if (existing.startDate().getTime() !== start.getTime()) {
        existing.startDate = start;
        changed = true;
      }
      if (existing.endDate().getTime() !== end.getTime()) {
        existing.endDate = end;
        changed = true;
      }
      if (existing.summary() !== summary) {
        existing.summary = summary;
        changed = true;
      }
      // This also clears the old "[sportsync:...]" marker
      if (existing.description() !== note) {
        existing.description = note;
        changed = true;
      }
      if (changed) updated++;
    } else {
      const ev = Cal.Event({
        summary: summary,
        startDate: start,
        endDate: end,
        description: note,
      });
      cal.events.push(ev);
      // remind 15 minutes beforehand
      ev.displayAlarms.push(Cal.DisplayAlarm({ triggerInterval: -15 }));
      try {
        nextMap[w.id] = ev.uid();
      } catch (e) {
        // Without a UID the next run finds the event by title and start time
      }
      created++;
    }
  }

  // Remove unticked matches from the calendar again. Only what demonstrably
  // belongs to us is touched - via the remembered UID or the old marker.
  const ours = {};
  for (const id in map) {
    if (byUid[map[id]] !== undefined) ours[byUid[map[id]]] = true;
  }
  for (const id in legacyMarker) {
    for (const i of legacyMarker[id]) ours[i] = true;
  }
  for (const i in ours) {
    if (claimed[i] !== undefined) continue; // belongs to an active subscription
    events[i].delete();
    removed++;
  }

  writeJson(mapPath, nextMap);

  return JSON.stringify({
    created,
    updated,
    removed,
    duplicates,
    adopted,
    total: Object.keys(seen).length,
  });
}
