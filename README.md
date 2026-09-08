# SportSync – Weekly Planner

A local web app that pulls the week's sports fixtures from several sources into one
list. Click the ones you care about and they land in your calendar automatically –
via iCloud sync or as an iCal subscription in Google Calendar, Apple Calendar,
Outlook or Thunderbird – and they correct themselves when a match is postponed.

![SportSync week view](docs/screenshot.png)

<table style="padding:10px">
  <tr>
   <td><img src="docs/step-01.png" align="right" alt="2" width = auto height = auto></td>
   <td><img src="docs/step-02.png" align="right" alt="2" width = auto height = auto></td>
   <td><img src="docs/step-03.png" align="right" alt="2" width = auto height = auto></td>

  </tr>
     <tr>
   <td><img src="docs/step-04.png" align="right" alt="2" width = auto height = auto></td>
   <td><img src="docs/step-05.png" align="right" alt="2" width = auto height = auto></td>
  </tr>
</table>


*Week view with league badges, club crests and subscribed events highlighted in blue.
Dates and times follow the viewer's locale – this shot was taken in a German browser.*

Runs entirely on your own machine, **with no dependencies** – just Node.js ≥ 18.
No build step, no `npm install`, no API keys.

Times and dates follow the viewer: the browser reports its own timezone and
formatting, so the same data reads correctly in Berlin, London and New York
without any configuration.

---

## Quick start

```bash
git clone https://github.com/flykai-design/SportSync.git
cd SportSync
node server.js
```

Then open **http://localhost:3017**. That's it.

Use a different port with `PORT=8080 node server.js`.

### More convenient: the scripts in `bin/`

| Command | What it does |
|---|---|
| `bin/sportsync` | starts the server (if needed) and opens the browser |
| `bin/sportsync-stop` | stops the server |
| `bin/sportsync-calendar` | pushes ticked events into the iCloud calendar (macOS) |
| `bin/sportsync-share` | makes the calendar feed publicly reachable via Tailscale Funnel |
| `bin/sportsync-unshare` | stops that again |

The scripts locate the project folder themselves, so they keep working when you
symlink them into your `PATH`:

```bash
ln -s "$PWD/bin/sportsync" /usr/local/bin/sportsync
```

### Launching by keyboard shortcut (macOS)

The most comfortable way to run SportSync is a Shortcut – one keypress and the
week is in your browser:

1. Open the **Shortcuts** app → new shortcut
2. Add the action **Run Shell Script** and enter as the script:
   ```
   "/PATH/TO/PROJECT/bin/sportsync"
   ```
3. On the right, under **Keyboard Shortcut**, assign a key

If you created the symlink above, `sportsync` on its own is enough – the shortcut
then survives moving the project folder.

> **Why not an `.app` bundle?** If the project lives in `~/Documents` (that is, in
> iCloud), macOS denies self-built apps access to it (TCC). Terminal and Shortcuts
> hold that permission – hence this route.

---

## Sports & sources

| Sport | Source |
|---|---|
| European football leagues & cups (Bundesliga, 2. BL, DFB-Pokal, Premier League, La Liga, Serie A, Ligue 1, UCL, UEL, UECL and more) | ESPN API |
| 3. Liga | OpenLigaDB |
| Regionalliga West & Nord | FuPa API |
| NFL | ESPN API |
| NBA | ESPN API |
| Tennis (ATP & WTA) | ESPN API |
| UFC | ESPN API |
| Oktagon MMA | oktagonmma.com (embedded JSON) |
| Handball (HBL, DHB-Pokal, EHF Champions League) | sport.de (schedule pages) |
| Formula 1 (including every session) | ESPN API |

All sources are **free but unofficial** – they can change at any time. If one fails,
the app shows a banner and still delivers the rest; responses are cached server-side
for 3–12 h (on errors the last known state stays valid).

> **Handball** has no free API: OpenLigaDB ends with the 2016/17 season and ESPN does
> not carry the sport. So the schedule pages of sport.de are parsed instead. When a
> kick-off time is not settled yet, sport.de writes midnight – those matches show
> `--:--` instead of a wrong time and catch up automatically.

---

## Using it

- **‹ / ›** moves week by week, **Today** jumps back to the current week.
- **Sports are tabs** – exactly one is active. Below them, league chips for the
  selected sport.
- **Clicking a row** adds the event to your calendar (highlighted blue = included),
  clicking again removes it. This is stored server-side, so it survives restarts.
- **★ Favorites** optionally shows only the matches of your favorite clubs – across
  all sports.
- **Conference** – where several matches of one competition start at the same
  time, a bar above them stands for the whole slot (see below).
- **⚙ Settings** with four tabs: *Clubs* (search favorites), *Leagues* (grouped by
  country, on/off), *Channels* (see below), *Calendar* (status and feed address).

