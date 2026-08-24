// SportSync – frontend
// Week view, filters, calendar subscription.
//
// Times follow the viewer: the browser reports its own zone and formatting
// conventions, so the same server data reads correctly in Berlin, London and
// New York without any configuration.
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const LOCALE = navigator.language || 'en';

const SPORTS = [
  { key: 'football', icon: '⚽', label: 'Football' },
  { key: 'nfl', icon: '🏈', label: 'NFL' },
  { key: 'handball', icon: '🤾', label: 'Handball' },
  { key: 'f1', icon: '🏎️', label: 'Formula 1' },
  { key: 'tennis', icon: '🎾', label: 'Tennis' },
  { key: 'mma', icon: '🥊', label: 'MMA' },
  { key: 'basketball', icon: '🏀', label: 'Basketball' },
];

const SPORT_KEYS = SPORTS.map((s) => s.key);

// Straighten icons inside skewed elements (counter-skew to skew(-8deg))
function iconHtml(icon) {
  return `<span class="icon">${icon}</span>`;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const state = {
  weekOffset: 0, // 0 = current week
  events: [],
  errors: [],
  // Sports are tabs: exactly one is active at a time. There is deliberately no
  // "All" tab – every sport has its own leagues, filters and reading order, and
  // mixed together the list becomes unreadable.
  // Stored values that are no longer valid fall back to the first tab.

  sport: SPORT_KEYS.includes(loadPref('sport', [])[0]) ? loadPref('sport', [])[0] : SPORT_KEYS[0],
  // Two separate things:
  // hiddenLeagues = Settings ("I never want this league") – removes the league
  //   entirely, including from the filter chips.
  // viewHidden = filter chips above the list ("hide it for now") – leaves the
  //   settings untouched.
  hiddenLeagues: loadPref('hiddenLeagues', []),
  viewHidden: loadPref('viewHidden', []),
  favorites: loadPref('favorites', []), // [{id, name}] – favorite clubs
  onlyFavorites: loadPref('onlyFavorites', [])[0] === true, // "favorites only" filter
  // Subscribed matches live on the server (not in the browser) so the calendar
  // feed can serve them even with no browser open
  subscribed: new Map(), // id -> event
  subKeys: new Set(), // matchKey of subscribed matches – independent of source
  coveredKeys: new Set(), // matches a subscribed conference already carries
  feed: null, // { path, publicUrl } – address of the calendar subscription
  leagueLogos: {}, // league name -> crest, for the badges in the list
  lastSync: null,
  catalog: null, // club catalog from the server (loaded lazily)
  allLeagues: null, // flat list of all configured leagues
  leagueGroups: null, // grouped by country, for the accordion
  openGroups: new Set(), // expanded country groups
  tv: null, // { country, channels, available, asOf } – broadcast settings
};

function favIds() {
  return new Set(state.favorites.map((f) => f.id));
}

function loadPref(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem('sportsync:' + key));
    return Array.isArray(v) ? v : fallback;
  } catch {
    return fallback;
  }
}
function savePref(key, val) {
  localStorage.setItem('sportsync:' + key, JSON.stringify(val));
}

// ---------------------------------------------------------------------------
// Date helpers (all relative to the viewer's timezone)
// ---------------------------------------------------------------------------

// 'sv-SE' is not a language choice but a trick: it is the locale that formats
// dates as YYYY-MM-DD, which is exactly the key we group days by.
const dayKeyFmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ });
const timeFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const dayLabelFmt = new Intl.DateTimeFormat(LOCALE, {
  timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long',
});
const rangeFmt = new Intl.DateTimeFormat(LOCALE, { timeZone: TZ, day: '2-digit', month: '2-digit' });

function todayKey() {
  return dayKeyFmt.format(new Date());
}

// Monday of the week at the given offset, as YYYY-MM-DD
function weekDays(offset) {
  const now = new Date(todayKey() + 'T12:00:00Z'); // fixed anchor, DST-safe
  const dow = (now.getUTCDay() + 6) % 7; // 0 = Monday
  const monday = new Date(now.getTime() + (offset * 7 - dow) * 86400e3);
  return Array.from({ length: 7 }, (_, i) =>
    new Date(monday.getTime() + i * 86400e3).toISOString().slice(0, 10)
  );
}

// ---------------------------------------------------------------------------
// Loading data
// ---------------------------------------------------------------------------

let loadToken = 0;

