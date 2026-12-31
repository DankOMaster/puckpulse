import { normalizeTeamAbbrev } from '../engine/normalize.js';
import { fetchTodayActiveSkaters, resolvePlayersAgainstRoster } from './tims-lists.js';

/**
 * Normalize a player object from any Tim Hortons REST or GraphQL JSON payload.
 */
function extractPlayerObj(raw, listNumber) {
  if (!raw || typeof raw !== 'object') return null;

  // Handle nested player sub-object (e.g. { player: { firstName, lastName, team }, ... })
  const src = raw.player && typeof raw.player === 'object' ? { ...raw, ...raw.player } : raw;

  const playerId = Number(
    src.nhlId ?? src.nhlPlayerId ?? src.playerId ?? src.externalId ?? src.id ?? 0
  );

  const first = src.firstName?.default ?? src.firstName ?? src.first_name ?? '';
  const last = src.lastName?.default ?? src.lastName ?? src.last_name ?? '';
  const combinedName = `${first} ${last}`.trim();
  const name = String(
    src.fullName ?? src.displayName ?? src.playerName ?? src.name ?? combinedName
  ).trim();

  if (!name || name.length < 2) return null;

  const team = normalizeTeamAbbrev(
    src.teamAbbrev?.default ??
      src.teamAbbrev ??
      src.teamCode ??
      src.team?.abbrev ??
      src.team?.abbreviation ??
      src.team?.code ??
      (typeof src.team === 'string' ? src.team : '')
  );

  const rawPos = String(
    src.positionCode ?? src.position?.code ?? src.position ?? src.pos ?? 'F'
  ).toUpperCase();
  const position = rawPos === 'D' ? 'D' : 'F';

  return {
    // Only keep numeric IDs that look like real NHL player IDs (7-digit 84xxxxx)
    playerId: Number.isFinite(playerId) && playerId >= 8400000 && playerId <= 9999999 ? playerId : null,
    name,
    team,
    position,
    listNumber,
    evLine: src.evLine ?? null,
    ppLine: src.ppLine ?? null,
    feedWarning: src.injuryStatus ?? src.injury ?? null,
    feedStats: null,
  };
}

function isPlayerLike(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const target = obj.player && typeof obj.player === 'object' ? obj.player : obj;
  return Boolean(
    target.fullName ||
      target.displayName ||
      target.playerName ||
      (target.firstName && target.lastName) ||
      (target.first_name && target.last_name) ||
      (typeof target.name === 'string' && target.name.includes(' '))
  );
}

/**
 * Recursively discover the 3 daily Tim Hortons Hockey Challenge player groups
 * across common REST & GraphQL JSON response schemas.
 */
export function extractTimsListsFromResponse(payload) {
  const lists = { 1: [], 2: [], 3: [] };
  if (!payload || typeof payload !== 'object') return lists;

  // 1) Direct named keys at top level or inside data/challenge/picks
  const candidates = [
    payload,
    payload.data,
    payload.challenge,
    payload.data?.challenge,
    payload.data?.hockeyChallenge,
    payload.data?.dailyChallenge,
    payload.result,
  ].filter((x) => x && typeof x === 'object');

  const namedKeys = [
    [1, ['list1', 'pick1', 'group1', 'set1', 'playerList1', '1']],
    [2, ['list2', 'pick2', 'group2', 'set2', 'playerList2', '2']],
    [3, ['list3', 'pick3', 'group3', 'set3', 'playerList3', '3']],
  ];

  for (const root of candidates) {
    let found = false;
    for (const [num, keys] of namedKeys) {
      for (const k of keys) {
        if (Array.isArray(root[k]) && root[k].length > 0) {
          lists[num] = root[k].map((p) => extractPlayerObj(p, num)).filter(Boolean);
          found = true;
          break;
        }
      }
    }
    if (found && lists[1].length + lists[2].length + lists[3].length > 0) {
      return lists;
    }
  }

  // 2) Recursive search for an array of 3 group objects (each containing a player array)
  //    or a flat array of player objects carrying group/set/pick/tier 1..3
  const visited = new Set();
  function walk(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 7 || visited.has(node)) return false;
    visited.add(node);

    if (Array.isArray(node)) {
      // Case A: Array of 3 group objects ({ players: [...] } / { options: [...] } / { choices: [...] } / { athletes: [...] })
      if (node.length === 3 && node.every((g) => g && typeof g === 'object')) {
        const extractedGroups = node.map((g, idx) => {
          const arr =
            (Array.isArray(g) && g) ||
            (Array.isArray(g.players) && g.players) ||
            (Array.isArray(g.options) && g.options) ||
            (Array.isArray(g.choices) && g.choices) ||
            (Array.isArray(g.athletes) && g.athletes) ||
            (Array.isArray(g.items) && g.items) ||
            (Array.isArray(g.skaters) && g.skaters) ||
            null;
          if (!arr || !arr.some(isPlayerLike)) return null;
          const explicitNum = Number(g.groupNumber ?? g.setNumber ?? g.pickNumber ?? g.listNumber ?? g.order);
          const slot = explicitNum === 1 || explicitNum === 2 || explicitNum === 3 ? explicitNum : idx + 1;
          return { slot, players: arr.map((p) => extractPlayerObj(p, slot)).filter(Boolean) };
        });

        if (extractedGroups.every((g) => g && g.players.length > 0)) {
          for (const g of extractedGroups) {
            lists[g.slot] = g.players;
          }
          return true;
        }
      }

      // Case B: Flat array of players tagged with group/set/pick/tier 1, 2, 3
      if (node.length >= 3 && node.some(isPlayerLike)) {
        const temp = { 1: [], 2: [], 3: [] };
        for (const item of node) {
          if (!item || typeof item !== 'object') continue;
          const num = Number(
            item.listNumber ??
              item.pickNumber ??
              item.groupNumber ??
              item.setNumber ??
              item.group ??
              item.set ??
              item.tier ??
              item.pick
          );
          if (num === 1 || num === 2 || num === 3) {
            const p = extractPlayerObj(item, num);
            if (p) temp[num].push(p);
          }
        }
        if (temp[1].length > 0 && temp[2].length > 0 && temp[3].length > 0) {
          lists[1] = temp[1];
          lists[2] = temp[2];
          lists[3] = temp[3];
          return true;
        }
      }

      for (const item of node) {
        if (walk(item, depth + 1)) return true;
      }
      return false;
    }

    for (const val of Object.values(node)) {
      if (walk(val, depth + 1)) return true;
    }
    return false;
  }

  walk(payload, 0);
  return lists;
}