On narrow viewports (phones) every row wraps: time, league badge and note on top,
the pairing underneath across the full width. No sideways swiping needed, and club
names wrap to two lines rather than being truncated.

### The two filter levels

This is the one part that confuses people at first:

| Level | Where | Effect |
|---|---|---|
| **Settings** (`hiddenLeagues`) | ⚙ → Leagues | the league disappears entirely, chips included |
| **Chips** (`viewHidden`) | above the list | hides temporarily, leaves Settings untouched |

Favorites override the **Settings** (Ajax stays visible even when the Eredivisie is
switched off there) but **not the chips**: as soon as you narrow the chip selection
it applies strictly. For a pure favorites view, use the ★ chip.

League chips exist only for competitions from `SOCCER_LEAGUES`/`FUPA_COMPETITIONS`.
Competitions that arrive purely through a favorite (Club Friendly, say) deliberately
get no switch – it would have no effect.

### How favorites bypass leagues

For favorited clubs the server additionally queries ESPN's cross-competition
`soccer/all` schedule (`srcFavoriteSoccer`). That surfaces their matches even from
competitions that are not configured at all. Matches arriving from both sources are
deduplicated via the ESPN event id – the configured league wins, because it carries
the nicer league name.

---

## Where is it on? (Broadcast)

Every calendar entry carries in its note where the event can be watched:

```
Champions League
Broadcast: DAZN · Prime Video · ZDF
```

Several channels mean **"one of these"**, not "all of them show it".

The mapping lives in [`tv-rights.json`](tv-rights.json) – a hand-maintained table per
competition and country. Deliberately **no live lookup and no AI**: broadcast rights
rotate every season, and a wrong channel in your calendar is worse than none at all,
because you plan around it. A table is verifiable, correctable, and needs neither an
API key nor network access.

Empty entries are explicitly fine: then nothing is written into the event.

### Settings → Channels

- **Country** (DE / UK / US) – you only see the channels of your market. For the US,
  SportSync additionally uses ESPN's match-specific data where available.
- **Tick your own channels** – then the event names only yours. If you have none of
  the possible ones, all are still listed so you know where to look.
- The selection is stored **per country**.

### Maintaining the table

Rights reshuffled? Change one line in `tv-rights.json` and restart the server. The
`_asOf` field at the top of the file is shown in the Channels tab, so it is obvious
at a glance how old the data is.

So your own changes survive a `git pull`, put them in **`data/tv-rights.json`**:
same structure, layered on top, and only the competitions named there are replaced.

Three special cases if you extend the table:

| Sport | The key is … |
|---|---|
| Football, handball, NFL, NBA, UFC, Oktagon | the league name, exactly as in `server.js` |
| Tennis | the four Grand Slams individually, otherwise `ATP`/`WTA (other tournaments)` |
| Formula 1 | the fixed entry `Formula 1` – its "league" is the race location |

Qualifying rounds need no entry of their own: throughout the app they run under their
main competition and inherit its channels.

Keep channel names **consistent per country** – the picker in Settings is built from
them. "Sky" and "Sky Sport" would otherwise become two separate checkboxes.

---

## Conference: one entry for several matches

Eight Championship matches at 16:00 and you only want the conference? Wherever
several matches of one competition kick off at the same time, a **slim bar sits
above them** and the matches are framed as its block:

```
▏CONFERENCE · EFL CHAMPIONSHIP · 8 MATCHES · SKY              + CALENDAR
 ▏ 16:00  EFL CHAMPIONSHIP   Blackburn Rovers  VS  Middlesbrough
 ▏ 16:00  EFL CHAMPIONSHIP   Derby County      VS  Cardiff City
 ▏ …
```

Click the bar and the calendar holds a single entry instead of eight. Its note
lists the pairings it covers:

```
Champions League
Broadcast: DAZN

· Celtic – LASK Linz
· Hapoel Be'er – Sabah FK
· NEC Nijmegen – Bodo/Glimt
· Slovan Bratislava – NK Celje
```

The bar appears by itself as soon as **three matches** of one competition kick
off at the exact same time – for every competition, nothing to configure.
Matches without a settled kick-off time stay out, and qualifying rounds get
their own conference rather than joining the one of the main competition.

- The bar turns blue once it is in the calendar, and the matches beneath it are
  dimmed: they are covered. They stay clickable – if you want one of them as its
  own entry as well, that still works.
- Clicking the bar **removes the single matches** of that slot from the calendar
  – they would only duplicate it. Clicking it again does not bring them back; a
  single match is one click away.
- Conferences do not count towards the event count in the day header.
- If the whole slot is moved, the conference counts as a new entry (its id
  carries the kick-off). The old one stays in the calendar until you remove it.