async function loadWeek() {
  const days = weekDays(state.weekOffset);
  const token = ++loadToken;
  document.getElementById('weekLabel').textContent =
    `${rangeFmt.format(new Date(days[0] + 'T12:00Z'))} – ${rangeFmt.format(new Date(days[6] + 'T12:00Z'))}`;
  document.getElementById('content').innerHTML =
    '<div id="loading" class="loading">Loading events<span class="dots"></span></div>';
  document.getElementById('banner').classList.add('hidden');

  try {
    // Send favorites along – the server looks for their matches across all
    // competitions, including ones that are not configured at all
    const favParam = state.favorites.map((f) => encodeURIComponent(f.id)).join(',');
    const res = await fetch(
      `/api/events?from=${days[0]}&to=${days[6]}` + (favParam ? `&favs=${favParam}` : '')
    );
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    const data = await res.json();
    if (token !== loadToken) return; // stale request
    state.events = data.events;
    state.errors = data.errors || [];
  } catch (err) {
    if (token !== loadToken) return;
    state.events = [];
    state.errors = ['Server: ' + err.message];
  }
  render();
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

// What we filter on. Usually the league itself – tennis instead filters by
// category (ATP 1000 …) while the badge shows the venue.
function filterKey(ev) {
  return ev.group || ev.league;
}

function isFavMatch(ev, favs) {
  return (ev.teams || []).some((t) => favs.has(t.id));
}

// Leagues that get a chip for the current sport. Only competitions that are
// configured and enabled in Settings.
function chipLeagues() {
  const configured = new Set((state.allLeagues || []).map((l) => l.name));
  return [...new Set(
    state.events
      .filter((e) => e.sport === state.sport)
      .map(filterKey)
      .filter((name) => !configured.size || configured.has(name))
      .filter((name) => !state.hiddenLeagues.includes(name))
  )];
}

function visibleEvents() {
  const days = new Set(weekDays(state.weekOffset));
  const favs = favIds();

  // If the chip row narrows the selection, it applies strictly: only what is
  // explicitly ticked counts. Otherwise favorites from other competitions would
  // slip through even though just one league is selected.
  const chips = chipLeagues();
  const activeChips = new Set(chips.filter((n) => !state.viewHidden.includes(n)));
  const narrowed = activeChips.size < chips.length;

  return state.events.filter((ev) => {
    if (!days.has(dayKeyFmt.format(new Date(ev.start)))) return false;

    // The favorites filter sits above the tabs: it shows the matches of all
    // favorite clubs, whatever the sport.
    const fav = isFavMatch(ev, favs);
    if (state.onlyFavorites) return fav;

    if (ev.sport !== state.sport) return false;

    const key = filterKey(ev);
    if (narrowed) return activeChips.has(key);

    // Without narrowing, favorites override the settings:
    // Ajax stays visible even when the Eredivisie is switched off there
    if (fav) return true;
    return !state.hiddenLeagues.includes(key);
  });
}

function render() {
  renderSportChips();
  renderLeagueChips();
  renderBanner();
  renderList();
  renderSelectionBar();
}

function selectSport(key) {
  state.sport = key;
  savePref('sport', [key]);
  // The favorites filter hides the tabs – picking one means you want to see it
  if (state.onlyFavorites) {
    state.onlyFavorites = false;
    savePref('onlyFavorites', [false]);
  }
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderSportChips() {
  const counts = {};
  for (const ev of state.events) counts[ev.sport] = (counts[ev.sport] || 0) + 1;
  const el = document.getElementById('sportChips');
  el.innerHTML = '';

  for (const s of SPORTS) {
    const chip = document.createElement('button');
    // With the favorites filter on, no sport is selected – otherwise it would
    // look as if the tab were narrowing the list
    const active2 = !state.onlyFavorites && state.sport === s.key;
    chip.className = 'chip sport-tab' + (active2 ? ' active' : '');
    chip.innerHTML = `${iconHtml(s.icon)} ${s.label}<span class="count">${counts[s.key] || 0}</span>`;
    chip.onclick = () => selectSport(s.key);
    el.appendChild(chip);
  }

  // Favorites filter – only useful once at least one club is favorited
  if (!state.favorites.length) return;
  const favs = favIds();
  const count = state.events.filter((ev) => isFavMatch(ev, favs)).length;
  const favChip = document.createElement('button');
  favChip.className = 'chip fav-chip-filter' + (state.onlyFavorites ? ' active' : '');
  favChip.title = state.onlyFavorites
    ? 'Clear the filter and show everything again'
    : 'Show only my favorite clubs';
  favChip.innerHTML = `${iconHtml('★')} Favorites<span class="count">${count}</span>`;
  favChip.onclick = () => {
    state.onlyFavorites = !state.onlyFavorites;
    savePref('onlyFavorites', [state.onlyFavorites]);
    render();
  };
  el.appendChild(favChip);
}

function renderLeagueChips() {
  const el = document.getElementById('leagueChips');
  el.innerHTML = '';
  // With "favorites only", league switches would have no effect
  if (state.onlyFavorites) return;

  // Only configured leagues get a switch. Competitions that arrive purely via a
  // favorite (e.g. Eredivisie or Club Friendly) cannot be hidden anyway – a chip
  // for them would be misleading.
  const leagues = chipLeagues().sort((a, b) => a.localeCompare(b, 'de'));
  if (leagues.length < 2) return;

  // The chips are a pure view filter (viewHidden) – they do not change the
  // league selection in Settings.
  const allVisible = leagues.every((lg) => !state.viewHidden.includes(lg));
  const allChip = document.createElement('button');
  allChip.className = 'chip small all-chip' + (allVisible ? ' active' : '');
  allChip.innerHTML = allVisible
    ? iconHtml('✕') + ' All leagues off'
    : iconHtml('✓') + ' All leagues on';
  allChip.onclick = () => {
    state.viewHidden = allVisible
      ? [...new Set([...state.viewHidden, ...leagues])]
      : state.viewHidden.filter((l) => !leagues.includes(l));
    savePref('viewHidden', state.viewHidden);
    render();
  };
  el.appendChild(allChip);

  for (const lg of leagues) {
    const chip = document.createElement('button');
    const active = !state.viewHidden.includes(lg);
    chip.className = 'chip small' + (active ? ' active' : '');
    chip.textContent = lg;
    chip.onclick = () => {
      state.viewHidden = active
        ? [...state.viewHidden, lg]
        : state.viewHidden.filter((l) => l !== lg);
      savePref('viewHidden', state.viewHidden);
      render();
    };
    el.appendChild(chip);
  }
}

function renderBanner() {
  const el = document.getElementById('banner');
  if (!state.errors.length) return el.classList.add('hidden');
  el.textContent = '⚠️ Unavailable: ' + state.errors.join(', ') + ' – showing everything else.';
  el.classList.remove('hidden');
}

// Small crest; if an image fails, a neutral placeholder remains
function crestEl(url, title2, cls) {
  const el = document.createElement(url ? 'img' : 'span');
  // Modifier deliberately "no-logo" – ".empty" is already taken by the empty state
  el.className = 'crest ' + cls + (url ? '' : ' no-logo');
  if (url) {
    el.src = url;
    el.alt = '';
    el.loading = 'lazy';
    el.onerror = () => el.replaceWith(crestEl(null, title2, cls));
  }
  if (title2) el.title = title2;
  return el;
}

function buildEventRow(ev, nowMs) {
  const row = document.createElement('div');
  const subscribed2 = isSubscribed(ev);
  // Covered = part of a subscribed conference, so already in the calendar
  const covered = !subscribed2 && state.coveredKeys.has(matchKey(ev));
  const isPast = new Date(ev.start).getTime() < nowMs - 3 * 3600e3;
  row.className =
    'event-row' +
    (subscribed2 ? ' selected' : '') +
    (covered ? ' covered' : '') +
    (isPast ? ' past' : '');
  row.tabIndex = 0;
  row.role = 'button';
  row.title = subscribed2
    ? 'Remove from calendar'
    : covered
      ? 'Part of the conference – add separately anyway'
      : 'Add to calendar';

  const time = document.createElement('span');
  time.className = 'event-time' + (ev.timeTbd ? ' tbd' : '');
  // If the kick-off is not settled yet, "00:00" would be misleading
  time.textContent = ev.timeTbd ? '--:--' : timeFmt.format(new Date(ev.start));
  if (ev.timeTbd) time.title = 'Kick-off time not scheduled yet';
  row.appendChild(time);

  // League badge with crest. The column has a fixed width so the pairings line
  // up – the badge inside only grows as wide as its content.
  const spalte = document.createElement('span');
  spalte.className = 'league-col';
  const tag = document.createElement('span');
  tag.className = `league-tag s-${ev.sport}`;
  tag.title = ev.league;
  // An event's own logo (tennis) takes precedence over the catalog logo.
  // Qualifiers are not in the catalog – there the logo of the main competition
  // applies (Champions League Qualifying → Champions League).
  const ligaLogo =
    ev.leagueLogo || state.leagueLogos?.[ev.league] || state.leagueLogos?.[ev.group];
  if (ligaLogo) tag.appendChild(crestEl(ligaLogo, ev.league, 'league-crest'));
  const ligaName = document.createElement('span');
  ligaName.textContent = ev.league;
  tag.appendChild(ligaName);
  spalte.appendChild(tag);
  row.appendChild(spalte);

  // Pairing: with crests for known teams, otherwise just the title
  const title = document.createElement('span');
  title.className = 'event-title';
  if (ev.teams?.length === 2) {
    // Mirrored around the VS: names outside, crests inside
    title.classList.add('duell');
    const [home, away] = ev.teams;
    // If neither side has an image (combat sports), show no placeholders at all
    const withCrest = !!(home.logo || away.logo);
    const crest = (t) => (withCrest ? [crestEl(t.logo, t.name, 'team-crest')] : []);

    const leftSide = document.createElement('span');
    leftSide.className = 'team home';
    const homeName = document.createElement('span');
    homeName.className = 'team-name-inline';
    homeName.textContent = home.name;
    leftSide.append(homeName, ...crest(home));

    const vs = document.createElement('span');
    vs.className = 'vs';
    // NFL reads as "away @ home" – there the @ stays
    vs.textContent = ev.sep === '@' ? '@' : 'VS';

    const rightSide = document.createElement('span');
    rightSide.className = 'team away';
    const awayName = document.createElement('span');
    awayName.className = 'team-name-inline';
    awayName.textContent = away.name;
    rightSide.append(...crest(away), awayName);

    title.append(leftSide, vs, rightSide);
  } else {
    const single = document.createElement('span');
    single.className = 'solo-title';
    single.textContent = ev.title;
    title.appendChild(single);
  }
  title.title = ev.title;
  row.appendChild(title);

  // Note on the right: tournament round or event name
  const note = document.createElement('span');
  note.className = 'event-note';
  note.textContent = ev.note || '';
  row.appendChild(note);

  // Holographic shine when toggling
  const shine = document.createElement('span');
  shine.className = 'shine';
  row.appendChild(shine);

  const toggle = () => {
    const an = !isSubscribed(ev);
    row.classList.toggle('selected', an);
    row.title = an ? 'Remove from calendar' : 'Add to calendar';
    if (an) {
      row.classList.remove('shining');
      void row.offsetWidth; // force the animation to restart
      row.classList.add('shining');
    }
    toggleSubscription(ev, an);
  };

  row.onclick = toggle;
  row.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  };
  return row;
}

// Slim bar above a block of simultaneous matches. It carries the whole slot:
// clicking it puts one calendar entry there instead of one per match.
function buildConferenceHead(conf, nowMs) {
  const head = document.createElement('div');
  const subscribed2 = isSubscribed(conf);
  const isPast = new Date(conf.start).getTime() < nowMs - 3 * 3600e3;
  head.className = 'conf-head' + (subscribed2 ? ' selected' : '') + (isPast ? ' past' : '');
  head.tabIndex = 0;
  head.role = 'button';
  // The tooltip names what the conference covers
  head.title = (conf.members || []).map((m) => m.title).join('\n');

  // The bar names the competition itself, so the rows beneath it are readable
  // even when two slots start at the same time. `conf.title` stays the title of
  // the calendar entry.
  const label = document.createElement('span');
  label.className = 'conf-label';
  label.textContent = ['Conference', conf.league, `${(conf.members || []).length} matches`, conf.tv]
    .filter(Boolean)
    .join(' · ');
  head.appendChild(label);

  const action = document.createElement('span');
  action.className = 'conf-action';
  action.textContent = subscribed2 ? '✓ In calendar' : '+ Calendar';
  head.appendChild(action);

  const toggle = () => toggleSubscription(conf, !isSubscribed(conf));
  head.onclick = toggle;
  head.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  };
  return head;
}

