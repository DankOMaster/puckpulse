import {
  normalizeName,
  shortNameKey,
  lastNameKey,
  normalizeTeamAbbrev,
  daysBetweenDates,
} from '../engine/normalize.js';

const ESPN_INJURIES_URL =
  'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/injuries';

/**
 * Classify a free-text injury status into OUT, DTD, or HEALTHY.
 */
export function classifyInjurySeverity(statusRaw, detailRaw = '') {
  const combined = `${statusRaw || ''} ${detailRaw || ''}`.toLowerCase();
  if (!combined.trim()) return 'HEALTHY';

  if (
    /\b(out|ir|ltir|injured reserve|long[- ]term|suspended|suspension|season[- ]ending|surgery|waivers)\b/.test(
      combined
    )
  ) {
    return 'OUT';
  }

  if (
    /\b(day[- ]to[- ]day|dtd|questionable|doubtful|game[- ]time|gtd|probable|illness|upper[- ]body|lower[- ]body|undisclosed|scratch|concussion)\b/.test(
      combined
    )
  ) {
    return 'DTD';
  }

  return 'DTD';
}

/**
 * Parse ESPN NHL injuries payload into a normalized lookup structure.
 */
export function parseEspnInjuriesPayload(payload) {
  const teams = Array.isArray(payload?.injuries) ? payload.injuries : [];
  const records = [];

  for (const teamBlock of teams) {
    const teamName = teamBlock?.displayName || '';
    const rawItems = Array.isArray(teamBlock?.injuries) ? teamBlock.injuries : [];

    for (const item of rawItems) {
      const athlete = item?.athlete || {};
      const name =
        athlete?.displayName ||
        athlete?.fullName ||
        `${athlete?.firstName || ''} ${athlete?.lastName || ''}`.trim();
      if (!name) continue;

      const teamAbbrev = normalizeTeamAbbrev(
        athlete?.team?.abbreviation ||
          teamBlock?.team?.abbreviation ||
          item?.team?.abbreviation ||
          ''
      );
      const status = item?.status || item?.type?.description || 'Injured';
      const detail =
        item?.shortComment ||
        item?.longComment ||
        item?.details?.detail ||
        item?.details?.type ||
        '';

      const severity = classifyInjurySeverity(status, detail);
      records.push({
        name,
        normalizedName: normalizeName(name),
        shortKey: shortNameKey(name),
        lastKey: lastNameKey(name),
        team: teamAbbrev,
        teamName,
        status,
        severity,
        detail: String(detail || status).trim().slice(0, 140),
        updatedAt: item?.date || null,
        source: 'ESPN',
      });
    }
  }

  return buildInjuryIndex(records);
}

/**
 * Build fast multi-key lookup index for matching injuries against player rosters.
 */
export function buildInjuryIndex(records) {
  const byTeamFull = new Map();
  const byFull = new Map();
  const fullCounts = new Map();
  const byTeamShort = new Map();
  const byShort = new Map();
  const shortCounts = new Map();

  for (const rec of records) {
    if (rec.normalizedName) {
      if (rec.team) byTeamFull.set(`${rec.team}:${rec.normalizedName}`, rec);
      fullCounts.set(rec.normalizedName, (fullCounts.get(rec.normalizedName) || 0) + 1);
      if (!byFull.has(rec.normalizedName)) byFull.set(rec.normalizedName, rec);
    }
    if (rec.shortKey) {
      if (rec.team) byTeamShort.set(`${rec.team}:${rec.shortKey}`, rec);
      shortCounts.set(rec.shortKey, (shortCounts.get(rec.shortKey) || 0) + 1);
      if (!byShort.has(rec.shortKey)) byShort.set(rec.shortKey, rec);
    }
  }

  return {
    records,
    lookup(playerName, teamAbbrev = '') {
      const norm = normalizeName(playerName);
      const short = shortNameKey(playerName);
      const team = normalizeTeamAbbrev(teamAbbrev);

      // 1. Exact team + full name (prevents cross-team collisions like Sebastian Aho CAR vs NYI)
      if (team && norm && byTeamFull.has(`${team}:${norm}`)) {
        return byTeamFull.get(`${team}:${norm}`);
      }
      // 2. Exact team + initial/last name
      if (team && short && byTeamShort.has(`${team}:${short}`)) {
        return byTeamShort.get(`${team}:${short}`);
      }
      // 3. Full name fallback ONLY if unambiguous and team does not conflict
      if (norm && byFull.has(norm) && fullCounts.get(norm) === 1) {
        const hit = byFull.get(norm);
        if (!team || !hit.team || hit.team === team) return hit;
      }
      // 4. Short key fallback ONLY if unambiguous and team does not conflict
      if (short && byShort.has(short) && shortCounts.get(short) === 1) {
        const hit = byShort.get(short);
        if (!team || !hit.team || hit.team === team) return hit;
      }
      return null;
    },
  };
}

/**
 * Fetch live NHL injuries from ESPN's public endpoint.
 * Fails gracefully to an empty index if upstream times out.
 */
export async function fetchNhlInjuries(fetcher = fetch, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(ESPN_INJURIES_URL, {
      headers: {
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ...buildInjuryIndex([]),
        sourceStatus: `degraded-http-${res.status}`,
      };
    }
    const payload = await res.json();
    return {
      ...parseEspnInjuriesPayload(payload),
      sourceStatus: 'live',
    };
  } catch {
    return {
      ...buildInjuryIndex([]),
      sourceStatus: 'unavailable',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Secondary guard: combine explicit injury feeds (ESPN + list note) with
 * game-log recency so a player who hasn't dressed in 10+ days gets flagged.
 */
export function resolvePlayerInjury({
  playerName,
  team,
  injuryIndex,
  feedWarning = null,
  gameLog = [],
  todayDate,
}) {
  const espnHit = injuryIndex?.lookup?.(playerName, team) || null;
  if (espnHit) {
    return {
      severity: espnHit.severity,
      status: espnHit.status,
      detail: espnHit.detail,
      source: espnHit.source,
    };
  }

  if (feedWarning && typeof feedWarning === 'string' && feedWarning.trim()) {
    const severity = classifyInjurySeverity(feedWarning);
    return {
      severity,
      status: severity === 'OUT' ? 'Out' : 'Day-To-Day',
      detail: feedWarning.trim().slice(0, 140),
      source: 'List Feed',
    };
  }

  // Recency check: if player has current-season games, check inactivity gap
  const currentSeasonLogs = gameLog.filter((g) => !g.isPriorSeason);
  if (currentSeasonLogs.length > 0 && todayDate) {
    const lastGame = currentSeasonLogs[currentSeasonLogs.length - 1];
    const daysIdle = daysBetweenDates(lastGame.gameDate, todayDate);
    if (daysIdle !== null && daysIdle >= 18) {
      return {
        severity: 'OUT',
        status: 'Long-Term Inactive',
        detail: `No NHL game appearance in ${daysIdle} days (last played ${lastGame.gameDate})`,
        source: 'Game Log Guard',
      };
    }
    if (daysIdle !== null && daysIdle >= 9) {
      return {
        severity: 'DTD',
        status: 'Inactive',
        detail: `No NHL game appearance in ${daysIdle} days (last played ${lastGame.gameDate})`,
        source: 'Game Log Guard',
      };
    }
  }

  return {
    severity: 'HEALTHY',
    status: 'Active',
    detail: '',
    source: 'Verified',
  };
}
