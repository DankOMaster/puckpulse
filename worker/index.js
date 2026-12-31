import { buildDailyBoard } from '../src/service/board.js';
import { getHockeyDayET } from '../src/engine/normalize.js';
import { fetchPlayerGameLog, fetchNhlSchedule } from '../src/providers/nhl.js';
import { analyzePlayerPatterns } from '../src/engine/patterns.js';
import { buildOfflinePreviewBoard } from '../src/service/offline-preview.js';
import { isTimsSyncConfigured, fetchTimsSyncedLists } from '../src/providers/tims-sync.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLAYER_ID_RE = /^\d{5,9}$/;
const SYNCED_LISTS_TTL = 24 * 60 * 60; // 24 hours

export function getSecurityHeaders(contentType = 'application/json; charset=utf-8') {
  return {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://assets.nhle.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  };
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...getSecurityHeaders('application/json; charset=utf-8'),
      ...extraHeaders,
    },
  });
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  const sec = getSecurityHeaders(headers.get('Content-Type') || 'text/html; charset=utf-8');
  for (const [k, v] of Object.entries(sec)) {
    if (k === 'Content-Type' && headers.has('Content-Type')) continue;
    headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function createRateLimiter({ maxRequests, windowMs }) {
  const buckets = new Map();
  return function check(ip) {
    const now = Date.now();
    if (buckets.size > 2000) {
      for (const [k, entry] of buckets) {
        if (now - entry.windowStart > windowMs) buckets.delete(k);
      }
    }
    const existing = buckets.get(ip);
    if (!existing || now - existing.windowStart > windowMs) {
      buckets.set(ip, { count: 1, windowStart: now });
      return { allowed: true, retryAfter: 0 };
    }
    existing.count += 1;
    if (existing.count > maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((windowMs - (now - existing.windowStart)) / 1000));
      return { allowed: false, retryAfter };
    }
    return { allowed: true, retryAfter: 0 };
  };
}

function boardCacheKeyUrl(date, mode) {
  return `https://puckpulse.cache/v5/api/board?date=${date}&mode=${mode}`;
}

function syncedListsKvKey(date) {
  return `synced-lists:${date}`;
}

function syncedBoardKvKey(date) {
  return `board:${date}:synced`;
}

const SYNC_STATUS_KV_KEY = 'sync-status:latest';

/**
 * Attempt automated Option 2 Tim Hortons list sync (via Worker secrets),
 * persist the exact 3 lists in KV, and record safe non-secret sync telemetry.
 */
async function syncTimsListsToKv({ date, env, fetcher }) {
  if (!isTimsSyncConfigured(env)) {
    return null;
  }

  try {
    const schedule = await fetchNhlSchedule(date, fetcher);
    const playingTeams = [...schedule.teamMatchups.keys()];
    if (playingTeams.length === 0) {
      return null;
    }

    const synced = await fetchTimsSyncedLists({ env, playingTeams, fetcher });
    const record = {
      date,
      syncedAt: new Date().toISOString(),
      list1: synced.lists[1],
      list2: synced.lists[2],
      list3: synced.lists[3],
    };

    if (env?.PUCKPULSE_KV) {
      await Promise.all([
        env.PUCKPULSE_KV.put(syncedListsKvKey(date), JSON.stringify(record), {
          expirationTtl: SYNCED_LISTS_TTL,
        }),
        env.PUCKPULSE_KV.put(
          SYNC_STATUS_KV_KEY,
          JSON.stringify({
            status: 'ok',
            date,
            syncedAt: record.syncedAt,
            counts: [record.list1.length, record.list2.length, record.list3.length],
            error: null,
          }),
          { expirationTtl: SYNCED_LISTS_TTL }
        ),
      ]);
    }
    return record;
  } catch (err) {
    const safeError = String(err?.message || 'Tims sync failed').slice(0, 160);
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'tims_sync_failed',
        date,
        message: safeError,
      })
    );
    if (env?.PUCKPULSE_KV) {
      await env.PUCKPULSE_KV.put(
        SYNC_STATUS_KV_KEY,
        JSON.stringify({
          status: 'error',
          date,
          checkedAt: new Date().toISOString(),
          error: safeError,
        }),
        { expirationTtl: SYNCED_LISTS_TTL }
      );
    }
    return null;
  }
}

/**
 * Build today's board prioritizing:
 *  1) Live Option 2 synced Tims lists stored in KV (or fetched fresh if configured)
 *  2) Tonight's official NHL Scoring Tiers fallback
 */
