import {
  normalizeName,
  shortNameKey,
  lastNameKey,
  normalizeTeamAbbrev,
} from '../engine/normalize.js';
import {
  fetchTeamRoster,
  fetchTeamClubStats,
  mapWithConcurrency,
} from './nhl.js';

const COMMUNITY_PICKS_URL = 'https://api.hockeychallengehelper.com/api/picks';
export const ROSTER_CACHE_KEY = 'nhl-rosters:v1';
const ROSTER_SOFT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const ROSTER_KV_TTL_SECONDS = 48 * 60 * 60; // 48 hours hard expiry

export const ALL_NHL_TEAMS = [
  'ANA', 'BOS', 'BUF', 'CGY', 'CAR', 'CHI', 'COL', 'CBJ',
  'DAL', 'DET', 'EDM', 'FLA', 'LAK', 'MIN', 'MTL', 'NSH',
  'NJD', 'NYI', 'NYR', 'OTT', 'PHI', 'PIT', 'SJS', 'SEA',
  'STL', 'TBL', 'TOR', 'UTA', 'VAN', 'VGK', 'WSH', 'WPG',
];

/**
 * Normalize a single player entry from any pick-list feed.
 */
function normalizeListPlayer(raw, listNumber) {
  const playerId = Number(
    raw?.playerId ?? raw?.nhlId ?? raw?.id ?? raw?.player_id ?? 0
  );
  const first = raw?.firstName ?? raw?.first_name ?? '';
  const last = raw?.lastName ?? raw?.last_name ?? '';
  const name = String(
    raw?.name ?? raw?.playerName ?? raw?.fullName ?? `${first} ${last}`.trim()
  ).trim();
  if (!name) return null;

  const team = normalizeTeamAbbrev(
    raw?.teamAbbrev ?? raw?.team ?? raw?.teamCode ?? raw?.team_abbrev ?? ''
  );
  const rawPos = String(raw?.position ?? raw?.pos ?? 'F').toUpperCase();
  const position = rawPos === 'D' ? 'D' : 'F';

  const warningNote =
    raw?.injuryStatus ||
    raw?.injury ||
    raw?.warning ||
    raw?.note ||
    (raw?.injured ? 'Injured' : null);

  return {
    playerId: Number.isFinite(playerId) && playerId > 0 ? playerId : null,
    name,
    team,
    position,
    listNumber,
    evLine: raw?.evLine ?? raw?.evenStrengthLine ?? raw?.line ?? null,
    ppLine: raw?.ppLine ?? raw?.powerPlayLine ?? raw?.ppUnit ?? null,
    feedWarning: typeof warningNote === 'string' ? warningNote : null,
    feedStats: {
      gp: Number(raw?.gp ?? raw?.gamesPlayed) || null,
      goals: Number(raw?.goals ?? raw?.g) || null,
      shotsPerGame: Number(raw?.shotsPerGame ?? raw?.shotsPerGP) || null,
      toi: raw?.toi ?? raw?.toiPerGame ?? null,
      ppToi: raw?.ppToi ?? raw?.ppToiPerGame ?? null,
    },
  };
}

/**
 * Parse community picks JSON across known shapes into { lists: { 1: [], 2: [], 3: [] } }.
 */