function renderList() {
  const content = document.getElementById('content');
  content.innerHTML = '';
  const events = visibleEvents();
  if (!events.length) {
    content.innerHTML = '<div class="empty">No events match the current selection.</div>';
    return;
  }

  const tKey = todayKey();
  const nowMs = Date.now();
  const favs = favIds();
  const byDay = new Map();
  for (const ev of events) {
    const key = dayKeyFmt.format(new Date(ev.start));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(ev);
  }

  for (const day of weekDays(state.weekOffset)) {
    const list = byDay.get(day);
    if (!list) continue;

    const section = document.createElement('section');
    section.className = 'day-section';

    const header = document.createElement('div');
    header.className = 'day-header' + (day === tKey ? ' today' : '');
    header.innerHTML =
      `<h2>${dayLabelFmt.format(new Date(day + 'T12:00Z'))}</h2>` +
      (day === tKey ? '<span class="today-tag">TODAY</span>' : '') +
      // The conference is a bar, not an event of its own – it does not count
      `<span class="day-count">${list.filter((e) => !e.isConference).length} events</span>`;
    section.appendChild(header);

    // Which match belongs to which conference? The matches of one slot are
    // drawn as a block underneath its bar, wherever the first of them falls in
    // the day's order.
    const byMember = new Map();
    for (const conf of list.filter((e) => e.isConference)) {
      for (const m of conf.members || []) byMember.set(matchKey(m), conf);
    }
    const done = new Set();

    for (const ev of list) {
      if (ev.isConference) continue;
      const conf = byMember.get(matchKey(ev));
      if (!conf) {
        section.appendChild(buildEventRow(ev, nowMs));
        continue;
      }
      if (done.has(conf.id)) continue;
      done.add(conf.id);

      const group = document.createElement('div');
      group.className = 'conf-group';
      group.appendChild(buildConferenceHead(conf, nowMs));
      const body = document.createElement('div');
      body.className = 'conf-body';
      const keys = new Set((conf.members || []).map((m) => matchKey(m)));
      // Out of the day's list, so filters keep applying inside the group
      for (const member of list) {
        if (keys.has(matchKey(member))) body.appendChild(buildEventRow(member, nowMs));
      }
      group.appendChild(body);
      section.appendChild(group);
    }
    content.appendChild(section);
  }
}

