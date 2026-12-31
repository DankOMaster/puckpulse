import { buildDailyBoard } from '../src/service/board.js';
import { getHockeyDayET } from '../src/engine/normalize.js';
import { fetchPlayerGameLog } from '../src/providers/nhl.js';
import { analyzePlayerPatterns } from '../src/engine/patterns.js';
import { buildOfflinePreviewBoard } from '../src/service/offline-preview.js';

const MAX_POST_BYTES = 32 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLAYER_ID_RE = /^\d{5,9}$/;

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
    // Bounded eviction to avoid unbounded memory growth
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

async function readBoundedJson(request, maxBytes = MAX_POST_BYTES) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > maxBytes) {
    throw Object.assign(new Error('Request payload exceeds 32 KB limit.'), { status: 413 });
  }
  const reader = request.body?.getReader?.();
  if (!reader) {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > maxBytes) {
      throw Object.assign(new Error('Request payload exceeds 32 KB limit.'), { status: 413 });
    }
    return JSON.parse(text || '{}');
  }

  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw Object.assign(new Error('Request payload exceeds 32 KB limit.'), { status: 413 });
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  const text = new TextDecoder().decode(combined);
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw Object.assign(new Error('Invalid JSON request body.'), { status: 400 });
  }
}

function validateManualPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Expected a JSON object with list1, list2, and list3.' };
  }
  const fields = ['list1', 'list2', 'list3'];
  let nonEmptyCount = 0;
  for (const f of fields) {
    const v = body[f];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'string') {
      if (v.length > 4000) {
        return { ok: false, error: `${f} exceeds maximum character length.` };
      }
      if (v.trim()) nonEmptyCount++;
    } else if (Array.isArray(v)) {
      if (v.length > 30) {
        return { ok: false, error: `${f} cannot exceed 30 players.` };
      }
      if (v.length > 0) nonEmptyCount++;
    } else {
      return { ok: false, error: `${f} must be a newline-separated string or array.` };
    }
  }
  if (nonEmptyCount === 0) {
    return { ok: false, error: 'Provide at least one player in list1, list2, or list3.' };
  }
  if (body.date !== undefined && !DATE_RE.test(String(body.date))) {
    return { ok: false, error: 'date must match YYYY-MM-DD.' };
  }
  return { ok: true };
}

/**
 * Factory creating a testable, isolated Cloudflare Worker handler.
 */