### Scope and exceptions

Configured at the top of [`server.js`](server.js):

```js
const CONFERENCE_SPORTS = ['football', 'handball', 'nfl', 'basketball'];
const CONFERENCE_MIN_MATCHES = 3;

const CONFERENCE_COMPETITIONS = {
  'Premier League': { minMatches: 2 },   // own threshold
  NFL: { label: 'NFL RedZone' },         // own title for the calendar entry
  'Club Friendly': false,                // never a conference
};
```

`CONFERENCE_SPORTS` decides which sports take part at all – tennis, Formula 1
and MMA are out, "at the same time" carries no meaning there and no broadcaster
bundles them. `CONFERENCE_COMPETITIONS` holds exceptions only; the key is the
competition exactly as it is named in `SOCCER_LEAGUES` and friends. Restart the
server after changes.

A conference frequently runs on a different channel than the single match, so
[`tv-rights.json`](tv-rights.json) knows the key **`<competition> Conference`**:

```json
"Champions League": { "de": ["DAZN", "Prime Video", "ZDF"], "uk": [], "us": [] },
"Champions League Conference": { "de": ["DAZN"], "uk": [], "us": [] },
```

Without such an entry the conference inherits the channels of its competition.

---

## Calendar

### Option A: iCloud sync (recommended, works on iPhone too)

A local script writes the ticked events straight into an iCloud calendar using macOS
automation. **Nothing becomes publicly reachable** – iCloud distributes the calendar
to iPhone and iPad itself.

1. Open Calendar → **File › New Calendar › iCloud**
2. Name the calendar exactly **SportSync** (for another name, set `SPORTSYNC_CALENDAR`)
3. Run `bin/sportsync-calendar --auto`, then restart the server once

From then on the sync runs every 15 minutes and a few seconds after each change.

| What happens | Result in the calendar |
|---|---|
| Event ticked | entry is created, including a 15-minute reminder |
| Kick-off moved | the existing entry is corrected (no duplicate) |
| Tick removed | the entry disappears |

Manually: `bin/sportsync-calendar`, turn off: `bin/sportsync-calendar --auto-off`.
On the first run macOS asks once for calendar access for the terminal. The target
has to be a **normal** calendar – a *subscribed* one is read-only and cannot be
written to.

> **How SportSync recognises its own events:** the Calendar app offers no hidden
> field for a custom id. To keep the note clean, SportSync remembers the UID of
> every event it creates in `data/calendar-map.json`. If that file is lost, existing
> events are re-adopted by title and start time on the next run – so no duplicates
> appear.

### Option B: iCal subscription (Google Calendar, Apple, Outlook, Thunderbird)

The server serves a live ICS feed that any calendar app can subscribe to. The address
is shown under ⚙ → Calendar → *Show feed address*, together with step-by-step
instructions per app and a copy button:

```
http://localhost:3017/calendar/<token>.ics
```

The token is generated randomly on first start (`data/feed-token.txt`) and keeps the
feed from being discovered should the server ever be publicly reachable. The UID per
match is stable and `SEQUENCE` increments on changes – postponements update the entry
instead of duplicating it.

**What matters is where the feed is fetched from.** Some apps run on your machine and
reach `localhost` directly; the big services fetch it from their own servers and
therefore need a public address (see below):

| App | Works without sharing? | Refreshes roughly |
|---|---|---|
| Apple Calendar, location "On My Mac" | ✅ yes | every 15 min (configurable) |
| Thunderbird | ✅ yes | every 15 min (configurable) |
| Apple Calendar, location "iCloud" (→ iPhone) | ❌ needs sharing | every 15 min |
| **Google Calendar** (→ Android & Google app) | ❌ needs sharing | every 8–24 h, **not configurable** |
| Outlook web / Microsoft 365 | ❌ needs sharing | about daily |

#### Google Calendar

1. Run `bin/sportsync-share` (see below) so the feed is publicly reachable
2. Open **calendar.google.com** → in the sidebar, click **+** next to *Other calendars*
   → **From URL**
3. Paste the address → **Add calendar**

The calendar dialog in the app also offers a button that opens Google with the
address already filled in.

> Two quirks of Google: it refreshes subscribed calendars only every 8–24 hours and
> that **cannot** be configured – postponements therefore arrive late. Google also
> ignores the 15-minute reminder from the feed; set notifications once in the
> settings of the subscribed calendar instead. If you need events promptly, option A
> or Apple Calendar serves you better.

### Making the feed public (for iCloud, Google and Outlook)