// Counter in the Settings dialog (Calendar tab)
function renderSelectionBar() {
  const countEl = document.getElementById('calCount');
  if (countEl) countEl.textContent = String(state.subscribed.size);
  const lastEl = document.getElementById('calLast');
  if (lastEl) lastEl.textContent = state.lastSync || 'nothing yet';
}

// ---------------------------------------------------------------------------
// Calendar subscription
// ---------------------------------------------------------------------------

// The same match arrives under different ids depending on the source
// (favorites source vs. configured league). Must match matchKey() on the server.
function matchKey(ev) {
  if (ev && ev.espnId) return `espn:${ev.sport || 'football'}:${ev.espnId}`;
  return `id:${(ev && ev.id) || ''}`;
}

function isSubscribed(ev) {
  return state.subKeys.has(matchKey(ev));
}

function rebuildSubKeys() {
  state.subKeys = new Set(
    [...state.subscribed.entries()].map(([id, s]) => matchKey({ ...s, id }))
  );
  // Matches that a subscribed conference already covers. They stay clickable –
  // the row only shows that the calendar has them as part of the conference.
  state.coveredKeys = new Set(
    [...state.subscribed.values()].flatMap((s) => (s.members || []).map((m) => matchKey(m)))
  );
}

async function loadSubscriptions() {
  try {
    const res = await fetch('/api/subscriptions');
    const data = await res.json();
    state.subscribed = new Map(Object.entries(data.items || {}));
  } catch {
    state.subscribed = new Map();
  }
  rebuildSubKeys();
}

async function toggleSubscription(ev, on) {
  // Toggle optimistically, roll back on a server error
  const before = new Map(state.subscribed);
  const key = matchKey(ev);
  if (on) {
    state.subscribed.set(ev.id, ev);
    // A conference stands for the whole slot – the server drops the single
    // matches of that slot, the list follows suit
    const covered = new Set((ev.members || []).map((m) => matchKey(m)));
    for (const [id, s] of [...state.subscribed]) {
      if (covered.has(matchKey({ ...s, id }))) state.subscribed.delete(id);
    }
  } else {
    for (const [id, s] of [...state.subscribed]) {
      if (matchKey({ ...s, id }) === key) state.subscribed.delete(id);
    }
  }
  rebuildSubKeys();
  renderSelectionBar();
  // A conference changes other rows as well, so the list is redrawn
  if (ev.isConference) render();
  try {
    const res = await fetch('/api/subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ev.id, on, event: ev }),
    });
    if (!res.ok) throw new Error('Serverfehler');
    state.lastSync = new Intl.DateTimeFormat('de-DE', {
      timeZone: TZ,
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date());
  } catch {
    state.subscribed = before;
    rebuildSubKeys();
    renderSelectionBar();
    render();
  }
}

// Subscription address including the secret token; if a public address is set
// (Tailscale Funnel) that one wins – only it works with iCloud.
async function loadFeedInfo() {
  try {
    const res = await fetch('/api/feed');
    state.feed = await res.json();
  } catch {
    state.feed = null;
  }
}

function feedUrl() {
  if (!state.feed) return `${location.origin}/calendar.ics`;
  return (state.feed.publicUrl || location.origin) + state.feed.path;
}

