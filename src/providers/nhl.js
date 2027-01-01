import {
  normalizeName,
  shortNameKey,
  normalizeTeamAbbrev,
  parseToiToSeconds,
  getHockeyDayET,
} from '../engine/normalize.js';

const NHL_WEB_BASE = 'https://api-web.nhle.com/v1';
const REQUEST_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'PuckPulse/1.0 (+https://getpuckpulse.pages.dev)',
};

async function fetchJson(url, fetcher = fetch, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(url, {
      headers: REQUEST_HEADERS,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function shiftDateStr(dateStr, deltaDays) {
  const ts = Date.parse(`${dateStr}T12:00:00Z`);
  if (!Number.isFinite(ts)) return null;
  return new Date(ts + deltaDays * 86400000).toISOString().slice(0, 10);
}

/**
 * Fetch today's NHL games (plus yesterday's games in the same single gameWeek call)
 * to build a team -> matchup lookup map including opponent back-to-back fatigue.
 */
export async function fetchNhlSchedule(dateStr = getHockeyDayET(), fetcher = fetch) {
  const yesterdayStr = shiftDateStr(dateStr, -1);
  // Requesting /schedule/{yesterday} returns yesterday + today + next 5 days in ONE subrequest.
  const requestDate = yesterdayStr || dateStr;
  const data = await fetchJson(`${NHL_WEB_BASE}/schedule/${requestDate}`, fetcher);
  const gameWeek = Array.isArray(data?.gameWeek) ? data.gameWeek : [];
  const todayBlock = gameWeek.find((d) => d?.date === dateStr) || gameWeek[0] || null;
  const yesterdayBlock = yesterdayStr
    ? gameWeek.find((d) => d?.date === yesterdayStr) || null
    : null;
  const rawGames = Array.isArray(todayBlock?.games) ? todayBlock.games : [];

  const teamsPlayedYesterday = new Set();
  for (const g of Array.isArray(yesterdayBlock?.games) ? yesterdayBlock.games : []) {
    const h = normalizeTeamAbbrev(g?.homeTeam?.abbrev || '');
    const a = normalizeTeamAbbrev(g?.awayTeam?.abbrev || '');
    if (h) teamsPlayedYesterday.add(h);
    if (a) teamsPlayedYesterday.add(a);
  }

  const games = [];
  const teamMatchups = new Map();

  for (const g of rawGames) {
    const home = normalizeTeamAbbrev(g?.homeTeam?.abbrev || '');
    const away = normalizeTeamAbbrev(g?.awayTeam?.abbrev || '');
    if (!home || !away) continue;

    const gameSummary = {
      gameId: g.id,
      date: todayBlock?.date || dateStr,
      startTimeUTC: g.startTimeUTC || null,
      gameState: g.gameState || 'FUT',
      homeTeam: home,
      awayTeam: away,
      homeScore: typeof g?.homeTeam?.score === 'number' ? g.homeTeam.score : null,
      awayScore: typeof g?.awayTeam?.score === 'number' ? g.awayTeam.score : null,
    };
    games.push(gameSummary);

    teamMatchups.set(home, {
      gameId: g.id,
      gameDate: gameSummary.date,
      opponent: away,
      homeAway: 'HOME',
      startTimeUTC: gameSummary.startTimeUTC,
      gameState: gameSummary.gameState,
      teamBackToBack: teamsPlayedYesterday.has(home),
      opponentBackToBack: teamsPlayedYesterday.has(away),
    });

    teamMatchups.set(away, {
      gameId: g.id,
      gameDate: gameSummary.date,
      opponent: home,
      homeAway: 'AWAY',
      startTimeUTC: gameSummary.startTimeUTC,
      gameState: gameSummary.gameState,
      teamBackToBack: teamsPlayedYesterday.has(away),
      opponentBackToBack: teamsPlayedYesterday.has(home),
    });
  }

  let nextGameDate = null;
  if (games.length === 0) {
    const upcoming = gameWeek.find(
      (d) => d?.date > dateStr && Array.isArray(d.games) && d.games.length > 0
    );
    nextGameDate = upcoming?.date || data?.nextStartDate || null;
  }

  return {
    date: todayBlock?.date || dateStr,
    games,
    teamMatchups,
    nextGameDate,
  };
}

/**
 * Fetch NHL standings and calculate overall + home/road GAA and Goals For per Game.
 */
export async function fetchTeamGaaMap(fetcher = fetch) {
  const data = await fetchJson(`${NHL_WEB_BASE}/standings/now`, fetcher);
  const standings = Array.isArray(data?.standings) ? data.standings : [];

  const teamGaa = new Map();
  let totalGa = 0;
  let totalGf = 0;
  let totalGp = 0;

  for (const row of standings) {
    const abbrev = normalizeTeamAbbrev(
      row?.teamAbbrev?.default || row?.teamAbbrev || ''
    );
    const gp = Number(row?.gamesPlayed) || 0;
    const ga = Number(row?.goalAgainst) || 0;
    const gf = Number(row?.goalFor) || 0;
    if (!abbrev || gp <= 0) continue;

    const gaa = ga / gp;
    const gfPerGame = gf / gp;
    const hGp = Number(row?.homeGamesPlayed) || 0;
    const rGp = Number(row?.roadGamesPlayed) || 0;
    const hGa = Number(row?.homeGoalsAgainst) || 0;
    const rGa = Number(row?.roadGoalsAgainst) || 0;

    // Empirical-Bayes shrink home/road GAA toward overall team GAA for small-sample stability
    const homeGaa = hGp > 0 ? (hGa + 12 * gaa) / (hGp + 12) : gaa;
    const roadGaa = rGp > 0 ? (rGa + 12 * gaa) / (rGp + 12) : gaa;

    teamGaa.set(abbrev, {
      abbrev,
      gamesPlayed: gp,
      goalsAgainst: ga,
      gaa: Number(gaa.toFixed(2)),
      homeGaa: Number(homeGaa.toFixed(2)),
      roadGaa: Number(roadGaa.toFixed(2)),
      goalsForPerGame: Number(gfPerGame.toFixed(2)),
    });
    totalGa += ga;
    totalGf += gf;
    totalGp += gp;
  }

  const leagueAvgGaa = totalGp > 0 ? Number((totalGa / totalGp).toFixed(2)) : 3.05;
  const leagueAvgGf = totalGp > 0 ? Number((totalGf / totalGp).toFixed(2)) : 3.05;

  return { teamGaa, leagueAvgGaa, leagueAvgGf };
}

/**
 * Normalize a raw NHL gameLog entry into our engine's standard shape.
 */
export function normalizeGameLogEntry(raw, fallbackSeason = null) {
  const goals = Number(raw?.goals) || 0;
  const assists = Number(raw?.assists) || 0;
  const shots = Number(raw?.shots) || 0;
  const toiSeconds = parseToiToSeconds(raw?.toi);
  const homeRoadFlag = String(raw?.homeRoadFlag || '').toUpperCase();
  const homeAway = homeRoadFlag === 'H' ? 'HOME' : homeRoadFlag === 'R' ? 'AWAY' : null;

  return {
    gameId: raw?.gameId ?? null,
    gameDate: String(raw?.gameDate || '').slice(0, 10),
    season: raw?.seasonId ?? fallbackSeason,
    opponent: normalizeTeamAbbrev(raw?.opponentAbbrev || ''),
    homeAway,
    goals,
    assists,
    points: Number(raw?.points) || goals + assists,
    shots,
    toiSeconds,
    ppGoals: Number(raw?.powerPlayGoals) || 0,
    ppPoints: Number(raw?.powerPlayPoints) || 0,
    shifts: Number(raw?.shifts) || 0,
  };
}

/**
 * Derive NHL 8-digit regular-season ID (e.g. "20262027") from a YYYY-MM-DD date
 * so game-log requests hit /game-log/{season}/2 directly with ZERO 307 redirects.
 */
export function getNhlSeasonIdForDate(dateStr = getHockeyDayET()) {
  const [yStr, mStr] = String(dateStr).split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return null;
  // NHL seasons start in September/October (month >= 9) and end by June
  const startYear = month >= 9 ? year : year - 1;
  return `${startYear}${startYear + 1}`;
}

/**
 * Fetch a player's current-season game log sorted chronologically (oldest -> newest).
 * Uses direct /game-log/{seasonId}/2 URL when seasonId is provided to avoid NHL 307 redirects
 * (which count as extra subrequests in Cloudflare Workers).
 */
export async function fetchPlayerGameLog(
  playerId,
  fetcher = fetch,
  { seasonId = null, includePriorSeason = true } = {}
) {
  if (!playerId) return { gameLog: [], seasonId: null };

  const directUrl = seasonId
    ? `${NHL_WEB_BASE}/player/${playerId}/game-log/${seasonId}/2`
    : `${NHL_WEB_BASE}/player/${playerId}/game-log/now`;

  const current = await fetchJson(directUrl, fetcher);
  const resolvedSeasonId = current?.seasonId || seasonId || null;
  const rawCurrent = Array.isArray(current?.gameLog) ? current.gameLog : [];

  let combined = rawCurrent.map((g) => ({
    ...normalizeGameLogEntry(g, resolvedSeasonId),
    isPriorSeason: false,
  }));

  // Early-season stability: blend prior regular season only when allowed and < 8 games played
  if (
    includePriorSeason &&
    combined.length < 8 &&
    resolvedSeasonId &&
    String(resolvedSeasonId).length === 8
  ) {
    const startYr = Number.parseInt(String(resolvedSeasonId).slice(0, 4), 10);
    if (Number.isFinite(startYr) && startYr > 2015) {
      const prevSeason = `${startYr - 1}${startYr}`;
      try {
        const prev = await fetchJson(
          `${NHL_WEB_BASE}/player/${playerId}/game-log/${prevSeason}/2`,
          fetcher,
          5000
        );
        const rawPrev = Array.isArray(prev?.gameLog) ? prev.gameLog : [];
        const prevNormalized = rawPrev.map((g) => ({
          ...normalizeGameLogEntry(g, prevSeason),
          isPriorSeason: true,
        }));
        combined = [...combined, ...prevNormalized];
      } catch {
        // Prior season unavailable (rookie or API miss) — proceed with current season only
      }
    }
  }

  // Sort chronologically oldest -> newest for causal pattern transitions
  combined.sort((a, b) => a.gameDate.localeCompare(b.gameDate));

  return {
    seasonId: resolvedSeasonId,
    gameLog: combined,
    currentSeasonGames: rawCurrent.length,
  };
}

/**
 * Fetch current active skaters (forwards + defensemen) for a team.
 */
export async function fetchTeamRoster(teamAbbrev, fetcher = fetch) {
  const abbrev = normalizeTeamAbbrev(teamAbbrev);
  if (!abbrev) return [];
  const data = await fetchJson(`${NHL_WEB_BASE}/roster/${abbrev}/current`, fetcher);

  const skaters = [];
  const groups = [
    ...(Array.isArray(data?.forwards) ? data.forwards : []),
    ...(Array.isArray(data?.defensemen) ? data.defensemen : []),
  ];

  for (const p of groups) {
    const first = p?.firstName?.default || p?.firstName || '';
    const last = p?.lastName?.default || p?.lastName || '';
    const fullName = `${first} ${last}`.trim();
    if (!p?.id || !fullName) continue;

    const posCode = String(p?.positionCode || '').toUpperCase();
    skaters.push({
      playerId: Number(p.id),
      name: fullName,
      team: abbrev,
      position: posCode === 'D' ? 'D' : 'F',
      positionCode: posCode || 'F',
      sweaterNumber: p?.sweaterNumber ?? null,
      headshot: p?.headshot || null,
    });
  }
  return skaters;
}

/**
 * Fetch current-season skater stats for a team so fallback slates rank real NHL
 * scorers into realistic Tim Hortons tiers (instead of alphabetical roster order).
 */
export async function fetchTeamClubStats(teamAbbrev, fetcher = fetch) {
  const abbrev = normalizeTeamAbbrev(teamAbbrev);
  if (!abbrev) return [];
  const data = await fetchJson(`${NHL_WEB_BASE}/club-stats/${abbrev}/now`, fetcher);
  const rawSkaters = Array.isArray(data?.skaters) ? data.skaters : [];
  const skaters = [];

  for (const p of rawSkaters) {
    const first = p?.firstName?.default || p?.firstName || '';
    const last = p?.lastName?.default || p?.lastName || '';
    const fullName = `${first} ${last}`.trim();
    const gp = Number(p?.gamesPlayed) || 0;
    const goals = Number(p?.goals) || 0;
    if (!p?.playerId || !fullName || gp < 5) continue;

    const posCode = String(p?.positionCode || '').toUpperCase();
    skaters.push({
      playerId: Number(p.playerId),
      name: fullName,
      team: abbrev,
      position: posCode === 'D' ? 'D' : 'F',
      positionCode: posCode || 'F',
      headshot: p?.headshot || null,
      seasonGp: gp,
      seasonGoals: goals,
      seasonGpg: goals / gp,
      seasonShots: Number(p?.shots) || 0,
    });
  }
  return skaters;
}

/**
 * Fetch today's live NHL scoreboard and extract every player who has scored 1+ goal
 * (excluding shootout goals, which do not count as NHL goals or Tims Challenge wins).
 */
export async function fetchLiveGoalScorers(dateStr = getHockeyDayET(), fetcher = fetch) {
  const data = await fetchJson(`${NHL_WEB_BASE}/score/${dateStr}`, fetcher);
  const rawGames = Array.isArray(data?.games) ? data.games : [];

  const scorersById = {};
  const scorersByName = {};
  const bareNameTeams = new Map();
  const bareNameCounts = {};
  let liveGames = 0;
  let finalGames = 0;
  let upcomingGames = 0;

  for (const g of rawGames) {
    const state = String(g?.gameState || 'FUT').toUpperCase();
    if (state === 'LIVE' || state === 'CRIT') liveGames++;
    else if (state === 'FINAL' || state === 'OFF') finalGames++;
    else upcomingGames++;

    const goals = Array.isArray(g?.goals) ? g.goals : [];
    for (const goal of goals) {
      // Shootout goals do not count as official NHL goals or Tims Hockey Challenge wins
      const periodType = String(goal?.periodDescriptor?.periodType || '').toUpperCase();
      if (periodType === 'SO') continue;

      const pid = Number(goal?.playerId);
      if (Number.isFinite(pid) && pid > 0) {
        const key = String(pid);
        scorersById[key] = (scorersById[key] || 0) + 1;
      }

      const first = goal?.firstName?.default || goal?.firstName || '';
      const last = goal?.lastName?.default || goal?.lastName || '';
      const fullName = `${first} ${last}`.trim() || goal?.name?.default || '';
      const team = normalizeTeamAbbrev(goal?.teamAbbrev?.default || goal?.teamAbbrev || '');
      const norm = normalizeName(fullName);
      const shortKey = shortNameKey(fullName);

      if (norm) {
        if (team) {
          const teamNorm = `${team}:${norm}`;
          scorersByName[teamNorm] = (scorersByName[teamNorm] || 0) + 1;
          const teams = bareNameTeams.get(norm) || new Set();
          teams.add(team);
          bareNameTeams.set(norm, teams);
        }
        bareNameCounts[norm] = (bareNameCounts[norm] || 0) + 1;
      }
      if (team && shortKey) {
        const teamShort = `${team}:${shortKey}`;
        scorersByName[teamShort] = (scorersByName[teamShort] || 0) + 1;
      }
    }
  }

  // Only expose bare full-name key when unambiguous (never collides across two different teams)
  for (const [norm, count] of Object.entries(bareNameCounts)) {
    const teams = bareNameTeams.get(norm);
    if (!teams || teams.size <= 1) {
      scorersByName[norm] = count;
    }
  }

  const totalGames = rawGames.length;
  return {
    date: data?.currentDate || dateStr,
    checkedAt: new Date().toISOString(),
    totalGames,
    liveGames,
    finalGames,
    upcomingGames,
    allFinal: totalGames > 0 && finalGames === totalGames,
    scorersById,
    scorersByName,
  };
}

/**
 * Run async tasks with a concurrency cap to stay polite to upstream APIs
 * and within Cloudflare Worker subrequest limits.
 */
export async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}
