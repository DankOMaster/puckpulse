import {
  normalizeTeamAbbrev,
  parseToiToSeconds,
  getHockeyDayET,
} from '../engine/normalize.js';

const NHL_WEB_BASE = 'https://api-web.nhle.com/v1';
const REQUEST_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'PuckPulse/1.0 (+https://puckpulse.app)',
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

/**
 * Fetch today's NHL games and build a team -> matchup lookup map.
 */
export async function fetchNhlSchedule(dateStr = getHockeyDayET(), fetcher = fetch) {
  const data = await fetchJson(`${NHL_WEB_BASE}/schedule/${dateStr}`, fetcher);
  const gameWeek = Array.isArray(data?.gameWeek) ? data.gameWeek : [];
  const todayBlock = gameWeek.find((d) => d?.date === dateStr) || gameWeek[0] || null;
  const rawGames = Array.isArray(todayBlock?.games) ? todayBlock.games : [];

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
    });

    teamMatchups.set(away, {
      gameId: g.id,
      gameDate: gameSummary.date,
      opponent: home,
      homeAway: 'AWAY',
      startTimeUTC: gameSummary.startTimeUTC,
      gameState: gameSummary.gameState,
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
 * Fetch NHL standings and calculate Goals Against per Game (GAA) per team + league average.
 */
export async function fetchTeamGaaMap(fetcher = fetch) {
  const data = await fetchJson(`${NHL_WEB_BASE}/standings/now`, fetcher);
  const standings = Array.isArray(data?.standings) ? data.standings : [];

  const teamGaa = new Map();
  let totalGa = 0;
  let totalGp = 0;

  for (const row of standings) {
    const abbrev = normalizeTeamAbbrev(
      row?.teamAbbrev?.default || row?.teamAbbrev || ''
    );
    const gp = Number(row?.gamesPlayed) || 0;
    const ga = Number(row?.goalAgainst) || 0;
    if (!abbrev || gp <= 0) continue;

    const gaa = Number((ga / gp).toFixed(2));
    teamGaa.set(abbrev, {
      abbrev,
      gamesPlayed: gp,
      goalsAgainst: ga,
      gaa,
      goalsForPerGame: Number(((Number(row?.goalFor) || 0) / gp).toFixed(2)),
    });
    totalGa += ga;
    totalGp += gp;
  }

  const leagueAvgGaa = totalGp > 0 ? Number((totalGa / totalGp).toFixed(2)) : 3.05;

  return { teamGaa, leagueAvgGaa };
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
    shifts: Number(raw?.shifts) || 0,
  };
}

/**
 * Fetch a player's current-season game log sorted chronologically (oldest -> newest).
 * If current season has fewer than 12 games, optionally appends previous regular season
 * games with `isPriorSeason: true` for empirical pattern stability.
 */
export async function fetchPlayerGameLog(playerId, fetcher = fetch) {
  if (!playerId) return { gameLog: [], seasonId: null };

  const current = await fetchJson(
    `${NHL_WEB_BASE}/player/${playerId}/game-log/now`,
    fetcher
  );
  const seasonId = current?.seasonId || null;
  const rawCurrent = Array.isArray(current?.gameLog) ? current.gameLog : [];

  let combined = rawCurrent.map((g) => ({
    ...normalizeGameLogEntry(g, seasonId),
    isPriorSeason: false,
  }));

  // Early-season stability: blend prior regular season if < 12 current games played
  if (combined.length < 12 && seasonId && String(seasonId).length === 8) {
    const startYr = Number.parseInt(String(seasonId).slice(0, 4), 10);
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
    seasonId,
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