// ---------------------------------------------------------------------------
// Settings: leagues and favorite clubs
// ---------------------------------------------------------------------------

// The catalog is only loaded when Settings is opened for the first time.
// League crests load early so the badges in the list can show them.
async function loadLeagueLogos() {
  try {
    const cfg = await (await fetch('/api/config')).json();
    state.leagueGroups = cfg.groups || [];
    state.allLeagues = state.leagueGroups.flatMap((g) => g.leagues);
    state.leagueLogos = Object.fromEntries(
      state.allLeagues.filter((l) => l.logo).map((l) => [l.name, l.logo])
    );
  } catch {
    state.leagueLogos = {};
  }
}

async function ensureCatalog() {
  if (state.catalog && state.allLeagues) return true;
  try {
    const [teamsRes, cfgRes] = await Promise.all([fetch('/api/teams'), fetch('/api/config')]);
    if (!teamsRes.ok || !cfgRes.ok) throw new Error('Serverfehler');
    const teams = await teamsRes.json();
    const cfg = await cfgRes.json();

    // Flat index: a club can play in several competitions
    const index = new Map();
    for (const g of teams.groups || []) {
      for (const t of g.teams) {
        if (!index.has(t.id))
          index.set(t.id, { id: t.id, name: t.name, logo: t.logo || null, leagues: [] });
        index.get(t.id).leagues.push(g.league);
      }
    }
    state.catalog = [...index.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
    state.leagueGroups = cfg.groups || [];
    state.allLeagues = state.leagueGroups.flatMap((g) => g.leagues);
    return true;
  } catch {
    return false;
  }
}

// Favorites live on the server so they apply in every browser.
// The local copy is kept as a fallback.
async function persistFavorites(list) {
  state.favorites = list;
  savePref('favorites', list);
  try {
    await fetch('/api/favorites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favorites: list }),
    });
  } catch {
    /* the local copy takes over on the next start */
  }
}

async function loadFavorites() {
  const local = loadPref('favorites', []);
  const migrated = loadPref('favoritesMigrated', [])[0] === true;
  try {
    const data = await (await fetch('/api/favorites')).json();
    let fromServer = Array.isArray(data.favorites) ? data.favorites : [];
    // One-off: lift favorites already kept in the browser up to the server
    if (!migrated && !fromServer.length && local.length) {
      await persistFavorites(local);
      fromServer = local;
    }
    savePref('favoritesMigrated', [true]);
    state.favorites = fromServer;
    savePref('favorites', fromServer);
  } catch {
    state.favorites = local;
  }
}

function toggleFavorite(team) {
  const has = state.favorites.some((f) => f.id === team.id);
  const next = has
    ? state.favorites.filter((f) => f.id !== team.id)
    : [...state.favorites, { id: team.id, name: team.name }];
  persistFavorites(next);
  renderFavBox();
  renderTeamResults(document.getElementById('teamSearch').value);
  // Reload: the server has to fetch the favorite’s matches first
  loadWeek();
}

function renderFavBox() {
  const box = document.getElementById('favBox');
  box.innerHTML = '';
  if (!state.favorites.length) {
    box.innerHTML = '<div class="muted-note">No favorites yet – search below and click to add.</div>';
    return;
  }
  const sorted = [...state.favorites].sort((a, b) => a.name.localeCompare(b.name, 'de'));
  for (const fav of sorted) {
    const chip = document.createElement('button');
    chip.className = 'fav-chip';
    chip.innerHTML = `<span class="icon">★</span> ${fav.name} <span class="rm">✕</span>`;
    chip.title = 'Remove favorite';
    chip.onclick = () => toggleFavorite(fav);
    box.appendChild(chip);
  }
}

function renderTeamResults(query) {
  const box = document.getElementById('teamResults');
  box.innerHTML = '';
  if (!state.catalog) {
    box.innerHTML = '<div class="muted-note">Clubs could not be loaded.</div>';
    return;
  }
  const q = (query || '').trim().toLowerCase();
  if (q.length < 2) {
    box.innerHTML = `<div class="muted-note">${state.catalog.length} clubs available – type at least 2 characters.</div>`;
    return;
  }
  const favs = favIds();
  const hits = state.catalog.filter((t) => t.name.toLowerCase().includes(q)).slice(0, 60);
  if (!hits.length) {
    box.innerHTML = '<div class="muted-note">No club found.</div>';
    return;
  }
  for (const t of hits) {
    const row = document.createElement('button');
    row.className = 'team-row' + (favs.has(t.id) ? ' is-fav' : '');
    const star = document.createElement('span');
    star.className = 'icon star';
    star.textContent = favs.has(t.id) ? '★' : '☆';
    row.appendChild(star);
    row.appendChild(crestEl(t.logo, t.name, 'team-crest'));
    const name = document.createElement('span');
    name.className = 'team-name';
    name.textContent = t.name;
    row.appendChild(name);
    const leagueNames = document.createElement('span');
    leagueNames.className = 'team-leagues';
    leagueNames.textContent = [...new Set(t.leagues)].join(' · ');
    row.appendChild(leagueNames);
    row.onclick = () => toggleFavorite(t);
    box.appendChild(row);
  }
}

// ---------------------------------------------------------------------------
// Channels: country and own subscriptions
// ---------------------------------------------------------------------------

// Lives on the server because the calendar note is built there – a setting kept
// in the browser would never reach the feed.
async function loadTvSettings() {
  try {
    state.tv = await (await fetch('/api/tv')).json();
  } catch {
    state.tv = null;
  }
}