export function parseCommunityPicksPayload(payload) {
  const lists = { 1: [], 2: [], 3: [] };
  if (!payload || typeof payload !== 'object') return lists;

  // Shape A: { list1: [...], list2: [...], list3: [...] } or pick1/pick2/pick3 or playerList1
  const namedKeys = [
    [1, ['list1', 'pick1', 'playerList1', '1', 'group1']],
    [2, ['list2', 'pick2', 'playerList2', '2', 'group2']],
    [3, ['list3', 'pick3', 'playerList3', '3', 'group3']],
  ];

  let foundNamed = false;
  for (const [num, keys] of namedKeys) {
    for (const key of keys) {
      if (Array.isArray(payload[key])) {
        lists[num] = payload[key]
          .map((p) => normalizeListPlayer(p, num))
          .filter(Boolean);
        foundNamed = true;
        break;
      }
    }
  }
  if (foundNamed) return lists;

  // Shape B: { lists: [[...], [...], [...]] } or { playerLists: [...] } or top-level array of 3 arrays
  const nested =
    (Array.isArray(payload) && payload) ||
    (Array.isArray(payload.lists) && payload.lists) ||
    (Array.isArray(payload.playerLists) && payload.playerLists) ||
    (Array.isArray(payload.picks) && payload.picks) ||
    (Array.isArray(payload.data) && payload.data) ||
    null;

  if (nested) {
    // Array of 3 sub-arrays or objects with players[]
    if (
      nested.length >= 1 &&
      (Array.isArray(nested[0]) || Array.isArray(nested[0]?.players))
    ) {
      for (let i = 0; i < Math.min(3, nested.length); i++) {
        const arr = Array.isArray(nested[i]) ? nested[i] : nested[i].players;
        lists[i + 1] = arr
          .map((p) => normalizeListPlayer(p, i + 1))
          .filter(Boolean);
      }
      return lists;
    }

    // Flat array of player objects carrying pickList / list / group number
    for (const item of nested) {
      const num = Number(
        item?.listNumber ?? item?.pickNumber ?? item?.list ?? item?.group ?? item?.tier
      );
      if (num === 1 || num === 2 || num === 3) {
        const norm = normalizeListPlayer(item, num);
        if (norm) lists[num].push(norm);
      }
    }
  }

  return lists;
}

/**
 * Fetch live 3-pick lists from the community feed.
 */
