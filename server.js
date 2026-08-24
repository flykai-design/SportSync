// SportSync – aggregation server
// Runs without dependencies on Node.js >= 18 (uses the built-in fetch).
// Start: node server.js  →  http://localhost:3017

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3017;
const PUBLIC_DIR = path.join(__dirname, 'public');
// All timestamps are handled in UTC; this is only the display hint the calendar
// client uses. Taken from the machine SportSync runs on, overridable via TZ.
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

// ---------------------------------------------------------------------------
// Source configuration
// ---------------------------------------------------------------------------

// ESPN league codes for European football (path under /sports/soccer/)
const SOCCER_LEAGUES = [
  ['ger.1', 'Bundesliga'],
  ['ger.2', '2. Bundesliga'],
  ['ger.dfb_pokal', 'DFB-Pokal'],
  ['ger.super_cup', 'Franz-Beckenbauer-Supercup'],
  ['eng.1', 'Premier League'],
  ['eng.2', 'EFL Championship'],
  ['eng.fa', 'FA Cup'],
  ['eng.league_cup', 'EFL Cup'],
  ['esp.1', 'La Liga'],
  ['esp.copa_del_rey', 'Copa del Rey'],
  ['ita.1', 'Serie A'],
  ['ita.coppa_italia', 'Coppa Italia'],
  ['fra.1', 'Ligue 1'],
  ['fra.coupe_de_france', 'Coupe de France'],
  ['ned.1', 'Eredivisie'],
  ['ned.cup', 'KNVB Beker'],
  ['sco.1', 'Scottish Premiership'],
  ['sco.tennents', 'Scottish Cup'],
  // Austria: ESPN only carries the league, not the ÖFB Cup
  ['aut.1', 'Austrian Bundesliga'],
  ['sco.cis', 'Scottish League Cup'],
  ['por.1', 'Liga Portugal'],
  ['por.taca.portugal', 'Taça de Portugal'],
  ['sui.1', 'Swiss Super League'],
  ['tur.1', 'Süper Lig'],
  // Third field = parent competition: qualifying rounds get no switch of their
  // own but hang off the main competition. They stay distinguishable in the
  // badge, but are filtered together.
  ['uefa.champions', 'Champions League'],
  ['uefa.champions_qual', 'Champions League Qualifying', 'Champions League'],
  ['uefa.europa', 'Europa League'],
  ['uefa.europa_qual', 'Europa League Qualifying', 'Europa League'],
  ['uefa.europa.conf', 'Conference League'],
  ['uefa.europa.conf_qual', 'Conference League Qualifying', 'Conference League'],
  ['uefa.super_cup', 'UEFA Super Cup'],
];

// Only for the club search in Settings: clubs from these leagues can be
// favorited even if the league above is not queried. The server then fetches a
// favorite's matches across all competitions (see srcFavoriteSoccer).
const CATALOG_LEAGUES = [
  ['ger.1', 'Bundesliga'],
  ['ger.2', '2. Bundesliga'],
  ['eng.1', 'Premier League'],
  ['eng.2', 'Championship'],
  ['esp.1', 'La Liga'],
  ['ita.1', 'Serie A'],
  ['fra.1', 'Ligue 1'],
  ['ned.1', 'Eredivisie'],
  ['por.1', 'Liga Portugal'],
  ['bel.1', 'Belgian Pro League'],
  ['aut.1', 'Austrian Bundesliga'],
  ['sui.1', 'Swiss Super League'],
  ['tur.1', 'Süper Lig'],
  ['sco.1', 'Scottish Premiership'],
  ['gre.1', 'Greek Super League'],
  ['den.1', 'Danish Superliga'],
  ['nor.1', 'Eliteserien'],
  ['swe.1', 'Allsvenskan'],
  ['uefa.champions', 'Champions League'],
  ['uefa.europa', 'Europa League'],
  ['uefa.europa.conf', 'Conference League'],
];

// FuPa competition slugs for the Regionalliga
const FUPA_COMPETITIONS = [
  ['regionalliga-west', 'Regionalliga West'],
  ['regionalliga-nord', 'Regionalliga Nord'],
];

// Several matches of one competition at the same time: SportSync adds one row
// standing for the whole slot - tick it and the calendar holds a single entry
// instead of six. This applies to every competition of these sports, no list to
// maintain. Tennis, Formula 1 and MMA are out: there "at the same time" carries
// no meaning - no broadcaster bundles them.
const CONFERENCE_SPORTS = ['football', 'handball', 'nfl', 'basketball'];

// From how many simultaneous matches the row appears
const CONFERENCE_MIN_MATCHES = 3;

// Exceptions per competition, everything optional:
//   minMatches - own threshold
//   label      - own title for the row, default `<competition> Conference`
//   false      - no conference for this competition
// The key is the competition exactly as it is named above. Qualifying rounds are
// grouped separately from their main competition, and a conference can have a
// channel of its own in tv-rights.json under `<competition> Conference`.
const CONFERENCE_COMPETITIONS = {
  'Conference League': { label: 'Conference League - all matches' },
};

// ---------------------------------------------------------------------------
// Cache (in-memory, with stale-on-error)
// ---------------------------------------------------------------------------

const cache = new Map();

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() < hit.expires) return hit.data;
  try {
    const data = await fn();
    cache.set(key, { expires: Date.now() + ttlMs, data });
    return data;
  } catch (err) {
    if (hit) return hit.data; // lieber alte Daten als gar keine
    throw err;
  }
}

async function fetchJson(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'application/json,text/html;q=0.9,*/*;q=0.8', ...opts.headers },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return opts.text ? res.text() : res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Normalised event format:
// { id, sport, league, title, start (ISO-UTC), venue, status }
// sport: football | nfl | ufc | oktagon | tennis | f1
// ---------------------------------------------------------------------------

function yyyymmdd(dateStr) {
  return dateStr.replaceAll('-', '');
}

// --- ESPN ------------------------------------------------------------------

async function espnScoreboard(sportPath, from, to) {
  const url = `https://site.api.espn.com/apis/site/v2/sports/${sportPath}/scoreboard?dates=${yyyymmdd(from)}-${yyyymmdd(to)}&limit=350`;
  return cached(`espn:${sportPath}:${from}:${to}`, 3 * 3600e3, () => fetchJson(url));
}

// TV/stream channels from ESPN broadcast data (usually US market only)
function espnTv(comp) {
  if (!comp) return '';
  const names = new Set();
  for (const b of comp.broadcasts || []) for (const n of b.names || []) names.add(n);
  for (const g of comp.geoBroadcasts || []) {
    const n = g.media?.shortName;
    if (n) names.add(n);
  }
  return [...names].join(', ');
}

// ESPN spells some clubs wrong – correct them here by team ID.
// To add more, simply extend: 'ESPN-ID': 'Correct name'
const TEAM_NAME_FIXES = {
  127: 'Hamburger SV',
};

function espnTeamName(team) {
  return TEAM_NAME_FIXES[team.id] || team.displayName;
}

// Participating teams – the ESPN team ID is identical across all competitions
// (Ajax = 139 in the Eredivisie just as in the Champions League).
// The order matches how they appear in the title.
function espnTeams(comp, sep) {
  if (!comp || !Array.isArray(comp.competitors)) return [];
  const home = comp.competitors.find((c) => c.homeAway === 'home');
  const away = comp.competitors.find((c) => c.homeAway === 'away');
  const ordered =
    home && away ? (sep === '@' ? [away, home] : [home, away]) : comp.competitors;
  return ordered
    .filter((c) => c?.team?.id)
    .map((c) => ({
      id: `espn-${c.team.id}`,
      name: espnTeamName(c.team),
      logo: c.team.logo || null,
    }));
}

function espnTeamsTitle(ev, sep) {
  const teams = espnTeams(ev.competitions?.[0], sep);
  if (teams.length === 2) return `${teams[0].name} ${sep === '@' ? '@' : '–'} ${teams[1].name}`;
  return ev.name || ev.shortName || 'Unknown';
}

// Tournament stage. ESPN stores it in season.slug for cup competitions; for
// leagues that field holds the season instead ("2026-27-german-bundesliga") –
// such values are not a stage and stay empty.
const PHASE_LABELS = {
  'preliminary-round': 'Preliminary round',
  'qualifying-round': 'Qualifying',
  'first-round': 'Round 1',
  'second-round': 'Round 2',
  'third-round': 'Round 3',
  'fourth-round': 'Round 4',
  'fifth-round': 'Round 5',
  'sixth-round': 'Round 6',
  'group-stage': 'Group stage',
  'league-phase': 'League phase',
  'play-offs': 'Playoffs',
  playoff: 'Playoffs',
  'round-of-32': 'Round of 32',
  'round-of-16': 'Round of 16',
  quarterfinals: 'Quarterfinals',
  semifinals: 'Semifinals',
  final: 'Final',
  'third-place': 'Third place',
};

function phaseLabel(slug) {
  return PHASE_LABELS[slug] || '';
}

async function srcSoccerEspn(from, to) {
  const jobs = SOCCER_LEAGUES.map(async ([code, label, parent]) => {
    const data = await espnScoreboard(`soccer/${code}`, from, to);
    return (data.events || []).map((ev) => ({
      id: `espn-soc-${code}-${ev.id}`,
      espnId: String(ev.id), // for deduplicating against the favorites source
      sport: 'football',
      // The badge carries the competition, the stage sits on the right – which
      // is why qualifiers run under the name of their main competition
      league: parent || label,
      ...(parent ? { group: parent } : {}),
      note: [parent ? 'Qualifying' : '', phaseLabel(ev.season?.slug)].filter(Boolean).join(' · '),
      title: espnTeamsTitle(ev, '–'),
      start: ev.date,
      venue: ev.competitions?.[0]?.venue?.fullName || '',
      tv: espnTv(ev.competitions?.[0]),
      teams: espnTeams(ev.competitions?.[0], '–'),
      sep: '–',
      status: ev.status?.type?.state || '',
    }));
  });
  const results = await Promise.allSettled(jobs);
  const events = [];
  const errors = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') events.push(...r.value);
    else errors.push(`ESPN ${SOCCER_LEAGUES[i][1]}`);
  });
  return { events, errors };
}