async function saveTvSettings(change) {
  const previous = state.tv;
  state.tv = { ...state.tv, ...change };
  renderTvPanel();
  try {
    const res = await fetch('/api/tv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
    });
    if (!res.ok) throw new Error('Serverfehler');
    // The channel list depends on the country – the server returns the right one
    state.tv = { ...state.tv, ...(await res.json()) };
  } catch {
    state.tv = previous;
  }
  renderTvPanel();
  loadWeek(); // the broadcast info is carried on the events
}

function renderTvPanel() {
  const box = document.getElementById('tvChannels');
  if (!box) return;
  const tv = state.tv;
  if (!tv) {
    box.innerHTML = '<div class="muted-note">Channels could not be loaded.</div>';
    return;
  }

  document.getElementById('tvCountry').value = tv.country;
  const asOfEl = document.getElementById('tvAsOf');
  asOfEl.textContent = tv.asOf ? `Data as of: ${tv.asOf}` : '';

  box.innerHTML = '';
  const available = tv.available || [];
  if (!available.length) {
    box.innerHTML =
      '<div class="muted-note">No channels on file for this country yet – ' +
      'add them in <code>tv-rights.json</code>.</div>';
    return;
  }

  const heading = document.createElement('div');
  heading.className = 'tv-actions';
  const allOn = tv.channels.length === 0;
  heading.innerHTML = `<span class="muted-note">${
    allOn
      ? 'No selection – all channels are listed.'
      : `${tv.channels.length} of ${available.length} selected`
  }</span>`;
  if (!allOn) {
    const resetBtn = document.createElement('button');
    resetBtn.className = 'mini-btn';
    resetBtn.textContent = 'Clear selection';
    resetBtn.onclick = () => saveTvSettings({ channels: [] });
    heading.appendChild(resetBtn);
  }
  box.appendChild(heading);

  for (const name of available) {
    const row = document.createElement('label');
    row.className = 'league-row tv-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = tv.channels.includes(name);
    cb.onchange = () =>
      saveTvSettings({
        channels: cb.checked ? [...tv.channels, name] : tv.channels.filter((s) => s !== name),
      });
    row.appendChild(cb);
    const label = document.createElement('span');
    label.className = 'lg-name';
    label.textContent = name;
    row.appendChild(label);
    box.appendChild(row);
  }
}

// Logo or placeholder – custom files belong in public/logos/
function leagueLogoEl(lg) {
  if (lg.logo) {
    const img = document.createElement('img');
    img.className = 'lg-logo';
    img.src = lg.logo;
    img.alt = '';
    img.loading = 'lazy';
    // If the logo fails, the placeholder steps in
    img.onerror = () => img.replaceWith(placeholderLogo(lg.name));
    return img;
  }
  return placeholderLogo(lg.name);
}

function placeholderLogo(name) {
  const ph = document.createElement('span');
  ph.className = 'lg-logo placeholder';
  ph.textContent = (name.match(/[A-Za-zÄÖÜ0-9]/g) || ['?'])[0].toUpperCase();
  ph.title = 'No logo on file – drop one into public/logos/';
  return ph;
}

// Switch all leagues of a group (country or sport) on or off at once
// A switch instead of a checkbox: same behaviour, clearer at a glance.
// Built as a button so it can sit inside a <summary> without toggling it.
function switchEl(on, title, onToggle) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'switch' + (on ? ' on' : '');
  el.setAttribute('role', 'switch');
  el.setAttribute('aria-checked', String(on));
  el.title = title;
  el.innerHTML = '<span class="knob"></span>';
  el.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    onToggle();
  };
  return el;
}

function setGroup(g, an) {
  const names = g.leagues.map((l) => l.name);
  if (an) {
    state.hiddenLeagues = state.hiddenLeagues.filter((n) => !names.includes(n));
    // As with a single league: clear an old view filter too, otherwise the
    // league just enabled would stay hidden
    if (names.some((n) => state.viewHidden.includes(n))) {
      state.viewHidden = state.viewHidden.filter((n) => !names.includes(n));
      savePref('viewHidden', state.viewHidden);
    }
  } else {
    state.hiddenLeagues = [...new Set([...state.hiddenLeagues, ...names])];
  }
  savePref('hiddenLeagues', state.hiddenLeagues);
  renderLeagueList();
  render();
}