export async function fetchCommunityTimsLists(fetcher = fetch, timeoutMs = 6000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetcher(COMMUNITY_PICKS_URL, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PuckPulse/1.0 (+https://getpuckpulse.pages.dev)',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const payload = await res.json();
    const lists = parseCommunityPicksPayload(payload);
    const totalCount = lists[1].length + lists[2].length + lists[3].length;
    if (totalCount === 0) {
      throw new Error('Empty community list payload');
    }
    return {
      source: 'tims-live-feed',
      sourceLabel: 'Live Tim Hortons Daily Lists',
      lists,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function readRosterStore(kv) {
  if (!kv || typeof kv.get !== 'function') return { teams: {} };
  try {
    const raw = await kv.get(ROSTER_CACHE_KEY);
    if (!raw) return { teams: {} };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.teams === 'object' && parsed.teams !== null) {
      return parsed;
    }
  } catch {
    // ignore malformed KV entry
  }
  return { teams: {} };
}

async function writeRosterStore(kv, store) {
  if (!kv || typeof kv.put !== 'function') return;
  try {
    await kv.put(ROSTER_CACHE_KEY, JSON.stringify(store), {
      expirationTtl: ROSTER_KV_TTL_SECONDS,
    });
  } catch {
    // non-fatal KV cache write failure
  }
}

/**
 * Incrementally warm active NHL team rosters in Cloudflare KV (1 single KV key for all 32 teams)
 * so name resolution covers every NHL team with zero subrequests on busy nights.
 */
export async function warmRosterCache({
  kv = null,
  teams = ALL_NHL_TEAMS,
  maxFetch = 10,
  fetcher = fetch,
} = {}) {
  const uniqueTeams = [...new Set(teams.map(normalizeTeamAbbrev).filter(Boolean))];
  const store = await readRosterStore(kv);
  const now = Date.now();

  const staleOrMissing = uniqueTeams.filter((team) => {
    const entry = store.teams[team];
    return !entry || !Array.isArray(entry.skaters) || now - (entry.fetchedAt || 0) > ROSTER_SOFT_TTL_MS;
  });

  const toFetch = staleOrMissing.slice(0, Math.max(0, maxFetch));
  let fetchedCount = 0;

  if (toFetch.length > 0) {
    const fetched = await mapWithConcurrency(toFetch, 5, async (team) => {
      try {
        const skaters = await fetchTeamRoster(team, fetcher);
        return { team, skaters };
      } catch {
        return { team, skaters: null };
      }
    });

    for (const item of fetched) {
      if (item.skaters && item.skaters.length > 0) {
        store.teams[item.team] = { fetchedAt: now, skaters: item.skaters };
        fetchedCount++;
      }
    }

    if (fetchedCount > 0 && kv) {
      await writeRosterStore(kv, store);
    }
  }

  const skaters = [];
  for (const team of uniqueTeams) {
    const entry = store.teams[team];
    if (entry && Array.isArray(entry.skaters)) {
      skaters.push(...entry.skaters);
    }
  }

  return {
    skaters,
    fetchedCount,
    cachedTeamCount: Object.keys(store.teams).length,
    remainingStale: Math.max(0, staleOrMissing.length - toFetch.length),
  };
}

/**
 * Fetch active skaters with season scoring stats for tonight's playing teams.
 * Uses KV roster cache (all 32 teams) when resolving player names so busy 15-game nights
 * never drop teams or exceed Cloudflare Workers' 50-subrequest limit.
 */
export async function fetchTodayActiveSkaters(
  teamAbbrevs,
  fetcher = fetch,
  withStats = false,
  { kv = null, maxFetch = 12 } = {}
) {
  const uniqueTeams = [...new Set(teamAbbrevs.map(normalizeTeamAbbrev).filter(Boolean))];

  if (!withStats && kv) {
    const targetTeams = uniqueTeams.length > 0 ? uniqueTeams : ALL_NHL_TEAMS;
    const { skaters } = await warmRosterCache({
      kv,
      teams: targetTeams,
      maxFetch,
      fetcher,
    });
    return skaters;
  }

  // Keep subrequests well inside Cloudflare Workers Free plan limits (50/invocation)
  const boundedTeams = uniqueTeams.slice(0, withStats ? 10 : 20);
  const rosters = await mapWithConcurrency(boundedTeams, 6, async (team) => {
    try {
      if (withStats) {
        const stats = await fetchTeamClubStats(team, fetcher);
        if (stats.length > 0) return stats;
      }
      return await fetchTeamRoster(team, fetcher);
    } catch {
      return [];
    }
  });
  return rosters.flat();
}

/**
 * Match a list of pasted/unlinked player names to today's active NHL rosters.
 */
export function resolvePlayersAgainstRoster(rawLists, rosterSkaters) {
  const byTeamFull = new Map();
  const byFull = new Map();
  const fullCounts = new Map();
  const byTeamShort = new Map();
  const byShort = new Map();
  const shortCounts = new Map();
  const byLast = new Map();

  for (const s of rosterSkaters) {
    const full = normalizeName(s.name);
    const short = shortNameKey(s.name);
    const last = lastNameKey(s.name);
    if (full) {
      if (s.team) byTeamFull.set(`${s.team}:${full}`, s);
      fullCounts.set(full, (fullCounts.get(full) || 0) + 1);
      if (!byFull.has(full)) byFull.set(full, s);
    }
    if (short) {
      if (s.team) byTeamShort.set(`${s.team}:${short}`, s);
      shortCounts.set(short, (shortCounts.get(short) || 0) + 1);
      if (!byShort.has(short)) byShort.set(short, s);
    }
    if (last) {
      const existing = byLast.get(last) || [];
      existing.push(s);
      byLast.set(last, existing);
    }
  }

  const resolved = { 1: [], 2: [], 3: [] };
  for (const num of [1, 2, 3]) {
    const entries = Array.isArray(rawLists[num]) ? rawLists[num] : [];
    resolved[num] = entries.map((entry) => {
      if (entry.playerId && entry.team) return entry;
      const full = normalizeName(entry.name);
      const short = shortNameKey(entry.name);
      const last = lastNameKey(entry.name);
      const team = normalizeTeamAbbrev(entry.team || '');

      let match =
        (team && full && byTeamFull.get(`${team}:${full}`)) ||
        (team && short && byTeamShort.get(`${team}:${short}`)) ||
        (full && fullCounts.get(full) === 1 && byFull.get(full)) ||
        (short && shortCounts.get(short) === 1 && byShort.get(short)) ||
        null;

      if (match && team && match.team && match.team !== team) {
        match = null;
      }

      if (!match && last && byLast.has(last)) {
        const candidates = byLast.get(last);
        if (team) {
          match = candidates.find((c) => c.team === team) || null;
        } else if (candidates.length === 1) {
          match = candidates[0];
        }
      }

      if (!match) return entry;
      return {
        ...entry,
        playerId: entry.playerId || match.playerId,
        name: match.name,
        team: entry.team || match.team,
        position: entry.position || match.position,
        headshot: match.headshot || null,
      };
    });
  }
  return resolved;
}

/**
 * Parse manual pasted lists from the UI (either 3 text blocks or structured JSON).
 */
export function parseManualListInput(input) {
  const lists = { 1: [], 2: [], 3: [] };
  if (!input || typeof input !== 'object') return lists;

  const parseSide = (val, num) => {
    if (Array.isArray(val)) {
      return val
        .slice(0, 30)
        .map((item) => {
          if (typeof item === 'string') return parseSingleLine(item, num);
          return normalizeListPlayer(item, num);
        })
        .filter(Boolean);
    }
    if (typeof val === 'string') {
      return val
        .split(/\r?\n|,/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 30)
        .map((line) => parseSingleLine(line, num))
        .filter(Boolean);
    }
    return [];
  };

  lists[1] = parseSide(input.list1 ?? input[1], 1);
  lists[2] = parseSide(input.list2 ?? input[2], 2);
  lists[3] = parseSide(input.list3 ?? input[3], 3);
  return lists;
}

function parseSingleLine(line, listNumber) {
  // Accept "Connor McDavid (EDM)" or "Connor McDavid - EDM" or "Connor McDavid"
  const parenMatch = line.match(/^(.+?)\s*[\(\[-]\s*([A-Za-z]{2,4})\s*[\)\]]?$/);
  if (parenMatch) {
    return normalizeListPlayer(
      { name: parenMatch[1].trim(), team: parenMatch[2].trim() },
      listNumber
    );
  }
  return normalizeListPlayer({ name: line.trim() }, listNumber);
}

/**
 * Build honest 3-tier fallback lists directly from today's NHL club stats
 * (Tier 1 = elite goal scorers, Tier 2 = secondary scorers, Tier 3 = depth scorers).
 */
export function buildNhlSlateFallbackLists(rosterSkaters, maxPerList = 12) {
  const forwards = rosterSkaters.filter((s) => s.position === 'F');
  const pool = forwards.length >= maxPerList * 3 ? forwards : rosterSkaters;

  // Sort by season G/GP when club-stats are available so tiers mirror Tim's Pick 1/2/3
  const hasStats = pool.some((s) => typeof s.seasonGpg === 'number');
  if (hasStats) {
    const ranked = [...pool]
      .filter((s) => (s.seasonGp || 0) >= 8 && (s.seasonGoals || 0) >= 2)
      .sort((a, b) => (b.seasonGpg || 0) - (a.seasonGpg || 0));

    // Spread cleanly into Tier 1 (top), Tier 2 (mid), Tier 3 (depth) with team variety
    const takeTier = (slice, listNumber) =>
      slice.slice(0, maxPerList).map((s) => ({
        ...s,
        listNumber,
        feedStats: {
          gp: s.seasonGp || null,
          goals: s.seasonGoals || null,
          shotsPerGame:
            s.seasonGp > 0 && s.seasonShots ? s.seasonShots / s.seasonGp : null,
        },
      }));

    const tier1End = Math.min(maxPerList, ranked.length);
    const tier2Start = Math.min(Math.max(tier1End + 6, Math.floor(ranked.length * 0.25)), Math.max(0, ranked.length - maxPerList));
    const tier3Start = Math.min(Math.max(tier2Start + maxPerList + 6, Math.floor(ranked.length * 0.55)), Math.max(0, ranked.length - maxPerList));

    return {
      source: 'nhl-slate-fallback',
      sourceLabel: 'Tonight’s NHL Scoring Tiers (Paste Tim’s exact lists anytime)',
      lists: {
        1: takeTier(ranked.slice(0, tier1End), 1),
        2: takeTier(ranked.slice(tier2Start, tier2Start + maxPerList), 2),
        3: takeTier(ranked.slice(tier3Start, tier3Start + maxPerList), 3),
      },
    };
  }

  // Roster-only round-robin fallback
  const byTeam = new Map();
  for (const s of pool) {
    const arr = byTeam.get(s.team) || [];
    arr.push(s);
    byTeam.set(s.team, arr);
  }

  const ordered = [];
  let added = true;
  let round = 0;
  while (added && ordered.length < maxPerList * 3) {
    added = false;
    for (const arr of byTeam.values()) {
      if (arr[round]) {
        ordered.push(arr[round]);
        added = true;
        if (ordered.length >= maxPerList * 3) break;
      }
    }
    round++;
  }

  return {
    source: 'nhl-slate-fallback',
    sourceLabel: 'Tonight’s NHL Slate (Paste Tim’s exact lists anytime)',
    lists: {
      1: ordered.slice(0, maxPerList).map((s) => ({ ...s, listNumber: 1 })),
      2: ordered.slice(maxPerList, maxPerList * 2).map((s) => ({ ...s, listNumber: 2 })),
      3: ordered.slice(maxPerList * 2, maxPerList * 3).map((s) => ({ ...s, listNumber: 3 })),
    },
  };
}

function hasUnresolvedPlayers(lists) {
  return [1, 2, 3].some((n) => (lists[n] || []).some((p) => !p.playerId));
}

/**
 * Resolve names against KV-cached rosters first (0 HTTP subrequests when warm),
 * only fetching missing playing teams if any player remains unresolved.
 */
async function resolveWithKvRosterCache(rawLists, playingTeams, fetcher, kv) {
  if (!hasUnresolvedPlayers(rawLists)) return rawLists;

  if (kv) {
    const store = await readRosterStore(kv);
    const allCachedSkaters = Object.values(store.teams).flatMap((e) =>
      Array.isArray(e?.skaters) ? e.skaters : []
    );
    if (allCachedSkaters.length > 0) {
      const firstPass = resolvePlayersAgainstRoster(rawLists, allCachedSkaters);
      if (!hasUnresolvedPlayers(firstPass)) {
        return firstPass;
      }
    }
  }

  const skaters = await fetchTodayActiveSkaters(playingTeams, fetcher, false, { kv, maxFetch: 12 });
  return resolvePlayersAgainstRoster(rawLists, skaters);
}

/**
 * Unified pluggable list loader.
 */
export async function loadPickLists({
  mode = 'auto',
  manualInput = null,
  playingTeams = [],
  fetcher = fetch,
  kv = null,
}) {
  if (manualInput) {
    const parsed = parseManualListInput(manualInput);
    const total = parsed[1].length + parsed[2].length + parsed[3].length;
    if (total > 0) {
      return {
        source: 'manual-override',
        sourceLabel: 'Custom Pasted Tim’s Lists',
        lists: await resolveWithKvRosterCache(parsed, playingTeams, fetcher, kv),
      };
    }
  }

  if (mode === 'auto' || mode === 'community') {
    try {
      const live = await fetchCommunityTimsLists(fetcher);
      // If any player lacks an NHL playerId, resolve against cached/active rosters
      if (hasUnresolvedPlayers(live.lists) && (playingTeams.length > 0 || kv)) {
        live.lists = await resolveWithKvRosterCache(live.lists, playingTeams, fetcher, kv);
      }
      return live;
    } catch {
      if (mode === 'community') {
        throw new Error('Live Tim Hortons list feed is currently unavailable.');
      }
    }
  }

  // Fallback to tonight's active NHL scoring tiers via official club-stats (7 per tier = 21 logs -> <= 35 total subrequests)
  const skaters = await fetchTodayActiveSkaters(playingTeams, fetcher, true);
  return buildNhlSlateFallbackLists(skaters, 7);
}