// Split combat-sport titles like "UFC Fight Night: Medić vs. Rodriguez" into
// event and bout. Without a recognisable "vs" the title is left untouched.
function splitFightTitle(name) {
  if (!name) return null;
  const doppelpunkt = name.indexOf(':');
  const eventName = doppelpunkt > -1 ? name.slice(0, doppelpunkt).trim() : '';
  const rest = (doppelpunkt > -1 ? name.slice(doppelpunkt + 1) : name).trim();
  const parts = rest.split(/\s+vs\.?\s+/i);
  if (parts.length !== 2) return null;
  const [a, b] = parts.map((t) => t.trim());
  if (!a || !b) return null;
  return { eventName, a, b };
}

// --- Favorite clubs: across competitions via the "all" schedule -------------
// This finds matches of favorited clubs even when their league is not
// configured in SOCCER_LEAGUES (or has been commented out).

function leagueIdFromUid(uid) {
  return (uid || '').split('~').find((p) => p.startsWith('l:'))?.slice(2) || '';
}

// The league name only appears in the summary ("2026-27 Dutch Eredivisie, Regular Season").
// One request per competition is enough, after that it comes from the cache.
function resolveLeagueName(leagueId, sampleEventId) {
  return cached(`espn:leaguename:${leagueId}`, 7 * 24 * 3600e3, async () => {
    const d = await fetchJson(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/all/summary?event=${sampleEventId}`
    );
    const raw = d?.header?.season?.name || '';
    const name = raw
      .replace(/^\d{4}(-\d{2,4})?\s+/, '') // leading season "2026-27 "
      .split(',')[0] // cut off suffixes like ", Regular Season"
      .trim();
    return name || `Competition ${leagueId}`;
  });
}

async function allSoccerScoreboard(from, to) {
  // The endpoint caps at 1000 events – so fetch the week in two halves
  const mid = new Date(new Date(`${from}T00:00:00Z`).getTime() + 3 * 86400e3)
    .toISOString()
    .slice(0, 10);
  const ranges = [
    [from, mid],
    [new Date(new Date(`${mid}T00:00:00Z`).getTime() + 86400e3).toISOString().slice(0, 10), to],
  ].filter(([a, b]) => a <= b);

  const chunks = await Promise.all(
    ranges.map(([a, b]) =>
      cached(`espn:all:${a}:${b}`, 3600e3, () =>
        fetchJson(
          `https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard?dates=${yyyymmdd(a)}-${yyyymmdd(b)}&limit=1000`
        )
      )
    )
  );
  return chunks.flatMap((c) => c.events || []);
}

async function srcFavoriteSoccer(from, to, favTeamIds) {
  const wanted = new Set([...favTeamIds].filter((id) => id.startsWith('espn-')));
  if (!wanted.size) return [];

  const all = await allSoccerScoreboard(from, to);
  const hits = all.filter((ev) =>
    espnTeams(ev.competitions?.[0], '–').some((t) => wanted.has(t.id))
  );
  if (!hits.length) return [];

  // Resolve league names once per competition
  const sample = new Map();
  for (const ev of hits) {
    const lid = leagueIdFromUid(ev.uid);
    if (lid && !sample.has(lid)) sample.set(lid, ev.id);
  }
  const names = new Map();
  await Promise.all(
    [...sample].map(async ([lid, eid]) => {
      try {
        names.set(lid, await resolveLeagueName(lid, eid));
      } catch {
        names.set(lid, 'Other competition');
      }
    })
  );

  return hits.map((ev) => ({
    id: `espn-fav-${ev.id}`,
    espnId: String(ev.id),
    sport: 'football',
    league: names.get(leagueIdFromUid(ev.uid)) || 'Other competition',
    title: espnTeamsTitle(ev, '–'),
    start: ev.date,
    venue: ev.competitions?.[0]?.venue?.fullName || '',
    tv: espnTv(ev.competitions?.[0]),
    teams: espnTeams(ev.competitions?.[0], '–'),
    sep: '–',
    status: ev.status?.type?.state || '',
  }));
}

async function srcNfl(from, to) {
  const data = await espnScoreboard('football/nfl', from, to);
  // The season phase does not belong in the league name – it would break logo
  // matching and the league filter. It goes on the right as a note instead.
  const seasonType = { 1: 'Preseason', 3: 'Playoffs' };
  return (data.events || []).map((ev) => ({
    id: `espn-nfl-${ev.id}`,
    sport: 'nfl',
    league: 'NFL',
    note: seasonType[ev.season?.type] || '',
    title: espnTeamsTitle(ev, '@'),
    start: ev.date,
    venue: ev.competitions?.[0]?.venue?.fullName || '',
    tv: espnTv(ev.competitions?.[0]),
    teams: espnTeams(ev.competitions?.[0], '@'),
    sep: '@',
    status: ev.status?.type?.state || '',
  }));
}

async function srcNba(from, to) {
  const data = await espnScoreboard('basketball/nba', from, to);
  const saisonTyp = { 1: 'Preseason', 3: 'Playoffs' };
  return (data.events || []).map((ev) => ({
    id: `espn-nba-${ev.id}`,
    sport: 'basketball',
    league: 'NBA',
    note: saisonTyp[ev.season?.type] || '',
    title: espnTeamsTitle(ev, '@'),
    start: ev.date,
    venue: ev.competitions?.[0]?.venue?.fullName || '',
    tv: espnTv(ev.competitions?.[0]),
    teams: espnTeams(ev.competitions?.[0], '@'),
    sep: '@',
    status: ev.status?.type?.state || '',
  }));
}

async function srcUfc(from, to) {
  const data = await espnScoreboard('mma/ufc', from, to);
  const byEvent = new Map();
  for (const ev of data.events || []) {
    // One entry per event (fight card), not per individual bout
    const key = ev.name || ev.id;
    if (!byEvent.has(key) || new Date(ev.date) < new Date(byEvent.get(key).start)) {
      const name = ev.name || 'UFC Event';
      const bout = splitFightTitle(name);
      byEvent.set(key, {
        id: `espn-ufc-${ev.id}`,
        sport: 'mma',
        league: 'UFC',
        title: name,
        start: ev.date,
        venue: ev.competitions?.[0]?.venue?.fullName || '',
        tv: espnTv(ev.competitions?.[0]),
        // The fight night is the unit: the event goes first, the main event on
        // the right as a note. The rest of the card has no separate start
        // times anyway.
        ...(bout && bout.eventName
          ? { title: bout.eventName, note: `${bout.a} vs. ${bout.b}` }
          : {}),
        status: ev.status?.type?.state || '',
      });
    }
  }
  return [...byEvent.values()];
}

// Sessions of a race weekend
const F1_SESSIONS = {
  FP1: 'Practice 1',
  FP2: 'Practice 2',
  FP3: 'Practice 3',
  Qual: 'Qualifying',
  Race: 'Race',
  // Sprint weekends: SS = Sprint Shootout (qualifying), SR = Sprint Race
  SS: 'Sprint Qualifying',
  SR: 'Sprint',
  Sprint: 'Sprint',
  SQ: 'Sprint Qualifying',
  SprintQual: 'Sprint Qualifying',
};

function f1Session(s) {
  const shortTitle = s.type?.abbreviation || '';
  return F1_SESSIONS[shortTitle] || s.type?.text || shortTitle || 'Session';
}

async function srcF1(from, to) {
  const data = await espnScoreboard('racing/f1', from, to);
  const events = [];
  for (const ev of data.events || []) {
    const comps = ev.competitions || [];
    // The badge carries the race location, the session sits on the right
    const venueCity = ev.circuit?.address?.city || ev.circuit?.fullName || 'Formula 1';
    const circuitName = ev.circuit?.fullName || '';
    const raceName = ev.name || ev.shortName || 'Grand Prix';

    const sessions = comps.filter((c) => c.date && c.type);
    if (sessions.length > 1) {
      for (const s of sessions) {
        events.push({
          id: `espn-f1-${ev.id}-${s.id}`,
          sport: 'f1',
          league: venueCity,
          title: raceName,
          note: f1Session(s),
          start: s.date,
          venue: circuitName,
          tv: espnTv(s),
          status: s.status?.type?.state || '',
        });
      }
    } else {
      events.push({
        id: `espn-f1-${ev.id}`,
        sport: 'f1',
        league: venueCity,
        title: raceName,
        note: 'Race',
        start: ev.date,
        venue: circuitName,
        tv: espnTv(comps[0]),
        status: ev.status?.type?.state || '',
      });
    }
  }
  return events;
}

// ===========================================================================
// TENNIS TOURNAMENTS
// ESPN provides neither tournament tier nor logos. Matching therefore goes by
// venue (ESPN: venue.displayName) – that stays stable while tournament names
// change with their sponsors every year ("Citi Open" →
// "Mubadala DC Open"). The logos come from sport.de.
// New tournaments: venue in lower case, plus category and optionally the
// sport.de competition ID.
// ===========================================================================
const TENNIS_LOGO_BASE = 'https://s.hs-data.com/gfx/competition/png/normal/100x100/';

// Many venues host several tournaments of different tiers
// (Rome: a 1000 in May + a smaller one in July, London: Wimbledon + Queen's).
// So each venue is split into Grand Slam and regular tournament, plus
// optionally a required keyword from the tournament name.
//   slam:   [category, logo ID, keyword?, display name?, tourOnly?]
//             – only applies when ESPN reports a major
//   normal: [category, logo ID, keyword?, display name?, tourOnly?]
//             – otherwise; if the keyword does not match, "Tour" applies
// The display name appears in the badge and makes the tournament individually
// switchable in Settings. tourOnly ('atp'/'wta') keeps tournaments that exist
// on one tour only out of the other tour's catalog.
const TENNIS_TOURNAMENTS = {
  melbourne: { slam: ['Grand Slam', 858, null, 'Australian Open'] },
  paris: {
    slam: ['Grand Slam', 907, null, 'Roland Garros'],
    normal: ['1000', 661, 'paris masters', 'Paris Masters', 'atp'],
  },
  london: {
    slam: ['Grand Slam', 919, null, 'Wimbledon'],
    normal: ['500', null, 'championships', "Queen's"],
  },
  'new york': { slam: ['Grand Slam', 589, null, 'US Open'] },
  // Masters 1000 – the keyword prevents smaller tournaments at the same venue
  // from being mistaken for a 1000
  'indian wells': { normal: ['1000', 883, 'bnp paribas', 'Indian Wells'] },
  miami: { normal: ['1000', 885, 'miami open', 'Miami Open'] },
  'monte carlo': { normal: ['1000', 891, 'monte-carlo', 'Monte-Carlo', 'atp'] },
  madrid: { normal: ['1000', 657, 'madrid open', 'Madrid Open'] },
  rome: { normal: ['1000', 896, 'internazionali', 'Rom Masters'] },
  toronto: { normal: ['1000', 939, 'national bank', 'Canada Masters'] },
  montreal: { normal: ['1000', 939, 'national bank', 'Canada Masters'] },
  cincinnati: { normal: ['1000', 941, 'cincinnati open', 'Cincinnati Open'] },
  shanghai: { normal: ['1000', 952, 'shanghai', 'Shanghai Masters', 'atp'] },
  // End of season
  turin: { normal: ['Finals', null, 'finals', 'ATP Finals', 'atp'] },
  riyadh: { normal: ['Finals', null, 'finals', 'WTA Finals', 'wta'] },
  // Smaller tournaments – categories according to sport.de
  halle: { normal: ['500', 913, null, 'Halle', 'atp'] },
  hamburg: { normal: ['500', 929, null, 'Hamburg Open'] },
  washington: { normal: ['500', 937, null, 'DC Open'] },
  munich: { normal: ['500', 898, null, 'BMW Open', 'atp'] },
  // Some venues host differently sized tournaments for the two tours,
  // sometimes even under the same sponsor name ("Generali Open" in Kitzbühel).
  // Not separable by keyword – so overridable per tour here.
  stuttgart: {
    normal: ['250', 925, null, 'Stuttgart', 'atp'],
    wta: { normal: ['500', null, null, 'Porsche Grand Prix'] },
  },
  estoril: { normal: ['250', 900, null, 'Estoril Open', 'atp'] },
  kitzbuhel: {
    normal: ['250', 1866, null, 'Kitzbühel', 'atp'],
    wta: { normal: ['Challenger', null, null, 'Kitzbühel'] },
  },
  'los cabos': { normal: ['250', 3635, null, 'Los Cabos', 'atp'] },
};

// Curated tournaments per tour for Settings: individually switchable, sorted
// under category headings. `name` is the filter key (matches `group` on the
// events), `display` is the label shown in the dialog.
const TENNIS_SECTION_LABEL = {
  'Grand Slam': 'Grand Slams',
  Finals: 'Finals',
  1000: 'Masters 1000',
  500: '500 series',
  250: '250 series',
  Challenger: 'Challenger',
};

function tennisCatalog(tour) {
  const t = tour.toLowerCase();
  const rank = { 'Grand Slam': 0, Finals: 1, 1000: 2, 500: 3, 250: 4, Challenger: 5 };
  const entries = [];
  const seen = new Set();

  for (const base of Object.values(TENNIS_TOURNAMENTS)) {
    const entry = { ...base, ...(base[t] || {}) };
    for (const art of ['slam', 'normal']) {
      const def = entry[art];
      if (!def) continue;
      const [category, logoId, , displayLabel, tourOnly] = def;
      if (!displayLabel || (tourOnly && tourOnly !== t)) continue;
      const name = `${tour} ${displayLabel}`;
      if (seen.has(name)) continue; // Toronto/Montreal → beide "Canada Masters"
      seen.add(name);
      entries.push({
        name,
        display: displayLabel,
        section: TENNIS_SECTION_LABEL[category] || category,
        rank: rank[category] ?? 8,
        logo: logoId ? `${TENNIS_LOGO_BASE}${logoId}.png` : null,
        sport: 'tennis',
        country: `tennis-${t}`,
      });
    }
  }

  entries.sort((a, b) => a.rank - b.rank || a.display.localeCompare(b.display));
  // Catch-all buckets for everything that is not curated individually
  entries.push(
    {
      name: `${tour} Tour`,
      display: 'Other tournaments',
      section: 'Other',
      logo: null,
      sport: 'tennis',
      country: `tennis-${t}`,
    },
    {
      name: `${tour} Challenger`,
      display: 'Challenger tournaments',
      section: 'Other',
      logo: null,
      sport: 'tennis',
      country: `tennis-${t}`,
    }
  );
  return entries.map(({ rank: _r, ...rest }) => rest);
}

// Strip sponsor and filler wording so the badge does not overflow
function badgeName(name) {
  let n = stripSponsor(name)
    .replace(/\s+for the .*$/i, '')
    .replace(/\s+presentado por.*$/i, '')
    .trim();
  return n.length > 30 ? n.slice(0, 29).trimEnd() + '…' : n;
}

function tennisVenueCity(tournament) {
  return (tournament.venue?.displayName || '').split(',')[0].trim();
}

// Returns { category, logo, venueCity, badge } for a tournament
function tennisInfo(tournament, tour = '') {
  const venueCity = tennisVenueCity(tournament);
  const key = venueCity
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/-/g, ' ');

  const base = TENNIS_TOURNAMENTS[key] || {};
  // A tour-specific entry overrides the default
  const entry = { ...base, ...(base[tour.toLowerCase()] || {}) };
  const isSlam = tournament.major === true;
  let [category, logoId, keyword, displayName] =
    (isSlam ? entry.slam : entry.normal) || [];
  const curated = !!displayName;

  // If the entry requires a keyword, the tournament name must contain it –
  // otherwise it is a different tournament at the same venue
  if (keyword && !(tournament.name || '').toLowerCase().includes(keyword)) {
    category = undefined;
    logoId = undefined;
    displayName = undefined;
  }

  // If ESPN reports a Grand Slam, that holds even without a table entry
  if (isSlam) category = 'Grand Slam';
  if (!category) category = /challenger/i.test(tournament.name || '') ? 'Challenger' : 'Tour';

  // Badge: tournament name, so it matches the logo. The city is only added
  // when it is not already part of the name ("Cincinnati Open" is enough).
  const tournamentLabel = displayName || badgeName(tournament.name || '');
  const cityRedundant = tournamentLabel.toLowerCase().includes(venueCity.toLowerCase());
  const badge = venueCity && !cityRedundant ? `${tournamentLabel} · ${venueCity}` : tournamentLabel || venueCity;

  // Filter key: curated tournaments are individually switchable
  // ("ATP Wimbledon"), everything else runs through the catch-all buckets
  const groupKey = curated ? `${tour} ${displayName}` : `${tour} ${category}`;

  return {
    category,
    groupKey,
    logo: logoId ? `${TENNIS_LOGO_BASE}${logoId}.png` : null,
    venueCity,
    badge,
  };
}

// Shorten sponsor suffixes for display
function stripSponsor(name) {
  return (name || '')
    .replace(/\s+presented by.*$/i, '')
    .replace(/\s+by\s+Telcel.*$/i, '')
    .trim();
}

const TENNIS_ROUNDS = {
  Semifinal: 'Semifinals',
  Quarterfinal: 'Quarterfinals',
};

function tennisRoundLabel(displayName) {
  if (!displayName) return '';
  if (TENNIS_ROUNDS[displayName]) return TENNIS_ROUNDS[displayName];
  return displayName;
}

async function srcTennis(from, to) {
  const tours = [
    ['tennis/atp', 'ATP', 'mens-singles'],
    ['tennis/wta', 'WTA', 'womens-singles'],
  ];
  const events = [];
  for (const [pathPart, tour, wantedGrouping] of tours) {
    // For tennis, ESPN returns only three tournaments for a date-range query
    // (regardless of `limit`) – and an arbitrary selection at that, so that
    // e.g. Wimbledon can vanish from a week. Per-day queries return complete
    // results, which is why we go day by day here.
    const days = [];
    for (
      let t = new Date(`${from}T12:00:00Z`);
      t <= new Date(`${to}T12:00:00Z`);
      t = new Date(t.getTime() + 86400e3)
    ) {
      days.push(t.toISOString().slice(0, 10));
    }

    const perDay = await Promise.all(
      days.map((tag) => espnScoreboard(pathPart, tag, tag).catch(() => ({ events: [] })))
    );

    // A tournament shows up on several days – deduplicate via its ID
    const tournaments = new Map();
    for (const data of perDay) {
      for (const t of data.events || []) if (!tournaments.has(t.id)) tournaments.set(t.id, t);
    }

    for (const tournament of tournaments.values()) {
      const tName = tournament.name || tour;
      const info = tennisInfo(tournament, tour);
      // The badge shows tournament (+ city) with logo, filtering runs via the
      // individual tournament or the catch-all bucket – see `group`.
      const league = info.badge || tName;
      const groupKey = info.groupKey;
      // Singles main draw of the own tour only (prevents duplicates at combined
      // events) – doubles and qualifying are dropped
      let comps = tournament.competitions || [];
      if (Array.isArray(tournament.groupings) && tournament.groupings.length) {
        comps = tournament.groupings
          .filter((g) => (g.grouping?.slug || '') === wantedGrouping)
          .flatMap((g) => g.competitions || []);
      }
      comps = comps.filter(
        (c) => !/qualif/i.test(c.type?.text || '') && !/qualif/i.test(c.round?.displayName || '')
      );
      // "Main rounds": only the last 4 rounds of the tournament
      // (round of 16, quarterfinals, semifinals, final)
      const roundIds = comps.map((c) => Number(c.round?.id)).filter(Number.isFinite);
      if (roundIds.length) {
        const maxRound = Math.max(...roundIds);
        comps = comps.filter((c) => Number(c.round?.id) > maxRound - 4);
      }
      // Rounds whose matchups are not settled yet appear as one collective
      // entry per tournament/round/day (important for planning the week)
      const placeholders = new Map();
      for (const c of comps) {
        if (!c.date) continue;
        // Instead of a crest, tennis players carry their country flag
        const playerList = (c.competitors || [])
          .map((p) => ({
            id: `tennis-${p.athlete?.guid || p.id}`,
            name: p.athlete?.displayName || p.team?.displayName || p.displayName,
            logo: p.athlete?.flag?.href || null,
          }))
          .filter((p) => p.name && p.name !== 'TBD');
        const players = playerList.map((p) => p.name);
        const round = tennisRoundLabel(c.round?.displayName);
        if (players.length < 2) {
          const key = `${c.round?.id}:${c.date.slice(0, 10)}`;
          if (!placeholders.has(key)) {
            placeholders.set(key, {
              id: `espn-ten-${tour}-ph-${tournament.id}-${key}`,
              sport: 'tennis',
              league: league,
              group: groupKey,
              leagueLogo: info.logo,
              title: `${round || 'Main draw'} (matchups TBD)`,
              note: '',
              start: c.date,
              venue: '',
              status: 'pre',
            });
          } else if (c.date < placeholders.get(key).start) {
            placeholders.get(key).start = c.date;
          }
          continue;
        }
        events.push({
          id: `espn-ten-${tour}-${c.id}`,
          sport: 'tennis',
          league: league,
          group: groupKey,
          leagueLogo: info.logo,
          title: `${players[0]} – ${players[1]}${round ? ` · ${round}` : ''}`,
          start: c.date,
          venue: '',
          tv: espnTv(c),
          teams: playerList.slice(0, 2),
          sep: '–',
          note: round,
          status: c.status?.type?.state || '',
        });
      }
      events.push(...placeholders.values());
    }
  }
  return events;
}

// --- OpenLigaDB (3. Liga) --------------------------------------------------

function currentSeason(date) {
  // Football season: July–June
  const d = new Date(date);
  return d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
}

function oldbSeason(season) {
  return cached(`oldb:bl3:${season}`, 6 * 3600e3, () =>
    fetchJson(`https://api.openligadb.de/getmatchdata/bl3/${season}`)
  );
}

function oldbTeams(m) {
  return [m.team1, m.team2]
    .filter((t) => t?.teamId)
    .map((t) => ({
      id: `oldb-${t.teamId}`,
      name: t.teamName,
      logo: t.teamIconUrl || null,
    }));
}

async function srcThirdDivision(from, to) {
  const seasons = new Set([currentSeason(from), currentSeason(to)]);
  const events = [];
  for (const season of seasons) {
    const data = await oldbSeason(season);
    for (const m of data || []) {
      const start = m.matchDateTimeUTC || m.matchDateTime;
      if (!start) continue;
      const teams = oldbTeams(m);
      // OpenLigaDB delivers the matchday as "1. Spieltag"
      const matchday = m.group?.groupOrderID ? `Matchday ${m.group.groupOrderID}` : '';
      events.push({
        id: `oldb-bl3-${m.matchID}`,
        sport: 'football',
        league: '3. Liga',
        note: matchday,
        title: teams.map((t) => t.name).join(' – ') || '?',
        start,
        venue: m.location?.locationCity || '',
        teams,
        sep: '–',
        status: m.matchIsFinished ? 'post' : 'pre',
      });
    }
  }
  return events;
}

// --- FuPa (Regionalliga West + Nord) ---------------------------------------

function fupaMatches(slug) {
  return cached(`fupa:${slug}`, 6 * 3600e3, async () => {
    // API allows max. limit=100 → fetch pages until one comes back short
    const all = [];
    for (let page = 1; page <= 6; page++) {
      const batch = await fetchJson(
        `https://api.fupa.net/v1/competitions/${slug}/seasons/current/matches?limit=100&page=${page}`
      );
      if (!Array.isArray(batch) || !batch.length) break;
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  });
}

// FuPa names reserve teams like the first team. The `level` field tells them
// apart: level 2 = "II", level 3 = "III".
function fupaTeamName(t) {
  const base = t.name?.full || t.club?.name || t.clubSlug;
  const lvl = Number(t.level) || 1;
  return lvl > 1 ? `${base} ${'I'.repeat(lvl)}` : base;
}

function fupaTeams(m) {
  return [m.homeTeam, m.awayTeam]
    .filter((t) => t?.clubSlug)
    .map((t) => ({
      // A reserve team is its own favorite – include the level in the ID
      id: `fupa-${t.clubSlug}${Number(t.level) > 1 ? `-${t.level}` : ''}`,
      name: fupaTeamName(t),
      logo: t.image?.path ? `${t.image.path.replace(/\/$/, '')}/100x100.png` : null,
    }));
}

async function srcRegionalliga() {
  const events = [];
  const errors = [];
  for (const [slug, label] of FUPA_COMPETITIONS) {
    try {
      const data = await fupaMatches(slug);
      for (const m of data || []) {
        if (!m.kickoff) continue;
        const teams = fupaTeams(m);
        events.push({
          id: `fupa-${slug}-${m.id}`,
          sport: 'football',
          league: label,
          note: m.round?.number ? `Matchday ${m.round.number}` : '',
          title: teams.map((t) => t.name).join(' – ') || '?',
          start: new Date(m.kickoff).toISOString(),
          venue: '',
          teams,
          sep: '–',
          status: m.section === 'POST' ? 'post' : 'pre',
        });
      }
    } catch {
      errors.push(`FuPa ${label}`);
    }
  }
  return { events, errors };
}

// --- Handball (sport.de) ----------------------------------------------------
// There is no free handball API: OpenLigaDB ends in 2016/17 and ESPN does not
// carry the sport. sport.de renders the full season schedule server-side, every
// match with data-match_id, data-datetime (UTC), team names and crests.

const HANDBALL_COMPETITIONS = [
  ['deutschland-hbl', 'Handball-Bundesliga'],
  ['deutschland-dhb-pokal', 'DHB-Pokal'],
  // Deliberately named with "EHF" – "Champions League" is already taken by
  // football, and the league filter only distinguishes by name
  ['ehf-champions-league', 'EHF Champions League'],
];

const MATCH_PATTERN = new RegExp(
  'data-match_id="(\\d+)"\\s+data-datetime="([^"]+)"' + // id and kick-off (UTC)
    '[\\s\\S]*?team-name team-name-home">([^<]+)<' + // Heimmannschaft
    '[\\s\\S]*?team-image team-image-home[\\s\\S]*?src="([^"]*)"' +
    '[\\s\\S]*?team-image team-image-away[\\s\\S]*?src="([^"]*)"' +
    '[\\s\\S]*?team-name team-name-away">([^<]+)<', // Gastmannschaft
  'g'
);

function handballSchedule(slug) {
  return cached(`sportde:${slug}`, 6 * 3600e3, () =>
    fetchJson(`https://www.sport.de/handball/${slug}/spielplan/`, { text: true })
  );
}

async function srcHandball() {
  const events = [];
  const errors = [];

  for (const [slug, league] of HANDBALL_COMPETITIONS) {
    try {
      const html = await handballSchedule(slug);
      // The matchday appears as a heading before the matches of its block –
      // remember the position to assign the right one to each match
      const rounds = [...html.matchAll(/hs-head--round[^>]*>([^<]+)</g)].map((r) => ({
        pos: r.index,
        name: r[1].trim(),
      }));
      const roundAt = (pos) => {
        let treffer = '';
        for (const r of rounds) {
          if (r.pos > pos) break;
          treffer = r.name;
        }
        return treffer;
      };

      MATCH_PATTERN.lastIndex = 0;
      let m;
      while ((m = MATCH_PATTERN.exec(html)) !== null) {
        const [, id, dateStr, home, homeLogo, awayLogo, away] = m;
        const roundName = roundAt(m.index);
        const start = new Date(dateStr);
        if (!Number.isFinite(start.getTime())) continue;

        // If the kick-off time is not set yet, sport.de writes midnight.
        // Europe/Berlin is deliberate here and NOT a user setting: sport.de
        // publishes German local time, so midnight has to be detected in that
        // zone. Anywhere else the placeholder would fall on a different hour.
        const berlinTime = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Berlin',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(start);
        const timeUnset = berlinTime === '00:00';

        const teams = [
          { id: `sportde-${home.trim()}`, name: home.trim(), logo: homeLogo || null },
          { id: `sportde-${away.trim()}`, name: away.trim(), logo: awayLogo || null },
        ];
        events.push({
          id: `sportde-hb-${id}`,
          sport: 'handball',
          league: league,
          title: teams.map((t) => t.name).join(' – '),
          start: start.toISOString(),
          venue: '',
          teams,
          sep: '–',
          timeTbd: timeUnset,
          // The stage is consistently shown on the right. An open kick-off
          // time already shows as "--:--" in the time column.
          note: roundName,
          status: 'pre',
        });
      }
    } catch {
      errors.push(`Handball ${league}`);
    }
  }
  return { events, errors };
}

// --- Oktagon MMA (Website-JSON) --------------------------------------------

async function srcOktagon() {
  const html = await cached('oktagon:events', 12 * 3600e3, () =>
    fetchJson('https://oktagonmma.com/events', { text: true })
  );
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
  if (!m) throw new Error('Oktagon: __NEXT_DATA__ not found');
  const data = JSON.parse(m[1]);
  const events = [];
  const seen = new Set();
  // Events sit in dehydratedState.queries[].state.data.pages[][] – search defensively
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (node.startDate && (node.shortTitle || node.title) && node.id != null && !seen.has(node.id)) {
      seen.add(node.id);
      const shortTitle =
        node.shortTitle?.de || node.shortTitle?.en || node.title?.de || node.title?.en || 'Oktagon Event';
      // The full title carries the main event: "OKTAGON 91: ENGIZEK VS. JOTKO 2"
      const fullTitle = node.title?.de || node.title?.en || shortTitle;
      const bout = splitFightTitle(fullTitle);
      const city = node.location?.city?.de || node.location?.city?.cs || node.location?.city?.en || '';
      events.push({
        id: `oktagon-${node.id}`,
        sport: 'mma',
        league: 'Oktagon',
        // Event first, main event on the right as a note
        title: shortTitle,
        note: bout ? `${bout.a} vs. ${bout.b}` : '',
        start: node.startDate,
        venue: [node.location?.name?.de || node.location?.name?.cs, city].filter(Boolean).join(', '),
        status: '',
      });
      return;
    }
    Object.values(node).forEach(walk);
  };
  walk(data?.props?.pageProps || data);
  return events;
}

// ---------------------------------------------------------------------------
// League and club catalog (for the Settings dialog)
// ---------------------------------------------------------------------------

// ===========================================================================
// ORDER OF LEAGUES IN THE SETTINGS DIALOG
//
// 1. Order of country groups: simply reorder the codes here.
//    Countries not listed are appended alphabetically.
// 2. Order of leagues within a country: follows the order in
//    SOCCER_LEAGUES at the top of this file.
// ===========================================================================
const COUNTRY_ORDER = ['ger', 'eng', 'esp', 'ita', 'fra', 'ned', 'sco', 'aut', 'uefa', 'fifa'];

// Country codes of the ESPN league codes → display name and flag
const COUNTRY_META = {
  ger: ['Germany', '🇩🇪'],
  eng: ['England', '🏴󠁧󠁢󠁥󠁮󠁧󠁿'],
  esp: ['Spain', '🇪🇸'],
  ita: ['Italy', '🇮🇹'],
  fra: ['France', '🇫🇷'],
  ned: ['Netherlands', '🇳🇱'],
  por: ['Portugal', '🇵🇹'],
  sco: ['Scotland', '🏴󠁧󠁢󠁳󠁣󠁴󠁿'],
  aut: ['Austria', '🇦🇹'],
  sui: ['Switzerland', '🇨🇭'],
  tur: ['Türkiye', '🇹🇷'],
  bel: ['Belgium', '🇧🇪'],
  gre: ['Greece', '🇬🇷'],
  den: ['Denmark', '🇩🇰'],
  nor: ['Norway', '🇳🇴'],
  swe: ['Sweden', '🇸🇪'],
  uefa: ['European', '🇪🇺'],
  fifa: ['International', '🌍'],
};

// Custom logos: public/logos/<league-as-slug>.(svg|png|jpg) beats the ESPN logo
function localLogo(leagueName) {
  const slug = leagueName
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' })[c])
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  for (const ext of ['svg', 'png', 'jpg', 'webp']) {
    if (fs.existsSync(path.join(PUBLIC_DIR, 'logos', `${slug}.${ext}`))) {
      return `/logos/${slug}.${ext}`;
    }
  }
  return null;
}

function espnLeagueLogo(slug, sportSlug = 'soccer') {
  return cached(`espn:logo:${sportSlug}:${slug}`, 7 * 24 * 3600e3, async () => {
    const d = await fetchJson(
      `http://sports.core.api.espn.com/v2/sports/${sportSlug}/leagues/${slug}`
    );
    const logos = d?.logos || [];
    // The dark variant fits the dark UI
    const dark = logos.find((l) => (l.rel || []).includes('dark'));
    return (dark || logos[0])?.href || null;
  });
}

// All configured leagues – including those without matches this week,
// grouped by country or European/International
async function getLeagueGroups() {
  const entries = [
    // Competitions with a parent entry (qualifiers) get no switch of their own
    // in the dialog – they hang off the main competition
    ...SOCCER_LEAGUES.filter(([, , parent]) => !parent).map(([code, name]) => ({
      code,
      name,
      country: code.split('.')[0],
    })),
    { code: null, name: '3. Liga', country: 'ger' },
    ...FUPA_COMPETITIONS.map(([, name]) => ({ code: null, name, country: 'ger' })),
  ];

  const leagues = await Promise.all(
    entries.map(async (e) => {
      let logo = localLogo(e.name);
      if (!logo && e.code) {
        try {
          logo = await espnLeagueLogo(e.code);
        } catch {
          logo = null;
        }
      }
      return { name: e.name, logo, country: e.country, sport: 'football' };
    })
  );

  const byCountry = new Map();
  for (const lg of leagues) {
    if (!byCountry.has(lg.country)) byCountry.set(lg.country, []);
    byCountry.get(lg.country).push(lg);
  }

  const groups = [...byCountry].map(([key, list]) => {
    const [label, flag] = COUNTRY_META[key] || [key.toUpperCase(), '🏳️'];
    // Leagues keep the order from SOCCER_LEAGUES – reorder them there
    return { key, label, flag, sport: 'football', leagues: list };
  });

  // Country groups by COUNTRY_ORDER; anything unknown alphabetically after
  const rank = (g) => {
    const i = COUNTRY_ORDER.indexOf(g.key);
    return i === -1 ? COUNTRY_ORDER.length : i;
  };
  groups.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));

  // Sports without a country structure each get their own group
  const otherGroups = [
    { key: 'nfl', label: 'NFL', flag: '🏈', sport: 'nfl', leagueDefs: [['NFL', 'nfl', 'football']] },
    {
      key: 'basketball',
      label: 'Basketball',
      flag: '🏀',
      sport: 'basketball',
      leagueDefs: [['NBA', 'nba', 'basketball']],
    },
    {
      key: 'handball',
      label: 'Handball',
      flag: '🤾',
      sport: 'handball',
      leagueDefs: HANDBALL_COMPETITIONS.map(([, name]) => [name, null, null]),
    },
    {
      key: 'mma',
      label: 'MMA',
      flag: '🥊',
      sport: 'mma',
      leagueDefs: [
        ['UFC', 'ufc', 'mma'],
        ['Oktagon', null, null],
      ],
    },
  ];

  for (const g of otherGroups) {
    const leagues = await Promise.all(
      g.leagueDefs.map(async ([name, slug, sportSlug]) => {
        let logo = localLogo(name);
        if (!logo && slug) {
          try {
            logo = await espnLeagueLogo(slug, sportSlug);
          } catch {
            logo = null;
          }
        }
        return { name, logo, country: g.key, sport: g.sport };
      })
    );
    groups.push({ key: g.key, label: g.label, flag: g.flag, sport: g.sport, leagues });
  }

  // Tennis: men and women separately, tournaments individually switchable and
  // grouped by category within the group
  groups.push(
    { key: 'tennis-atp', label: 'Tennis (Men)', flag: '🎾', sport: 'tennis', leagues: tennisCatalog('ATP') },
    { key: 'tennis-wta', label: 'Tennis (Women)', flag: '🎾', sport: 'tennis', leagues: tennisCatalog('WTA') }
  );

  return groups;
}

