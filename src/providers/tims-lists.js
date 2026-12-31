import {
  normalizeName,
  shortNameKey,
  lastNameKey,
  normalizeTeamAbbrev,
} from '../engine/normalize.js';
import { fetchTeamRoster, mapWithConcurrency } from './nhl.js';

const COMMUNITY_PICKS_URL = 'https://api.hockeychallengehelper.com/api/picks';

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
        'User-Agent': 'PuckPulse/1.0 (+https://puckpulse.app)',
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

/**
 * Build a roster index of all skaters playing in today's NHL games.
 */
export async function fetchTodayActiveSkaters(teamAbbrevs, fetcher = fetch) {
  const uniqueTeams = [...new Set(teamAbbrevs.map(normalizeTeamAbbrev).filter(Boolean))];
  const rosters = await mapWithConcurrency(uniqueTeams, 6, async (team) => {
    try {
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
  const byFull = new Map();
  const byTeamShort = new Map();
  const byShort = new Map();
  const byLast = new Map();

  for (const s of rosterSkaters) {
    const full = normalizeName(s.name);
    const short = shortNameKey(s.name);
    const last = lastNameKey(s.name);
    if (full) byFull.set(full, s);
    if (s.team && short) byTeamShort.set(`${s.team}:${short}`, s);
    if (short && !byShort.has(short)) byShort.set(short, s);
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
        (full && byFull.get(full)) ||
        (team && short && byTeamShort.get(`${team}:${short}`)) ||
        (short && byShort.get(short)) ||
        null;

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
 * Build honest 3-tier fallback lists directly from today's NHL rosters
 * when the live Tim's list feed is unavailable.
 */
export function buildNhlSlateFallbackLists(rosterSkaters, maxPerList = 10) {
  // Prefer forwards first for realistic goal-scoring slate, evenly distributed across playing teams
  const forwards = rosterSkaters.filter((s) => s.position === 'F');
  const defense = rosterSkaters.filter((s) => s.position === 'D');
  const pool = [...forwards, ...defense];

  // Round-robin across teams so every game on tonight's slate gets represented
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
    sourceLabel: 'Tonight’s NHL Slate (Fallback — paste Tim’s lists to match exact groups)',
    lists: {
      1: ordered.slice(0, maxPerList).map((s) => ({ ...s, listNumber: 1 })),
      2: ordered.slice(maxPerList, maxPerList * 2).map((s) => ({ ...s, listNumber: 2 })),
      3: ordered.slice(maxPerList * 2, maxPerList * 3).map((s) => ({ ...s, listNumber: 3 })),
    },
  };
}

/**
 * Unified pluggable list loader.
 */
export async function loadPickLists({
  mode = 'auto',
  manualInput = null,
  playingTeams = [],
  fetcher = fetch,
}) {
  if (manualInput) {
    const parsed = parseManualListInput(manualInput);
    const total = parsed[1].length + parsed[2].length + parsed[3].length;
    if (total > 0) {
      const skaters = await fetchTodayActiveSkaters(playingTeams, fetcher);
      return {
        source: 'manual-override',
        sourceLabel: 'Custom Pasted Tim’s Lists',
        lists: resolvePlayersAgainstRoster(parsed, skaters),
      };
    }
  }

  if (mode === 'auto' || mode === 'community') {
    try {
      const live = await fetchCommunityTimsLists(fetcher);
      // If any player lacks an NHL playerId, resolve against today's active rosters
      const needsResolution = [1, 2, 3].some((n) =>
        live.lists[n].some((p) => !p.playerId)
      );
      if (needsResolution && playingTeams.length > 0) {
        const skaters = await fetchTodayActiveSkaters(playingTeams, fetcher);
        live.lists = resolvePlayersAgainstRoster(live.lists, skaters);
      }
      return live;
    } catch {
      if (mode === 'community') {
        throw new Error('Live Tim Hortons list feed is currently unavailable.');
      }
    }
  }

  // Fallback to tonight's active NHL rosters
  const skaters = await fetchTodayActiveSkaters(playingTeams, fetcher);
  return buildNhlSlateFallbackLists(skaters, 10);
}