`bin/sportsync-share` exposes the feed via [Tailscale Funnel](https://tailscale.com/kb/1223/funnel)
so those services can fetch it. The app then shows the public address automatically.

> The address really is reachable from the internet and protected only by the token
> in its path – do not share it. `bin/sportsync-unshare` ends this again. It can only
> be fetched while your machine is running; events already transferred stay visible
> on your devices.

---

## Customising

Everything configurable sits at the top of [`server.js`](server.js):

| What | Constant |
|---|---|
| Football leagues queried | `SOCCER_LEAGUES` |
| Leagues clubs can be favorited from | `CATALOG_LEAGUES` |
| Regionalliga (FuPa slugs) | `FUPA_COMPETITIONS` |
| Handball competitions (sport.de slugs) | `HANDBALL_COMPETITIONS` |
| Order of countries in the dialog | `COUNTRY_ORDER` |
| Misspelled club names | `TEAM_NAME_FIXES` |
| Event duration per sport | `DURATION_MIN` |
| Curated tennis tournaments | `TENNIS_TOURNAMENTS` |
| Broadcast per competition | `tv-rights.json` (separate file, see above) |
| Sports with a conference bar | `CONFERENCE_SPORTS` |
| Conference exceptions per competition | `CONFERENCE_COMPETITIONS` |

The order of leagues within a country follows the order in `SOCCER_LEAGUES` exactly.

A **third field** assigns a competition to a parent, so qualifying rounds hang off the
main competition instead of getting their own switch:

```js
['uefa.champions_qual', 'Champions League Qualifying', 'Champions League'],
```

Club names are corrected via the stable ESPN team id:

```js
const TEAM_NAME_FIXES = {
  127: 'Hamburger SV',   // ESPN says "Hamburg SV"
};
```

Restart the server after changes.

### Custom league logos

League logos come from ESPN automatically. For leagues without one (3. Liga,
Regionalliga …) you can drop your own files into `public/logos/` – details in
[public/logos/README.md](public/logos/README.md).

### Autostart at login (macOS)

Create a LaunchAgent at `~/Library/LaunchAgents/local.sportsync.plist` and adapt the
two paths to your system:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.sportsync</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>server.js</string>
  </array>
  <key>WorkingDirectory</key><string>/PATH/TO/PROJECT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/sportsync.log</string>
  <key>StandardErrorPath</key><string>/tmp/sportsync.log</string>
</dict>
</plist>
```

```bash
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/local.sportsync.plist  # on
launchctl kickstart gui/$UID/local.sportsync                               # restart
launchctl bootout   gui/$UID/local.sportsync                               # off
```

---

## Layout

```
server.js              aggregation server + API + ICS feed (no dependencies)
tv-rights.json         where each competition is broadcast (hand-maintained)
public/                frontend: index.html, app.js, style.css, logos/
bin/                   start, stop, calendar and sharing scripts
tools/sync-calendar.js macOS automation (JXA) for the iCloud calendar
data/                  runtime data – created on first start
```

`data/` holds subscriptions, favorites, channel settings, the feed token and the
mapping to calendar events – deliberately **not** in the repository.

### API

| Endpoint | Purpose |
|---|---|
| `GET /api/events?from=&to=&favs=` | events in the range (max. 31 days) |
| `GET/POST /api/subscriptions` | read/change ticked events |
| `GET /api/subscriptions/live` | subscriptions with up-to-date kick-off times |
| `GET /api/favorites`, `POST` | favorite clubs |
| `GET /api/tv`, `POST` | country and own channels |
| `GET /api/config` | league catalog for the Settings accordion |
| `GET /api/teams` | club catalog for the search |
| `GET /calendar/<token>.ics` | live ICS feed |

---

## Known limitations

- Tennis shows singles main rounds only (round of 16 through final, no qualifying or
  doubles). Where matchups are not settled, a collective entry per round and day appears.
- Tennis and Regionalliga kick-off times are often confirmed only shortly beforehand.
- ESPN usually provides TV/stream data for the US market only – for other countries
  the table in `tv-rights.json` fills that gap.
- The iCloud sync (`bin/sportsync-calendar`) is macOS-only. The rest of the app runs
  anywhere Node ≥ 18 runs.
- The broadcast table currently covers Germany well, the UK and US only partially.
  Pull requests for other countries are welcome.
- There is no access control: the server is meant to run on your own machine. Anyone
  putting it on the open internet exposes their subscriptions and favorites.

## Legal

A private project with no affiliation to ESPN, OpenLigaDB, FuPa, sport.de, Oktagon MMA
or any of the leagues and clubs shown. The data comes from freely accessible,
unofficial endpoints and is intended for **private use**. Club and league crests are
linked from the respective sources or kept in `public/logos/` – all rights remain with
their owners.

## License

[MIT](LICENSE) for the code. For data and logos, the section above applies.