function espnTeamList(sportPath) {
  return cached(`espn:teams:${sportPath}`, 24 * 3600e3, async () => {
    const data = await fetchJson(
      `https://site.api.espn.com/apis/site/v2/sports/${sportPath}/teams`
    );
    return (data?.sports?.[0]?.leagues?.[0]?.teams || [])
      .filter((t) => t.team?.id)
      .map((t) => ({
        id: `espn-${t.team.id}`,
        name: espnTeamName(t.team),
        logo: (t.team.logos || [])[0]?.href || null,
      }));
  });
}

function dedupeTeams(teams) {
  const byId = new Map();
  for (const t of teams) if (t.id && !byId.has(t.id)) byId.set(t.id, t);
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function getTeamCatalog() {
  // Regionalliga and 3. Liga have no team endpoints – there we derive the
  // clubs from the season schedules that are cached anyway.
  // Merge configured leagues and search catalog (a code wins only once)
  const espnLeagues = [...new Map([...SOCCER_LEAGUES, ...CATALOG_LEAGUES]).entries()];

  const jobs = [
    ...espnLeagues.map(([code, league]) => ({
      league,
      sport: 'football',
      load: () => espnTeamList(`soccer/${code}`),
    })),
    { league: 'NFL', sport: 'nfl', load: () => espnTeamList('football/nfl') },
    {
      league: '3. Liga',
      sport: 'football',
      load: async () => (await oldbSeason(currentSeason(new Date().toISOString())) || []).flatMap(oldbTeams),
    },
    ...FUPA_COMPETITIONS.map(([slug, league]) => ({
      league,
      sport: 'football',
      load: async () => (await fupaMatches(slug) || []).flatMap(fupaTeams),
    })),
  ];

  const groups = [];
  const errors = [];
  const settled = await Promise.allSettled(jobs.map((j) => j.load()));
  settled.forEach((r, i) => {
    if (r.status === 'rejected') return errors.push(jobs[i].league);
    const teams = dedupeTeams(r.value || []);
    if (teams.length) groups.push({ league: jobs[i].league, sport: jobs[i].sport, teams });
  });

  groups.sort((a, b) => a.league.localeCompare(b.league));
  return { groups, errors };
}

// ---------------------------------------------------------------------------
// TV broadcast
// A hand-maintained table instead of a lookup: where a competition airs depends
// on the competition and the country, not on the individual match. Around 40
// entries cover all sports and can be refreshed once per season.
// ---------------------------------------------------------------------------

const TV_FILE = path.join(__dirname, 'tv-rights.json');
const TV_FILE_LOCAL = path.join(__dirname, 'data', 'tv-rights.json');
const TV_SETTINGS_FILE = path.join(__dirname, 'data', 'tv-settings.json');
const COUNTRIES = ['de', 'uk', 'us'];

let tvRights = {}; // flat: Wettbewerb -> { de: [], uk: [], us: [] }
let tvAsOf = '';
// The channel selection is per country: "Sky" does not exist in the UK, and
// switching to Britain once must not wipe the German selection.
let tvSettings = { country: 'de', channels: { de: [], uk: [], us: [] } };

function myChannels(country = tvSettings.country) {
  return tvSettings.channels[country] || [];
}

// The file is grouped by sport (easier to maintain); for lookups we need it
// flat.
function flattenTvTable(roh) {
  const flat = {};
  for (const [groupKey, entries] of Object.entries(roh || {})) {
    if (groupKey.startsWith('_') || !entries || typeof entries !== 'object') continue;
    for (const [name, laender] of Object.entries(entries)) {
      if (!laender || typeof laender !== 'object') continue;
      const cleaned = {};
      for (const country of COUNTRIES) {
        cleaned[country] = Array.isArray(laender[country]) ? laender[country].filter(Boolean) : [];
      }
      flat[name] = cleaned;
    }
  }
  return flat;
}

function readJsonFile(datei) {
  try {
    return JSON.parse(fs.readFileSync(datei, 'utf8'));
  } catch {
    return null;
  }
}

// Custom entries in data/ override the shipped ones – that way a change
// survives the next update of tv-rights.json.
function loadTvRights() {
  const standard = readJsonFile(TV_FILE);
  const lokal = readJsonFile(TV_FILE_LOCAL);
  tvRights = { ...flattenTvTable(standard), ...flattenTvTable(lokal) };
  tvAsOf = lokal?._asOf || standard?._asOf || '';

  const parsed = readJsonFile(TV_SETTINGS_FILE);
  if (!parsed) return;
  // The fields were called `land` / `sender` before the project switched to
  // English – read both so an existing selection is not lost.
  const rawCountry = parsed.country || parsed.land;
  const rawChannels = parsed.channels || parsed.sender;
  const country = COUNTRIES.includes(rawCountry) ? rawCountry : 'de';
  const channels = { de: [], uk: [], us: [] };
  if (Array.isArray(rawChannels)) {
    // Even older: a flat list without any country at all
    channels[country] = rawChannels.map(String);
  } else if (rawChannels && typeof rawChannels === 'object') {
    for (const c of COUNTRIES) {
      channels[c] = Array.isArray(rawChannels[c]) ? rawChannels[c].map(String) : [];
    }
  }
  tvSettings = { country, channels };
}

function saveTvSettings() {
  fs.mkdirSync(path.dirname(TV_SETTINGS_FILE), { recursive: true });
  fs.writeFileSync(TV_SETTINGS_FILE, JSON.stringify(tvSettings, null, 2));
}

// All channels occurring in the selected country – basis for the picker
function tvChannelCatalog(country) {
  const allOptions = new Set();
  for (const entry of Object.values(tvRights)) for (const s of entry[country] || []) allOptions.add(s);
  return [...allOptions].sort((a, b) => a.localeCompare(b, 'de'));
}

// Which table key belongs to an event?
// Usually the league name – two sports break the pattern:
//   f1     – there `league` is the race location (Spa, Monza …)
//   tennis – there `group` is the filter key ("ATP Wimbledon")
function tvKey(ev) {
  // A conference often runs on a different channel than the single match. If
  // the table names one for it, that entry wins; otherwise the competition's
  // channels apply.
  if (ev.isConference && tvRights[`${ev.league} Conference`]) return `${ev.league} Conference`;
  if (ev.sport === 'f1') return 'Formel 1';
  if (ev.sport === 'tennis') {
    const groupKey = ev.group || ev.league || '';
    const withoutTour = groupKey.replace(/^(ATP|WTA)\s+/, '');
    if (tvRights[withoutTour]) return withoutTour; // Grand Slams stehen einzeln
    return groupKey.startsWith('WTA') ? 'WTA (other tournaments)' : 'ATP (other tournaments)';
  }
  return ev.league;
}

// Channels for an event in the configured country.
// ESPN's geoBroadcasts are match-specific but in practice only maintained for
// the US market – there they beat the table, elsewhere they would mislead.
function tvForEvent(ev, country, espnWert) {
  if (country === 'us' && espnWert) return espnWert;
  const allOptions = tvRights[tvKey(ev)]?.[country] || [];
  if (!allOptions.length) return '';

  // If the user has their own channels on file we show theirs – but only if
  // they actually have one of them. Otherwise "airs on X" is more useful than
  // nothing at all.
  const mine = myChannels(country);
  const treffer = mine.length ? allOptions.filter((s) => mine.includes(s)) : [];
  return (treffer.length ? treffer : allOptions).join(' · ');
}

// ---------------------------------------------------------------------------
// Conference: one row for several matches at the same time
// ---------------------------------------------------------------------------

function slugify(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// Builds the extra rows out of the fixtures already fetched. Grouped by
// competition and exact kick-off; `note` is part of the key as well, so a
// qualifying round never lands in the conference of the main competition.
// Matches without a settled kick-off time stay out - they would group wrongly.
function conferenceEvents(events) {
  const groups = new Map();
  for (const ev of events) {
    if (!CONFERENCE_SPORTS.includes(ev.sport) || ev.timeTbd) continue;
    if (CONFERENCE_COMPETITIONS[ev.league] === false) continue;
    const t = new Date(ev.start).getTime();
    if (!Number.isFinite(t)) continue;
    const key = `${ev.sport}|${ev.league}|${ev.note || ''}|${t}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ev);
  }

  const out = [];
  for (const list of groups.values()) {
    const sample = list[0];
    const conf = CONFERENCE_COMPETITIONS[sample.league] || {};
    if (list.length < (conf.minMatches || CONFERENCE_MIN_MATCHES)) continue;
    out.push({
      // Stable id: the same slot stays the same calendar entry
      id: `conf-${sample.sport}-${slugify(sample.league)}-${icsDate(sample.start)}`,
      sport: sample.sport,
      league: sample.league,
      ...(sample.group ? { group: sample.group } : {}),
      title: conf.label || `${sample.league} Conference`,
      start: sample.start,
      venue: '',
      tv: '',
      teams: [],
      note: [sample.note, `${list.length} matches`].filter(Boolean).join(' \u00b7 '),
      ...(sample.leagueLogo ? { leagueLogo: sample.leagueLogo } : {}),
      isConference: true,
      // The pairings go into the calendar note - and they are what lets a ticked
      // conference clear the single matches of its slot
      members: list.map((m) => ({
        id: m.id,
        ...(m.espnId ? { espnId: m.espnId } : {}),
        sport: m.sport,
        title: m.title,
      })),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function getEvents(from, to, favTeamIds = []) {
  // Generous UTC filter (±14 h); the exact day assignment is done by the frontend
  const rangeStart = new Date(`${from}T00:00:00Z`).getTime() - 14 * 3600e3;
  const rangeEnd = new Date(`${to}T23:59:59Z`).getTime() + 14 * 3600e3;
  const inRange = (ev) => {
    const t = new Date(ev.start).getTime();
    return Number.isFinite(t) && t >= rangeStart && t <= rangeEnd;
  };

  const jobs = [
    ['Football (ESPN)', srcSoccerEspn(from, to)],
    ['Favorites', srcFavoriteSoccer(from, to, favTeamIds)],
    ['3. Liga (OpenLigaDB)', srcThirdDivision(from, to)],
    ['Regionalliga (FuPa)', srcRegionalliga()],
    ['NFL', srcNfl(from, to)],
    ['NBA', srcNba(from, to)],
    ['Handball (sport.de)', srcHandball()],
    ['UFC', srcUfc(from, to)],
    ['Oktagon', srcOktagon()],
    ['Tennis', srcTennis(from, to)],
    ['Formula 1', srcF1(from, to)],
  ];

  const events = [];
  const errors = [];
  const settled = await Promise.allSettled(jobs.map(([, p]) => p));
  settled.forEach((r, i) => {
    const name = jobs[i][0];
    if (r.status === 'rejected') {
      errors.push(name);
      return;
    }
    const value = Array.isArray(r.value) ? { events: r.value, errors: [] } : r.value;
    events.push(...value.events.filter(inRange));
    errors.push(...(value.errors || []));
  });

  // A match can arrive both from its configured league and from the favorites
  // source – the configured version wins (better league label)
  const byEspnId = new Map();
  const deduped = [];
  for (const ev of events) {
    if (!ev.espnId) {
      deduped.push(ev);
      continue;
    }
    const prev = byEspnId.get(ev.espnId);
    if (!prev) {
      byEspnId.set(ev.espnId, ev);
      deduped.push(ev);
    } else if (prev.id.startsWith('espn-fav-') && !ev.id.startsWith('espn-fav-')) {
      deduped[deduped.indexOf(prev)] = ev;
      byEspnId.set(ev.espnId, ev);
    }
  }

  // One extra row per slot with several simultaneous matches - subscribable
  // like any other event, and built after the dedupe so no match is counted
  // twice.
  deduped.push(...conferenceEvents(deduped));

  // Set the broadcast only here: feed and calendar sync both read `tv`, so
  // this single point covers both paths.
  for (const ev of deduped) ev.tv = tvForEvent(ev, tvSettings.country, ev.tv);

  // Same kick-off: the conference sits above the matches it stands for
  deduped.sort(
    (a, b) =>
      new Date(a.start) - new Date(b.start) ||
      (a.isConference ? 0 : 1) - (b.isConference ? 0 : 1)
  );
  return { events: deduped, errors, from, to, generatedAt: new Date().toISOString() };
}

// ---------------------------------------------------------------------------
// Calendar subscription: subscribed matches + live ICS feed
// ---------------------------------------------------------------------------

const SUBS_FILE = path.join(__dirname, 'data', 'subscriptions.json');
const FAVS_FILE = path.join(__dirname, 'data', 'favorites.json');

// Favorite clubs live on the server so they apply in every browser
let favorites = [];

function loadFavorites() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FAVS_FILE, 'utf8'));
    favorites = Array.isArray(parsed) ? parsed : [];
  } catch {
    favorites = [];
  }
}

function saveFavorites() {
  fs.mkdirSync(path.dirname(FAVS_FILE), { recursive: true });
  fs.writeFileSync(FAVS_FILE, JSON.stringify(favorites, null, 2));
}
const TOKEN_FILE = path.join(__dirname, 'data', 'feed-token.txt');

// The feed sits behind a secret token so it cannot be discovered even if the
// server is made publicly reachable.
let feedToken = '';

function loadToken() {
  try {
    feedToken = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    feedToken = '';
  }
  if (!/^[a-f0-9]{32}$/.test(feedToken)) {
    feedToken = require('crypto').randomBytes(16).toString('hex');
    fs.mkdirSync(path.dirname(TOKEN_FILE), { recursive: true });
    fs.writeFileSync(TOKEN_FILE, feedToken + '\n', { mode: 0o600 });
  }
  return feedToken;
}

function feedPath() {
  return `/calendar/${feedToken}.ics`;
}

// Public address (Tailscale Funnel). Written by bin/sportsync-share and read
// fresh on every request – no restart needed.
function publicUrl() {
  const fromEnv = process.env.SPORTSYNC_PUBLIC_URL;
  if (fromEnv) return fromEnv.trim().replace(/\/$/, '');
  try {
    return fs
      .readFileSync(path.join(__dirname, 'data', 'public-url.txt'), 'utf8')
      .trim()
      .replace(/\/$/, '');
  } catch {
    return '';
  }
}

// { [eventId]: { snapshot of the event, seq, updatedAt } }
let subs = {};

// Values stored in earlier versions that have since been renamed. matchKey()
// contains the sport, so a stored 'fussball' would no longer match the live
// 'football' – every affected subscription would silently look unsubscribed and
// come back into the calendar a second time when ticked again.
const LEGACY_SPORTS = { fussball: 'football' };
const LEGACY_LEAGUES = {
  'Österr. Bundesliga': 'Austrian Bundesliga',
  'Super League (CH)': 'Swiss Super League',
  'UEFA Supercup': 'UEFA Super Cup',
};

function migrateSubs() {
  let changed = 0;
  for (const sub of Object.values(subs)) {
    if (sub && LEGACY_SPORTS[sub.sport]) {
      sub.sport = LEGACY_SPORTS[sub.sport];
      changed++;
    }
    if (sub && LEGACY_LEAGUES[sub.league]) sub.league = LEGACY_LEAGUES[sub.league];
    for (const team of (sub && sub.teams) || []) {
      if (team && LEGACY_SPORTS[team.sport]) team.sport = LEGACY_SPORTS[team.sport];
    }
  }
  if (changed) {
    console.log(`[SUBS] migrated ${changed} entries to the renamed sport keys`);
    saveSubs();
  }
}

function loadSubs() {
  try {
    subs = JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8'));
  } catch {
    subs = {};
  }
  migrateSubs();
  dedupeSubs();
}

function saveSubs() {
  fs.mkdirSync(path.dirname(SUBS_FILE), { recursive: true });
  fs.writeFileSync(SUBS_FILE, JSON.stringify(subs, null, 2));
}

// The same match can arrive under different ids depending on the source: as
// "espn-fav-<espnId>" via the favorites source, as "espn-soc-<league>-<espnId>"
// via the configured league. If a source drops out or a league is configured
// later, the id changes – without a shared key the match would look
// unsubscribed afterwards and would land in the calendar a second time when
// ticked again.
function matchKey(ev) {
  if (ev && ev.espnId) return `espn:${ev.sport || 'football'}:${ev.espnId}`;
  return `id:${(ev && ev.id) || ''}`;
}

function subKey(id) {
  return matchKey({ ...subs[id], id });
}

// The same match key exists only once in the subscription
function findSubKey(key) {
  return Object.keys(subs).find((k) => subKey(k) === key) || null;
}

// Clean up legacy data: two entries for one match = two calendar events
function dedupeSubs() {
  const keep = new Map(); // matchKey -> id
  let removed = 0;
  for (const id of Object.keys(subs)) {
    const key = subKey(id);
    const existing = keep.get(key);
    if (!existing) {
      keep.set(key, id);
      continue;
    }
    // The version from the configured league wins (better league label)
    const winner = existing.startsWith('espn-fav-') && !id.startsWith('espn-fav-') ? id : existing;
    delete subs[winner === id ? existing : id];
    keep.set(key, winner);
    removed++;
  }
  if (removed) {
    console.log(`[SUBS] merged ${removed} duplicate entries`);
    saveSubs();
  }
  return removed;
}

// Only query the ranges that actually contain subscribed matches
function subscriptionRanges() {
  const days = new Set();
  for (const s of Object.values(subs)) {
    const d = new Date(s.start);
    if (Number.isFinite(d.getTime())) days.add(d.toISOString().slice(0, 10));
  }
  if (!days.size) return [];

  const sorted = [...days].sort();
  const ranges = [];
  let start = sorted[0];
  let end = sorted[0];
  for (const day of sorted.slice(1)) {
    const gap = (new Date(day) - new Date(end)) / 86400e3;
    // Build contiguous blocks, but never longer than 30 days at a time
    if (gap <= 10 && (new Date(day) - new Date(start)) / 86400e3 <= 30) {
      end = day;
    } else {
      ranges.push([start, end]);
      start = end = day;
    }
  }
  ranges.push([start, end]);
  return ranges;
}

// Fetch current data for all subscribed matches. Matches that can no longer be
// found fall back to the stored state, so a brief source outage does not delete
// calendar entries.
async function subscribedEvents() {
  if (!Object.keys(subs).length) return [];
  // The lookup goes by match key, not by the source's id – otherwise the link
  // breaks as soon as the same match arrives from a different source, and the
  // calendar would be stuck on the old state.
  const keys = new Set(Object.keys(subs).map(subKey));

  const favTeamIds = [
    ...new Set(Object.values(subs).flatMap((s) => (s.teams || []).map((t) => t.id))),
  ];

  const found = new Map();
  const results = await Promise.allSettled(
    subscriptionRanges().map(([from, to]) => getEvents(from, to, favTeamIds))
  );
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const ev of r.value.events) {
      const key = matchKey(ev);
      if (keys.has(key)) found.set(key, ev);
    }
  }

  const out = [];
  for (const [id, stored] of Object.entries(subs)) {
    const live = found.get(subKey(id));
    if (!live) {
      // Matches the sources no longer return (usually past ones) are served from
      // the snapshot. Its `tv` may predate the broadcast table or hold ESPN's US
      // market data, so resolve it again rather than passing it through.
      out.push({ ...stored, id, tv: tvForEvent(stored, tvSettings.country, '') });
      continue;
    }
    // Postponement detected → bump the sequence so clients update reliably
    if (live.start !== stored.start || live.title !== stored.title) {
      subs[id] = { ...live, id, seq: (stored.seq || 0) + 1, updatedAt: new Date().toISOString() };
      saveSubs();
    }
    // The subscription id stays the anchor for UID and calendar entry
    out.push({ ...live, id, seq: subs[id].seq || 0, updatedAt: subs[id].updatedAt });
  }
  out.sort((a, b) => new Date(a.start) - new Date(b.start));
  return out;
}

// The feed is cached: Apple's calendar servers abort slow requests, and
// rebuilding takes several seconds depending on the cache. Delivery is always
// immediate, the refresh runs in the background.
let feedCache = { body: null, at: 0, building: null };
const FEED_FRESH_MS = 5 * 60e3;

function refreshFeed() {
  if (feedCache.building) return feedCache.building;
  feedCache.building = subscribedEvents()
    .then((events) => {
      feedCache = { body: buildFeed(events), at: Date.now(), building: null };
    })
    .catch((err) => {
      console.error('Building the feed failed:', err.message);
      feedCache.building = null;
    });
  return feedCache.building;
}

async function getFeedBody() {
  const fresh = feedCache.body && Date.now() - feedCache.at < FEED_FRESH_MS;
  if (fresh) return feedCache.body;
  const job = refreshFeed();
  // If an older state exists, serve it at once and refresh in the background
  if (feedCache.body) return feedCache.body;
  await job;
  return feedCache.body || buildFeed([]);
}

// --- Automatic calendar sync -------------------------------------------------
// Active as soon as data/calendar-sync.txt exists (holds the calendar name).
// Toggle with: sportsync-calendar --auto  or  --auto-off

const CAL_SYNC_FILE = path.join(__dirname, 'data', 'calendar-sync.txt');
let calSyncTimer = null;

function calendarSyncName() {
  try {
    return fs.readFileSync(CAL_SYNC_FILE, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

// A sync takes a good 30 seconds depending on the sources. If two ran at
// once, both would read the calendar before the other had written – and
// create the same matches twice. So only ever one; latecomers are queued
// behind it.
let calSyncRunning = false;
let calSyncPending = false;

function runCalendarSync() {
  const name = calendarSyncName();
  if (!name) return;
  if (calSyncRunning) {
    calSyncPending = true;
    return;
  }
  calSyncRunning = true;
  require('child_process').execFile(
    path.join(__dirname, 'bin', 'sportsync-calendar'),
    [],
    { env: { ...process.env, SPORTSYNC_CALENDAR: name }, timeout: 180000 },
    (err, stdout, stderr) => {
      calSyncRunning = false;
      const lastLine = (stdout || '').trim().split('\n').pop();
      if (err) {
        const reason = (stderr || '').trim().split('\n').filter(Boolean).pop() || err.message;
        console.error('[CALENDAR] sync failed:', String(reason).slice(0, 200));
      } else if (lastLine) console.log('[CALENDAR]', lastLine);
      if (calSyncPending) {
        calSyncPending = false;
        scheduleCalendarSync(2000);
      }
    }
  );
}

// Do not start right after a change – collect first, then sync once
function scheduleCalendarSync(delayMs = 4000) {
  if (!calendarSyncName()) return;
  clearTimeout(calSyncTimer);
  calSyncTimer = setTimeout(runCalendarSync, delayMs);
}

// Keys are the `sport` values of the sources (football, nfl, basketball,
// handball, mma, tennis, f1) – UFC and Oktagon share "mma".
// A sport missing here gets no symbol on the calendar entry and the default
// duration of 2 hours.
const SPORT_EMOJI = {
  football: '⚽',
  nfl: '🏈',
  basketball: '🏀',
  handball: '🤾',
  mma: '🥊',
  tennis: '🎾',
  f1: '🏎',
};
const DURATION_MIN = {
  football: 115,
  nfl: 195,
  basketball: 150,
  handball: 105, // 2 x 30 minutes plus half-time and build-up
  mma: 300, // the whole fight night, not a single bout
  tennis: 150,
  f1: 120,
};

function icsEscape(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

function icsDate(d) {
  return new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// Fold lines to 75 octets per RFC 5545
function icsFold(line) {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch, 'utf8') > 73) {
      out.push(cur);
      cur = ' ';
    }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n');
}

// Note of a calendar entry: competition, broadcast and - for a conference -
// the pairings it covers. Feed and macOS sync use the same text.
function eventNote(ev) {
  const lines = [ev.league];
  if (ev.tv) lines.push(`Broadcast: ${ev.tv}`);
  if (ev.members?.length) lines.push('', ...ev.members.map((m) => `\u00b7 ${m.title}`));
  return lines.join('\n');
}

function buildFeed(events) {
  const stamp = icsDate(new Date());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SportSync Weekly Planner//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:SportSync',
    'NAME:SportSync',
    'X-WR-CALDESC:Subscribed events from SportSync',
    `X-WR-TIMEZONE:${LOCAL_TZ}`,
    // Refresh interval for the calendar client
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];

  for (const ev of events) {
    const start = new Date(ev.start);
    const end = new Date(start.getTime() + (DURATION_MIN[ev.sport] || 120) * 60e3);
    const emoji = SPORT_EMOJI[ev.sport] || '';
    lines.push(
      'BEGIN:VEVENT',
      // Stable UID: the same match stays the same calendar entry
      `UID:${ev.id}@sportsync.local`,
      `DTSTAMP:${stamp}`,
      `SEQUENCE:${ev.seq || 0}`,
      ...(ev.updatedAt ? [`LAST-MODIFIED:${icsDate(ev.updatedAt)}`] : []),
      `DTSTART:${icsDate(start)}`,
      `DTEND:${icsDate(end)}`,
      icsFold(`SUMMARY:${icsEscape(`${emoji} ${ev.title}`)}`),
      icsFold(`DESCRIPTION:${icsEscape(eventNote(ev))}`),
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      icsFold(`DESCRIPTION:${icsEscape(`Starting soon: ${ev.title}`)}`),
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VEVENT'
    );
  }

  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  // localLogo() allows the same extensions – without a matching type the
  // browser will not display custom logo files
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (url.pathname === '/api/events') {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const valid = /^\d{4}-\d{2}-\d{2}$/;
    if (!valid.test(from || '') || !valid.test(to || '')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Provide from/to as YYYY-MM-DD' }));
    }
    const days = (new Date(to) - new Date(from)) / 86400e3;
    if (days < 0 || days > 31) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Range must not exceed 31 days' }));
    }
    const favs = (url.searchParams.get('favs') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 100);
    try {
      const payload = await getEvents(from, to, favs);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(payload));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String(err.message || err) }));
    }
  }

  // No feed without a valid token
  if (url.pathname === '/calendar.ics' || url.pathname.startsWith('/calendar/')) {
    if (url.pathname !== feedPath()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found. The subscription address is shown in SportSync under Settings > Calendar.');
    }
    // Log whether and by whom the feed is fetched
    const ip = req.socket.remoteAddress || '?';
    const ua = (req.headers['user-agent'] || 'no user agent').slice(0, 90);
    console.log(`[FEED] ${new Date().toISOString()}  ${ip}  ${ua}`);

    try {
      const body = await getFeedBody();
      res.writeHead(200, {
        'Content-Type': 'text/calendar; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Content-Disposition': 'inline; filename="sportsync.ics"',
      });
      return res.end(body);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Feed error: ' + String(err.message || err));
    }
  }

  // Resolved subscriptions with up-to-date kick-off times – the basis for the
  // calendar sync (bin/sportsync-calendar)
  if (url.pathname === '/api/subscriptions/live') {
    try {
      const events = await subscribedEvents();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify(
          events.map((ev) => ({
            id: ev.id,
            summary: `${SPORT_EMOJI[ev.sport] || ''} ${ev.title}`.trim(),
            league: ev.league,
            tv: ev.tv || '',
            note: eventNote(ev),
            start: ev.start,
            durationMin: DURATION_MIN[ev.sport] || 120,
          }))
        )
      );
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String(err.message || err) }));
    }
  }

  if (url.pathname === '/api/subscriptions') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ items: subs }));
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => {
        body += c;
        if (body.length > 1e6) req.destroy();
      });
      return req.on('end', () => {
        try {
          const { id, on, event } = JSON.parse(body || '{}');
          if (!id) throw new Error('id missing');
          const key = matchKey({ ...(event || subs[id] || {}), id });
          if (on) {
            // If the match is already subscribed under a different id, the
            // existing entry is carried on – otherwise a second calendar
            // event for the same match would appear.
            const targetId = findSubKey(key) || id;
            subs[targetId] = {
              ...(event || {}),
              id: targetId,
              seq: subs[targetId]?.seq || 0,
              updatedAt: new Date().toISOString(),
            };
            // A conference stands for the whole slot: its single matches would
            // only duplicate it in the calendar, so they go.
            const covered = new Set((event?.members || []).map((m) => matchKey(m)));
            if (covered.size) {
              for (const k of Object.keys(subs)) {
                if (k !== targetId && covered.has(subKey(k))) delete subs[k];
              }
            }
          } else {
            // Unticking clears every id that refers to the same match
            for (const k of Object.keys(subs)) {
              if (k === id || subKey(k) === key) delete subs[k];
            }
          }
          saveSubs();
          feedCache = { body: null, at: 0, building: null }; // Feed neu aufbauen
          refreshFeed();
          scheduleCalendarSync(); // follow up in the calendar, if enabled
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, count: Object.keys(subs).length }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err.message || err) }));
        }
      });
    }
  }

  if (url.pathname === '/api/feed') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ path: feedPath(), publicUrl: publicUrl() || null }));
  }

  if (url.pathname === '/api/favorites') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ favorites }));
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => {
        body += c;
        if (body.length > 1e6) req.destroy();
      });
      return req.on('end', () => {
        try {
          const incoming = JSON.parse(body || '{}').favorites;
          if (!Array.isArray(incoming)) throw new Error('favorites must be a list');
          favorites = incoming
            .filter((f) => f && typeof f.id === 'string')
            .slice(0, 300)
            .map((f) => ({ id: f.id, name: String(f.name || f.id) }));
          saveFavorites();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: true, count: favorites.length }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err.message || err) }));
        }
      });
    }
  }

  if (url.pathname === '/api/tv') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(
        JSON.stringify({
          country: tvSettings.country,
          channels: myChannels(),
          available: tvChannelCatalog(tvSettings.country),
          asOf: tvAsOf,
        })
      );
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (c) => {
        body += c;
        if (body.length > 1e6) req.destroy();
      });
      return req.on('end', () => {
        try {
          const incoming = JSON.parse(body || '{}');
          if (incoming.country !== undefined) {
            if (!COUNTRIES.includes(incoming.country)) throw new Error('Unknown country');
            tvSettings.country = incoming.country;
          }
          if (incoming.channels !== undefined) {
            if (!Array.isArray(incoming.channels)) throw new Error('channels must be a list');
            // always applies to the currently selected country
            tvSettings.channels[tvSettings.country] = incoming.channels.slice(0, 100).map(String);
          }
          saveTvSettings();
          // The calendar note depends on this – rebuild the feed and follow up
          feedCache = { body: null, at: 0, building: null };
          refreshFeed();
          scheduleCalendarSync();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: true,
              country: tvSettings.country,
              channels: myChannels(),
              available: tvChannelCatalog(tvSettings.country),
            })
          );
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: String(err.message || err) }));
        }
      });
    }
  }

  if (url.pathname === '/api/config') {
    try {
      const groups = await getLeagueGroups();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ groups }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String(err.message || err) }));
    }
  }

  if (url.pathname === '/api/teams') {
    try {
      const payload = await getTeamCatalog();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(payload));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: String(err.message || err) }));
    }
  }

  // Static files
  let filePath = path.join(PUBLIC_DIR, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(filePath, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(buf);
  });
});

loadSubs();
loadFavorites();
loadToken();
loadTvRights();

server.listen(PORT, () => {
  console.log(`SportSync is running at http://localhost:${PORT}`);
  console.log(`Calendar feed:  ${publicUrl() || `http://localhost:${PORT}`}${feedPath()}`);
  // Warm up the feed so the first external request answers immediately
  refreshFeed();
  // and keep it current regularly, even without requests
  setInterval(refreshFeed, FEED_FRESH_MS).unref();

  if (calendarSyncName()) {
    console.log(`Calendar sync active: "${calendarSyncName()}" (every 15 minutes)`);
    scheduleCalendarSync(8000);
    setInterval(runCalendarSync, 15 * 60e3).unref();
  }
});