function renderLeagueList() {
  const box = document.getElementById('leagueList');
  box.innerHTML = '';
  const groups = state.leagueGroups || [];
  if (!groups.length) {
    box.innerHTML = '<div class="muted-note">Leagues could not be loaded.</div>';
    return;
  }

  let lastSection = null;
  for (const g of groups) {
    // Country groups belong to football – make that visible via sections
    const section = g.sport === 'football' ? 'football' : 'weitere';
    if (section !== lastSection) {
      const heading = document.createElement('div');
      heading.className = 'league-section';
      heading.textContent = section === 'football' ? '⚽ Football' : 'More sports';
      box.appendChild(heading);
      lastSection = section;
    }

    const acc = document.createElement('details');
    acc.className = 'acc';
    acc.open = state.openGroups.has(g.key);
    acc.ontoggle = () => {
      if (acc.open) state.openGroups.add(g.key);
      else state.openGroups.delete(g.key);
    };

    const active = g.leagues.filter((l) => !state.hiddenLeagues.includes(l.name)).length;
    const allOn = active === g.leagues.length;
    const summary = document.createElement('summary');
    summary.innerHTML =
      `<span class="flag">${g.flag}</span>` +
      `<span class="acc-title">${g.label}</span>` +
      `<span class="acc-count${active ? '' : ' off'}">${active}/${g.leagues.length}</span>` +
      `<span class="acc-arrow">›</span>`;
    // Group switch: turns everything below on or off at once. It sits in the
    // header, so it must not expand or collapse the group.
    const groupSwitch = switchEl(
      allOn,
      allOn ? `Turn off all leagues under ${g.label}` : `Turn on all leagues under ${g.label}`,
      () => setGroup(g, !allOn)
    );
    groupSwitch.classList.add('group-switch');
    // Partially on: show the switch as mixed rather than plain off
    if (active > 0 && !allOn) groupSwitch.classList.add('partial');
    summary.insertBefore(groupSwitch, summary.querySelector('.acc-count'));
    acc.appendChild(summary);

    let lastCategory = null;
    for (const lg of g.leagues) {
    // Tournaments are grouped by category within the group
      if (lg.section && lg.section !== lastCategory) {
        const heading = document.createElement('div');
        heading.className = 'league-subsection';
        heading.textContent = lg.section;
        acc.appendChild(heading);
        lastCategory = lg.section;
      }

      const row = document.createElement('label');
      row.className = 'league-row';

      row.appendChild(leagueLogoEl(lg));

      const name = document.createElement('span');
      name.className = 'lg-name';
      name.textContent = lg.display || lg.name;
      row.appendChild(name);

      // The switch sits on the right; the name column pushes it there
      const on = !state.hiddenLeagues.includes(lg.name);
      row.appendChild(
        switchEl(on, `${on ? 'Turn off' : 'Turn on'} ${lg.display || lg.name}`, () => {
          state.hiddenLeagues = on
            ? [...state.hiddenLeagues, lg.name]
            : state.hiddenLeagues.filter((l) => l !== lg.name);
          savePref('hiddenLeagues', state.hiddenLeagues);
          // Reset the chip view filter so a league re-enabled here is not hidden
          // by a stale filter
          if (state.viewHidden.includes(lg.name)) {
            state.viewHidden = state.viewHidden.filter((l) => l !== lg.name);
            savePref('viewHidden', state.viewHidden);
          }
          renderLeagueList(); // refresh the counter in the header
          render();
        })
      );

      acc.appendChild(row);
    }
    box.appendChild(acc);
  }
}

async function openSettings() {
  document.getElementById('settingsOverlay').classList.remove('hidden');
  document.getElementById('teamResults').innerHTML =
    '<div class="muted-note">Loading clubs …</div>';
  renderFavBox();
  await ensureCatalog();
  renderTeamResults(document.getElementById('teamSearch').value);
  renderLeagueList();
}

function closeSettings() {
  document.getElementById('settingsOverlay').classList.add('hidden');
}

// ---------------------------------------------------------------------------
// Wiring up events & start
// ---------------------------------------------------------------------------

document.getElementById('prevWeek').onclick = () => { state.weekOffset--; loadWeek(); };
document.getElementById('nextWeek').onclick = () => { state.weekOffset++; loadWeek(); };
document.getElementById('todayBtn').onclick = () => { state.weekOffset = 0; loadWeek(); };

// --- Subscription instructions ---
// What matters is *where* the feed is fetched from:
//   – Apple Calendar "On My Mac" and Thunderbird run on the machine itself and
//     reach localhost without any sharing.
//   – iCloud, Google and Outlook fetch it from their own servers instead.
//     Those strictly need a public address (bin/sportsync-share).
const FEED_APPS = [
  { key: 'apple', label: 'Apple Calendar', worksLocally: true },
  { key: 'google', label: 'Google Calendar', worksLocally: false },
  { key: 'other', label: 'Outlook & others', worksLocally: true },
];

let feedApp = 'apple';

// Opens Google Calendar straight on its "add by URL" dialog
function googleAddUrl() {
  return 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(feedUrl());
}

// For services that fetch the feed themselves: nothing works without a public address
function needsPublicNotice(service) {
  return `
    <div class="warn-box">
      <strong>This needs a public address first.</strong>
      ${service} fetches the feed from its own servers and cannot reach
      <code>localhost</code>. Run <code>bin/sportsync-share</code> once in the
      terminal – after that a public address appears above that ${service}
      can subscribe to.
    </div>`;
}

function feedStepsApple(isPublic) {
  return `
    <ol class="steps">
      <li>Open Calendar → menu <strong>File › New Calendar Subscription</strong></li>
      <li>Paste the address above and click <strong>Subscribe</strong></li>
      <li>For <strong>Location</strong> choose ${
        isPublic
          ? '<strong>iCloud</strong> – only then does the subscription reach your iPhone'
          : '<strong>“On My Mac”</strong> – not iCloud'
      }</li>
      <li>Set <strong>Auto-refresh</strong> to “Every 15 minutes” or “Every hour”</li>
      <li>Untick <strong>Remove alerts</strong>, otherwise the 15-minute reminder
        is dropped</li>
    </ol>
    ${
      isPublic
        ? `<div class="warn-box">
             <strong>Worth knowing:</strong> the address is publicly reachable via
             Tailscale and protected only by the secret part of the link – do not
             share it. iCloud picks up new events and postponements only while your
             Mac is running and <code>bin/sportsync-share</code> is active. Events
             already transferred stay visible on the iPhone even when the Mac is off.
           </div>`
        : `<div class="warn-box">
             <strong>This Mac only:</strong> the feed runs on <code>localhost</code>.
             iCloud would fetch it from Apple's servers and come up empty – hence
             “On My Mac”, and hence it does not appear on your iPhone.<br><br>
             For the iPhone, run <code>bin/sportsync-share</code> once in the terminal.
           </div>`
    }`;
}