export function createWorkerHandler({
  fetcher = fetch,
  getCache = () => (typeof caches !== 'undefined' ? caches.default : null),
  getRateLimit = { maxRequests: 60, windowMs: 60_000 },
  postRateLimit = { maxRequests: 12, windowMs: 60_000 },
} = {}) {
  const checkGetLimit = createRateLimiter(getRateLimit);
  const checkPostLimit = createRateLimiter(postRateLimit);

  async function handleRequest(request, env = {}, ctx = null) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    // Handle API routes
    if (path.startsWith('/api/')) {
      const clientIp =
        request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
        'local';

      const limiter = method === 'POST' ? checkPostLimit : checkGetLimit;
      const rate = limiter(clientIp);
      if (!rate.allowed) {
        return jsonResponse(
          { error: 'Too many requests. Please wait a moment and try again.' },
          429,
          { 'Retry-After': String(rate.retryAfter) }
        );
      }

      if (path === '/api/health' && method === 'GET') {
        return jsonResponse({
          status: 'ok',
          service: 'puckpulse',
          hockeyDayET: getHockeyDayET(),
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

        // Optional local offline preview mode (only when explicitly enabled via env)
        if (env?.PUCKPULSE_OFFLINE_DEMO === '1' || url.searchParams.get('preview') === 'sample') {
          const sample = buildOfflinePreviewBoard(date);
          return jsonResponse(sample, 200, {
            'Cache-Control': 'no-store',
            'X-PuckPulse-Cache': 'SAMPLE',
          });
        }

        // Check Cloudflare edge Cache API first
        const cache = getCache();
        const cacheKey = new Request(`https://puckpulse.cache/v2/api/board?date=${date}&mode=${listMode}`);
        if (cache) {
          const cached = await cache.match(cacheKey);
          if (cached) {
            const resp = withSecurityHeaders(cached);
            resp.headers.set('X-PuckPulse-Cache', 'HIT');
            return resp;
          }
        }

        // Optional KV read if bound
        const kvKey = `board:${date}:${listMode}`;
        if (env?.PUCKPULSE_KV) {
          const kvVal = await env.PUCKPULSE_KV.get(kvKey);
          if (kvVal) {
            return new Response(kvVal, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': `public, max-age=${Math.min(300, ttl)}, stale-while-revalidate=${ttl}`,
                'X-PuckPulse-Cache': 'KV-HIT',
              },
            });
          }
        }

        try {
          const board = await buildDailyBoard({ date, listMode, fetcher });
          const bodyStr = JSON.stringify(board);
          const response = new Response(bodyStr, {
            status: 200,
            headers: {
              ...getSecurityHeaders(),
              'Cache-Control': `public, max-age=${Math.min(300, ttl)}, stale-while-revalidate=${ttl}`,
              'X-PuckPulse-Cache': 'MISS',
            },
          });

          if (cache) {
            const putPromise = cache.put(cacheKey, response.clone());
            if (ctx?.waitUntil) ctx.waitUntil(putPromise);
            else await putPromise;
          }
          if (env?.PUCKPULSE_KV) {
            const kvPromise = env.PUCKPULSE_KV.put(kvKey, bodyStr, { expirationTtl: ttl });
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
              error:
                'Unable to reach live NHL or pick-list feeds right now. Try refreshing or paste Tim’s lists manually.',
              date,
            },
            502,
            { 'Cache-Control': 'no-store' }
          );
        }
      }

      if (path === '/api/custom-board' && method === 'POST') {
        try {
          const body = await readBoundedJson(request, MAX_POST_BYTES);
          const validation = validateManualPayload(body);
          if (!validation.ok) {
            return jsonResponse({ error: validation.error }, 400);
          }

          const date = body.date || getHockeyDayET();
          const board = await buildDailyBoard({
            date,
            listMode: 'manual',
            manualInput: {
              list1: body.list1,
              list2: body.list2,
              list3: body.list3,
            },
            fetcher,
          });

          return jsonResponse(board, 200, { 'Cache-Control': 'no-store' });
        } catch (err) {
          const status = err?.status || 502;
          return jsonResponse(
            {
              error:
                status < 500
                  ? err.message
                  : 'Failed to analyze custom player lists. Please verify names and retry.',
            },
            status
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

    // Serve static assets through Cloudflare Workers Static Assets binding
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const assetRes = await env.ASSETS.fetch(request);
      return withSecurityHeaders(assetRes);
    }

    return jsonResponse({ error: 'Not found.' }, 404);
  }

  async function handleScheduled(_event, env = {}, ctx = null) {
    const date = getHockeyDayET();
    const listMode = String(env?.LIST_PROVIDER || 'auto');
    const ttl = Number(env?.BOARD_CACHE_TTL_SECONDS) || 600;
    const task = (async () => {
      try {
        const board = await buildDailyBoard({ date, listMode, fetcher });
        const bodyStr = JSON.stringify(board);
        const cache = getCache();
        if (cache) {
          const cacheKey = new Request(`https://puckpulse.cache/v2/api/board?date=${date}&mode=${listMode}`);
          await cache.put(
            cacheKey,
            new Response(bodyStr, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': `public, max-age=${Math.min(300, ttl)}, stale-while-revalidate=${ttl}`,
              },
            })
          );
        }
        if (env?.PUCKPULSE_KV) {
          await env.PUCKPULSE_KV.put(`board:${date}:${listMode}`, bodyStr, {
            expirationTtl: ttl,
          });
        }
        console.log(
          JSON.stringify({
            level: 'info',
            event: 'cron_board_warmed',
            date,
            source: board.source,
            buildMs: board.buildMs,
          })
        );
      } catch (err) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'cron_board_failed',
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