/**
 * Check whether Option 2 Tim Hortons sync secrets are configured.
 */
export function isTimsSyncConfigured(env = {}) {
  return Boolean(env?.TIMS_FEED_URL && typeof env.TIMS_FEED_URL === 'string' && env.TIMS_FEED_URL.trim());
}

/**
 * Fetch today's 3 pick lists from the configured Tim Hortons endpoint (via Worker secrets).
 * Never logs or exposes any secret header values.
 */
export async function fetchTimsSyncedLists({ env = {}, playingTeams = [], fetcher = fetch } = {}) {
  const feedUrl = String(env?.TIMS_FEED_URL || '').trim();
  if (!feedUrl) {
    throw new Error('TIMS_FEED_URL secret is not configured.');
  }

  // Strictly require HTTPS for external sync endpoints
  let parsedUrl;
  try {
    parsedUrl = new URL(feedUrl);
  } catch {
    throw new Error('TIMS_FEED_URL is not a valid URL.');
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('TIMS_FEED_URL must use https://.');
  }

  const method = String(env?.TIMS_REQUEST_METHOD || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const headers = {
    Accept: 'application/json',
  };

  if (env?.TIMS_EXTRA_HEADERS_JSON) {
    try {
      const extra = JSON.parse(env.TIMS_EXTRA_HEADERS_JSON);
      if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
        for (const [k, v] of Object.entries(extra)) {
          if (typeof v === 'string') headers[k] = v;
        }
      }
    } catch {
      throw new Error('TIMS_EXTRA_HEADERS_JSON is not valid JSON.');
    }
  }

  if (env?.TIMS_AUTH_HEADER) {
    headers.Authorization = String(env.TIMS_AUTH_HEADER).trim();
  }
  if (env?.TIMS_COOKIE) {
    headers.Cookie = String(env.TIMS_COOKIE).trim();
  }

  const reqInit = { method, headers };
  if (method === 'POST' && env?.TIMS_REQUEST_BODY) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    reqInit.body = String(env.TIMS_REQUEST_BODY);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  reqInit.signal = controller.signal;

  let payload;
  try {
    const res = await fetcher(parsedUrl.toString(), reqInit);
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Tims auth rejected (HTTP ${res.status}) — rotate throwaway session token.`);
    }
    if (!res.ok) {
      throw new Error(`Tims endpoint returned HTTP ${res.status}.`);
    }
    payload = await res.json();
  } finally {
    clearTimeout(timer);
  }

  let lists = extractTimsListsFromResponse(payload);
  const totalCount = lists[1].length + lists[2].length + lists[3].length;
  if (totalCount === 0) {
    throw new Error('Connected to TIMS_FEED_URL, but could not locate 3 player lists in the JSON response.');
  }

  // Match any player lacking an NHL ID against today's official active NHL rosters
  const needsRosterLookup = [1, 2, 3].some((n) => lists[n].some((p) => !p.playerId));
  if (needsRosterLookup && playingTeams.length > 0) {
    const activeSkaters = await fetchTodayActiveSkaters(playingTeams, fetcher, false);
    lists = resolvePlayersAgainstRoster(lists, activeSkaters);
  }

  return {
    source: 'tims-synced',
    sourceLabel: 'Live Tim Hortons Lists',
    lists,
  };
}