function feedStepsGoogle(isPublic) {
  if (!isPublic) return needsPublicNotice('Google');
  return `
    <ol class="steps">
      <li>Open <strong>calendar.google.com</strong> in your browser</li>
      <li>In the sidebar, click the <strong>+</strong> next to
        <strong>Other calendars</strong> → <strong>From URL</strong></li>
      <li>Paste the address above → <strong>Add calendar</strong></li>
    </ol>
    <a class="mini-btn feed-open" href="${googleAddUrl()}" target="_blank" rel="noopener">
      Open directly in Google Calendar
    </a>
    <div class="warn-box">
      <strong>Two quirks of Google:</strong>
      it refreshes subscribed calendars only every <strong>8 to 24 hours</strong>, and
      that cannot be configured – so postponements arrive noticeably late. If that
      matters to you, Apple Calendar (every 15 minutes) serves you better.<br><br>
      Google also ignores the 15-minute reminder from the feed. Set notifications
      once in the settings of the subscribed calendar instead.<br><br>
      The calendar automatically shows up in the Google Calendar app on your phone.
    </div>`;
}

function feedStepsOther(isPublic) {
  return `
    <h4 class="step-sub">Thunderbird</h4>
    <ol class="steps">
      <li><strong>New Calendar › On the Network</strong>, format <strong>iCalendar (ICS)</strong></li>
      <li>Paste the address above, set refresh to 15–60 minutes</li>
    </ol>
    <p class="hint">Thunderbird runs on your own machine and reaches the feed
      without any sharing.</p>

    <h4 class="step-sub">Outlook (web / Microsoft 365)</h4>
    ${
      isPublic
        ? `<ol class="steps">
             <li>In Outlook choose <strong>Add calendar</strong> →
               <strong>Subscribe from web</strong></li>
             <li>Paste the address above and give it a name</li>
           </ol>
           <p class="hint">Outlook refreshes subscribed calendars about as slowly
             as Google – usually once a day.</p>`
        : needsPublicNotice('Outlook')
    }

    <h4 class="step-sub">Android</h4>
    <p class="hint">Android has no subscription feature of its own – the route is
      Google Calendar in the browser (see the <strong>Google Calendar</strong> tab).
      The calendar then appears on the phone automatically.</p>`;
}

const FEED_STEPS = {
  apple: feedStepsApple,
  google: feedStepsGoogle,
  other: feedStepsOther,
};

function renderFeedSteps() {
  const isPublic = !!state.feed?.publicUrl;

  const reiter = document.getElementById('feedApps');
  reiter.innerHTML = '';
  for (const app of FEED_APPS) {
    const btn = document.createElement('button');
    btn.className = 'feed-app' + (feedApp === app.key ? ' active' : '');
    btn.textContent = app.label;
    // Services that fetch the feed themselves are unusable without sharing –
    // the tab shows that up front instead of revealing it only in the text
    if (!isPublic && !app.worksLocally) {
      btn.classList.add('needs-share');
      btn.title = 'Needs a public address (bin/sportsync-share)';
    }
    btn.onclick = () => {
      feedApp = app.key;
      renderFeedSteps();
    };
    reiter.appendChild(btn);
  }

  document.getElementById('feedSteps').innerHTML = FEED_STEPS[feedApp](isPublic);
}

document.getElementById('showFeedHelp').onclick = async () => {
  await loadFeedInfo();
  document.getElementById('feedUrlText').textContent = feedUrl();
  renderFeedSteps();
  document.getElementById('feedOverlay').classList.remove('hidden');
};
document.getElementById('feedCopy').onclick = async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(feedUrl());
    btn.textContent = 'Copied ✓';
  } catch {
    // Without clipboard permission, selecting by hand remains
    getSelection().selectAllChildren(document.getElementById('feedUrlText'));
    btn.textContent = 'Selected';
  }
  setTimeout(() => (btn.textContent = 'Copy'), 1600);
};

document.getElementById('feedClose').onclick = () =>
  document.getElementById('feedOverlay').classList.add('hidden');
document.getElementById('feedOverlay').onclick = (e) => {
  if (e.target.id === 'feedOverlay') e.target.classList.add('hidden');
};

// --- Settings ---
document.getElementById('settingsBtn').onclick = openSettings;
document.getElementById('settingsClose').onclick = closeSettings;
document.getElementById('settingsOverlay').onclick = (e) => {
  if (e.target.id === 'settingsOverlay') closeSettings();
};
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // If the subscription help sits above Settings, Escape closes that one first
  const feed = document.getElementById('feedOverlay');
  if (!feed.classList.contains('hidden')) return feed.classList.add('hidden');
  closeSettings();
});

document.getElementById('teamSearch').oninput = (e) => renderTeamResults(e.target.value);

document.querySelectorAll('.modal-tabs .tab').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('.modal-tabs .tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    const wanted = tab.dataset.tab;
    document.getElementById('tabTeams').classList.toggle('hidden', wanted !== 'teams');
    document.getElementById('tabLeagues').classList.toggle('hidden', wanted !== 'leagues');
    document.getElementById('tabTv').classList.toggle('hidden', wanted !== 'tv');
    document.getElementById('tabCalendar').classList.toggle('hidden', wanted !== 'calendar');
    if (wanted === 'calendar') renderSelectionBar();
    if (wanted === 'tv') renderTvPanel();
  };
});

document.getElementById('tvCountry').onchange = (e) => saveTvSettings({ country: e.target.value });

document.getElementById('leaguesAllOn').onclick = () => {
  state.hiddenLeagues = [];
  savePref('hiddenLeagues', state.hiddenLeagues);
  renderLeagueList();
  render();
};
document.getElementById('leaguesAllOff').onclick = () => {
  state.hiddenLeagues = [...new Set((state.allLeagues || []).map((l) => l.name))];
  savePref('hiddenLeagues', state.hiddenLeagues);
  renderLeagueList();
  render();
};

// Fetch subscriptions, favorites, feed address, league crests and channels,
Promise.all([
  loadSubscriptions(),
  loadFavorites(),
  loadFeedInfo(),
  loadLeagueLogos(),
  loadTvSettings(),
]).then(loadWeek);