async function buildBoardWithTimsSync({ date, listMode, env, fetcher, attemptLiveSync = false }) {
  let syncedRecord = null;

  if (attemptLiveSync && isTimsSyncConfigured(env)) {
    syncedRecord = await syncTimsListsToKv({ date, env, fetcher });
  }

  // If live sync wasn't attempted or transiently failed, reuse today's last good synced lists from KV
  if (!syncedRecord && env?.PUCKPULSE_KV) {
    const raw = await env.PUCKPULSE_KV.get(syncedListsKvKey(date));
    if (raw) {
      try {
        syncedRecord = JSON.parse(raw);
      } catch {
        syncedRecord = null;
      }
    }
  }

  if (syncedRecord) {
    const board = await buildDailyBoard({
      date,
      listMode: 'manual',
      manualInput: {
        list1: syncedRecord.list1,
        list2: syncedRecord.list2,
        list3: syncedRecord.list3,
      },
      fetcher,
    });
    return {
      ...board,
      source: 'tims-synced',
      sourceLabel: 'Live Tim Hortons Lists',
      syncedAt: syncedRecord.syncedAt,
    };
  }

  return buildDailyBoard({ date, listMode, fetcher });
}

/**
 * Factory creating a testable, isolated Cloudflare Worker handler.
 */
export function createWorkerHandler({
  fetcher = fetch,
  getCache = () => (typeof caches !== 'undefined' ? caches.default : null),
  getRateLimit = { maxRequests: 60, windowMs: 60_000 },
} = {}) {
  const checkGetLimit = createRateLimiter(getRateLimit);

  async function handleRequest(request, env = {}, ctx = null) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (path.startsWith('/api/')) {
      const clientIp =
        request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
        'local';

      const rate = checkGetLimit(clientIp);
      if (!rate.allowed) {
        return jsonResponse(
          { error: 'Too many requests. Please wait a moment and try again.' },
          429,
          { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' }
        );
      }

      if (path === '/api/health' && method === 'GET') {
        let syncStatus = null;
        if (env?.PUCKPULSE_KV) {
          const rawStatus = await env.PUCKPULSE_KV.get(SYNC_STATUS_KV_KEY);
          if (rawStatus) {
            try {
              syncStatus = JSON.parse(rawStatus);
            } catch {
              syncStatus = null;
            }
          }
        }
        return jsonResponse({
          status: 'ok',
          service: 'puckpulse',
          hockeyDayET: getHockeyDayET(),
          kvBound: Boolean(env?.PUCKPULSE_KV),
          timsSyncConfigured: isTimsSyncConfigured(env),
          syncStatus,
          timestamp: new Date().toISOString(),
        });
      }

      if (path === '/api/board' && method === 'GET') {
        const rawDate = url.searchParams.get('date');
        if (rawDate && !DATE_RE.test(rawDate)) {
          return jsonResponse({ error: 'Invalid date parameter. Expected YYYY-MM-DD.' }, 400);
        }
        const date = rawDate || getHockeyDayET();
        const ttl = Number(env?.BOARD_CACHE_TTL_SECONDS) || 600;
        const listMode = String(env?.LIST_PROVIDER || 'auto');

        if (env?.PUCKPULSE_OFFLINE_DEMO === '1' || url.searchParams.get('preview') === 'sample') {
          const sample = buildOfflinePreviewBoard(date);
          return jsonResponse(sample, 200, {
            'Cache-Control': 'no-store',
            'X-PuckPulse-Cache': 'SAMPLE',
          });
        }

        // 1. Check Cloudflare Edge Cache API
        const cache = getCache();
        const cacheKey = new Request(boardCacheKeyUrl(date, listMode));
        if (cache) {
          const cached = await cache.match(cacheKey);
          if (cached) {
            const resp = withSecurityHeaders(cached);
            resp.headers.set('X-PuckPulse-Cache', 'HIT');
            return resp;
          }
        }

        // 2. Check KV precomputed synced board
        if (env?.PUCKPULSE_KV) {
          const kvBoard = await env.PUCKPULSE_KV.get(syncedBoardKvKey(date));
          if (kvBoard) {
            const resp = new Response(kvBoard, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
                'X-PuckPulse-Cache': 'KV-SYNCED',
              },
            });
            if (cache) {
              const p = cache.put(cacheKey, resp.clone());
              if (ctx?.waitUntil) ctx.waitUntil(p);
              else await p;
            }
            return resp;
          }
        }

        try {
          const board = await buildBoardWithTimsSync({
            date,
            listMode,
            env,
            fetcher,
            attemptLiveSync: isTimsSyncConfigured(env),
          });
          const bodyStr = JSON.stringify(board);
          const response = new Response(bodyStr, {
            status: 200,
            headers: {
              ...getSecurityHeaders(),
              'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
              'X-PuckPulse-Cache': board.source === 'tims-synced' ? 'SYNCED-MISS' : 'MISS',
            },
          });

          if (cache) {
            const putPromise = cache.put(cacheKey, response.clone());
            if (ctx?.waitUntil) ctx.waitUntil(putPromise);
            else await putPromise;
          }
          if (env?.PUCKPULSE_KV && board.source === 'tims-synced') {
            const kvPromise = env.PUCKPULSE_KV.put(syncedBoardKvKey(date), bodyStr, {
              expirationTtl: ttl,
            });
            if (ctx?.waitUntil) ctx.waitUntil(kvPromise);
            else await kvPromise;
          }

          console.log(
            JSON.stringify({
              level: 'info',
              event: 'board_built',
              date,
              source: board.source,
              games: board.games.length,
              warnings: board.warnings.length,
              buildMs: board.buildMs,
            })
          );
          return response;
        } catch (err) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'board_build_failed',
              date,
              message: err?.message || 'Unknown error',
            })
          );
          return jsonResponse(
            {
              error: 'Unable to reach live NHL feeds right now. Try refreshing in a moment.',
              date,
            },
            502,
            { 'Cache-Control': 'no-store' }
          );
        }
      }

      const playerMatch = path.match(/^\/api\/player\/([^/]+)$/);
      if (playerMatch && method === 'GET') {
        const rawId = playerMatch[1];
        if (!PLAYER_ID_RE.test(rawId)) {
          return jsonResponse({ error: 'Invalid NHL player ID.' }, 400);
        }
        try {
          const { gameLog, seasonId } = await fetchPlayerGameLog(Number(rawId), fetcher);
          const analysis = analyzePlayerPatterns({ gameLog, todayDate: getHockeyDayET() });
          return jsonResponse(
            { playerId: Number(rawId), seasonId, analysis, gameLog: gameLog.slice(-25) },
            200,
            { 'Cache-Control': 'public, max-age=300' }
          );
        } catch {
          return jsonResponse({ error: 'Could not load player game log.' }, 502);
        }
      }

      return jsonResponse({ error: 'API route not found.' }, 404);
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const assetRes = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetRes);
    }

    return jsonResponse({ error: 'Not found.' }, 404);
  }

  /**
   * 15-minute Cloudflare Cron trigger:
   * Automatically syncs Tim Hortons 3 lists via Worker secrets, updates KV,
   * re-runs the V2 Pattern Engine with fresh live NHL game logs & ESPN injuries,
   * and warms the edge cache for all visitors.
   */
  async function handleScheduled(_event, env = {}, ctx = null) {
    const date = getHockeyDayET();
    const listMode = String(env?.LIST_PROVIDER || 'auto');
    const ttl = Number(env?.BOARD_CACHE_TTL_SECONDS) || 600;

    const task = (async () => {
      try {
        const board = await buildBoardWithTimsSync({
          date,
          listMode,
          env,
          fetcher,
          attemptLiveSync: true,
        });
        const bodyStr = JSON.stringify(board);

        const cache = getCache();
        if (cache) {
          const cacheKey = new Request(boardCacheKeyUrl(date, listMode));
          await cache.put(
            cacheKey,
            new Response(bodyStr, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
              },
            })
          );
        }

        if (env?.PUCKPULSE_KV && board.source === 'tims-synced') {
          await env.PUCKPULSE_KV.put(syncedBoardKvKey(date), bodyStr, {
            expirationTtl: ttl,
          });
        }

        console.log(
          JSON.stringify({
            level: 'info',
            event: 'cron_sync_complete',
            date,
            source: board.source,
            games: board.games.length,
            buildMs: board.buildMs,
          })
        );
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'cron_sync_failed',
            date,
            message: err?.message || 'Unknown error',
          })
        );
      }
    })();

    if (ctx?.waitUntil) ctx.waitUntil(task);
    else await task;
  }

  return {
    fetch: handleRequest,
    scheduled: handleScheduled,
  };
}

const defaultWorker = createWorkerHandler();
export default defaultWorker;
