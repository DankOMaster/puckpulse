import { buildDailyBoard } from '../src/service/board.js';
import { getHockeyDayET, normalizeName, shortNameKey } from '../src/engine/normalize.js';
import { fetchPlayerGameLog, fetchLiveGoalScorers } from '../src/providers/nhl.js';
import { warmRosterCache, ALL_NHL_TEAMS } from '../src/providers/tims-lists.js';
import { analyzePlayerPatterns } from '../src/engine/patterns.js';
import { buildOfflinePreviewBoard } from '../src/service/offline-preview.js';

const MAX_POST_BYTES = 32 * 1024;
const MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLAYER_ID_RE = /^\d{5,9}$/;
const ALLOWED_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/;
const PUBLISHED_LIST_TTL = 24 * 60 * 60; // 24 hours

function isValidIsoDate(str) {
  if (typeof str !== 'string' || !DATE_RE.test(str)) return false;
  const year = Number.parseInt(str.slice(0, 4), 10);
  if (year < 2020 || year > 2035) return false;
  const parsed = new Date(`${str}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === str;
}

/**
 * Filter live NHL scorers down to ONLY players present on today's Tim Hortons lists.
 */
function filterScorersToBoardLists(liveGoals, boardLists) {
  if (!liveGoals || !boardLists) return liveGoals;
  const allowedIds = new Set();
  const allowedNameKeys = new Set();

  for (const num of [1, 2, 3]) {
    const list = Array.isArray(boardLists[num]) ? boardLists[num] : [];
    for (const p of list) {
      if (p?.playerId) {
        allowedIds.add(String(p.playerId));
      } else {
        const team = String(p?.team || '').toUpperCase();
        const norm = normalizeName(p?.name || '');
        const shortKey = shortNameKey(p?.name || '');
        if (team && norm) allowedNameKeys.add(`${team}:${norm}`);
        if (team && shortKey) allowedNameKeys.add(`${team}:${shortKey}`);
        if (!team && norm) allowedNameKeys.add(norm);
      }
    }
  }

  const scorersById = {};
  for (const [id, count] of Object.entries(liveGoals.scorersById || {})) {
    if (allowedIds.has(id)) scorersById[id] = count;
  }

  const scorersByName = {};
  for (const [key, count] of Object.entries(liveGoals.scorersByName || {})) {
    if (allowedNameKeys.has(key)) scorersByName[key] = count;
  }

  return {
    ...liveGoals,
    scopedToTimsList: true,
    scorersById,
    scorersByName,
  };
}

export function getSecurityHeaders(contentType = 'application/json; charset=utf-8') {
  return {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com https://pagead2.googlesyndication.com https://ep2.adtrafficquality.google; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://assets.nhle.com https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://ep1.adtrafficquality.google; frame-src https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://ep2.adtrafficquality.google https://www.google.com; connect-src 'self' https://cloudflareinsights.com https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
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

/**
 * Constant-time SHA-256 secret comparison using Web Crypto (prevents timing leaks).
 */
export async function verifyAdminSecret(provided, expected) {
  if (!expected || typeof expected !== 'string' || !expected.trim()) return false;
  if (!provided || typeof provided !== 'string') return false;
  const enc = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(provided)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const a = new Uint8Array(hashA);
  const b = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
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

async function readBoundedJson(request, maxBytes = MAX_POST_BYTES) {
  const contentLength = Number(request.headers.get('Content-Length') || 0);
  if (contentLength > maxBytes) {
    throw Object.assign(
      new Error(`Request payload exceeds ${Math.round(maxBytes / 1024)} KB limit.`),
      { status: 413 }
    );
  }
  const reader = request.body?.getReader?.();
  if (!reader) {
    const text = await request.text();
    if (new TextEncoder().encode(text).length > maxBytes) {
      throw Object.assign(
        new Error(`Request payload exceeds ${Math.round(maxBytes / 1024)} KB limit.`),
        { status: 413 }
      );
    }
    try {
      return JSON.parse(text || '{}');
    } catch {
      throw Object.assign(new Error('Invalid JSON request body.'), { status: 400 });
    }
  }

  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw Object.assign(
        new Error(`Request payload exceeds ${Math.round(maxBytes / 1024)} KB limit.`),
        { status: 413 }
      );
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
  if (body.date !== undefined && !isValidIsoDate(String(body.date))) {
    return { ok: false, error: 'date must be a valid YYYY-MM-DD calendar date.' };
  }
  return { ok: true };
}

function boardCacheKeyUrl(date, mode) {
  return `https://puckpulse.cache/v8/api/board?date=${date}&mode=${mode}`;
}

function liveGoalsCacheKeyUrl(date) {
  return `https://puckpulse.cache/v2/api/live-goals?date=${date}`;
}

function publishedListsKvKey(date) {
  return `published-lists:${date}`;
}

function publishedBoardKvKey(date) {
  return `board:${date}:published`;
}

function autoBoardKvKey(date, mode) {
  return `board:${date}:auto:${mode}`;
}

function liveGoalsKvKey(date) {
  return `live-goals:${date}`;
}

function createMemoryCache(maxEntries = 24) {
  const map = new Map();
  return {
    get(key) {
      const entry = map.get(key);
      if (!entry) return null;
      if (Date.now() > entry.expiresAt) {
        map.delete(key);
        return null;
      }
      return entry;
    },
    set(key, value, ttlMs, meta = null) {
      if (map.size >= maxEntries) {
        const firstKey = map.keys().next().value;
        if (firstKey !== undefined) map.delete(firstKey);
      }
      map.set(key, { value, meta, expiresAt: Date.now() + ttlMs });
    },
    delete(key) {
      map.delete(key);
    },
  };
}

/**
 * Build a board honoring KV-published Tims lists first, then falling back to auto mode.
 */
async function buildBoardWithKvPriority({ date, listMode, env, fetcher }) {
  const kv = env?.PUCKPULSE_KV || null;
  let publishedInput = null;
  if (kv) {
    const raw = await kv.get(publishedListsKvKey(date));
    if (raw) {
      try {
        publishedInput = JSON.parse(raw);
      } catch {
        publishedInput = null;
      }
    }
  }

  if (publishedInput) {
    const board = await buildDailyBoard({
      date,
      listMode: 'manual',
      manualInput: {
        list1: publishedInput.list1,
        list2: publishedInput.list2,
        list3: publishedInput.list3,
      },
      fetcher,
      kv,
    });
    return {
      ...board,
      source: 'tims-published',
      sourceLabel: 'Today’s Tim Hortons Lists',
      publishedAt: publishedInput.publishedAt || board.generatedAt,
    };
  }

  return buildDailyBoard({ date, listMode, fetcher, kv });
}

/**
 * Extract NHL player names from a Tim Hortons app screenshot using Workers AI Vision.
 */
async function extractPlayersFromScreenshot(aiBinding, imageDataUrl) {
  if (!aiBinding || typeof aiBinding.run !== 'function') {
    throw Object.assign(
      new Error('Workers AI binding is not available in this environment. Paste names manually instead.'),
      { status: 501 }
    );
  }

  const aiResult = await aiBinding.run('@cf/meta/llama-3.2-11b-vision-instruct', {
    messages: [
      {
        role: 'system',
        content:
          'You extract NHL player names from screenshots of the Tim Hortons Hockey Challenge mobile app. Output ONLY one full player name per line (e.g. "Connor McDavid"). Do not include team names, stats, buttons, numbers, bullet points, or commentary.',
      },
      {
        role: 'user',
        content:
          'List every NHL player name visible in this Tim Hortons Hockey Challenge screenshot, one name per line, in order from top to bottom.',
      },
    ],
    image: imageDataUrl,
    max_tokens: 512,
  });

  const rawText =
    typeof aiResult === 'string'
      ? aiResult
      : aiResult?.response || aiResult?.choices?.[0]?.message?.content || '';

  const lines = String(rawText)
    .split(/\r?\n/)
    .map((l) =>
      l
        .replace(/^[-*•\d.)\s]+/, '')
        .replace(/\s*\([^)]*\)\s*$/, '')
        .trim()
    )
    .filter((l) => l.length >= 3 && l.length <= 50 && /[a-zA-Z]/.test(l))
    .slice(0, 25);

  return [...new Set(lines)];
}

/**
 * Factory creating a testable, isolated Cloudflare Worker handler.
 */
export function createWorkerHandler({
  fetcher = fetch,
  getCache = () => (typeof caches !== 'undefined' ? caches.default : null),
  getRateLimit = { maxRequests: 60, windowMs: 60_000 },
  postRateLimit = { maxRequests: 12, windowMs: 60_000 },
  adminRateLimit = { maxRequests: 10, windowMs: 60_000 },
} = {}) {
  const checkGetLimit = createRateLimiter(getRateLimit);
  const checkPostLimit = createRateLimiter(postRateLimit);
  const checkAdminLimit = createRateLimiter(adminRateLimit);
  const memBoardCache = createMemoryCache(16);
  const memLiveGoalsCache = createMemoryCache(16);

  async function requireAdmin(request, env) {
    if (!env?.ADMIN_PASSWORD) {
      return jsonResponse(
        {
          error:
            'Admin publishing is not configured yet. Set ADMIN_PASSWORD via `npx wrangler secret put ADMIN_PASSWORD`.',
        },
        503,
        { 'Cache-Control': 'no-store' }
      );
    }
    const provided = request.headers.get('X-Admin-Password') || '';
    const ok = await verifyAdminSecret(provided, env.ADMIN_PASSWORD);
    if (!ok) {
      return jsonResponse({ error: 'Invalid admin password.' }, 401, {
        'Cache-Control': 'no-store',
      });
    }
    return null;
  }

  async function handleRequest(request, env = {}, ctx = null) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (path.startsWith('/api/')) {
      const clientIp =
        request.headers.get('CF-Connecting-IP') ||
        request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
        'local';

      const limiter = path.startsWith('/api/admin/')
        ? checkAdminLimit
        : method === 'POST'
          ? checkPostLimit
          : checkGetLimit;
      const rate = limiter(clientIp);
      if (!rate.allowed) {
        return jsonResponse(
          { error: 'Too many requests. Please wait a moment and try again.' },
          429,
          { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' }
        );
      }

      // ---- Public Health ----
      if (path === '/api/health' && method === 'GET') {
        return jsonResponse({
          status: 'ok',
          service: 'puckpulse',
          hockeyDayET: getHockeyDayET(),
          kvBound: Boolean(env?.PUCKPULSE_KV),
          aiBound: Boolean(env?.AI),
          timestamp: new Date().toISOString(),
        });
      }

      // ---- Admin Status (Load currently published lists for today) ----
      if (path === '/api/admin/status' && method === 'GET') {
        const authErr = await requireAdmin(request, env);
        if (authErr) return authErr;

        const date = url.searchParams.get('date') || getHockeyDayET();
        if (!isValidIsoDate(date)) {
          return jsonResponse({ error: 'Invalid date.' }, 400);
        }

        let published = null;
        if (env?.PUCKPULSE_KV) {
          const raw = await env.PUCKPULSE_KV.get(publishedListsKvKey(date));
          if (raw) {
            try {
              published = JSON.parse(raw);
            } catch {
              published = null;
            }
          }
        }

        return jsonResponse(
          {
            date,
            kvBound: Boolean(env?.PUCKPULSE_KV),
            aiBound: Boolean(env?.AI),
            published,
          },
          200,
          { 'Cache-Control': 'no-store' }
        );
      }

      // ---- Admin Screenshot -> Player Names (Workers AI Vision) ----
      if (path === '/api/admin/parse-screenshot' && method === 'POST') {
        const authErr = await requireAdmin(request, env);
        if (authErr) return authErr;

        try {
          const body = await readBoundedJson(request, MAX_SCREENSHOT_BYTES);
          const image = body?.image;
          if (typeof image !== 'string' || !ALLOWED_IMAGE_RE.test(image)) {
            return jsonResponse(
              { error: 'Invalid image. Upload a PNG, JPEG, or WebP screenshot under 4 MB.' },
              400,
              { 'Cache-Control': 'no-store' }
            );
          }

          const players = await extractPlayersFromScreenshot(env?.AI, image);
          return jsonResponse({ players }, 200, { 'Cache-Control': 'no-store' });
        } catch (err) {
          const status = err?.status || 502;
          return jsonResponse(
            {
              error:
                status < 500 || status === 501
                  ? err.message
                  : 'Could not read players from screenshot. Please paste names manually.',
            },
            status,
            { 'Cache-Control': 'no-store' }
          );
        }
      }

      // ---- Admin Publish Official Daily 3 Lists to KV for ALL Visitors ----
      if (path === '/api/admin/publish' && method === 'POST') {
        const authErr = await requireAdmin(request, env);
        if (authErr) return authErr;

        if (!env?.PUCKPULSE_KV) {
          return jsonResponse(
            { error: 'PUCKPULSE_KV namespace is not bound to this Worker.' },
            500,
            { 'Cache-Control': 'no-store' }
          );
        }

        try {
          const body = await readBoundedJson(request, MAX_POST_BYTES);
          const validation = validateManualPayload(body);
          if (!validation.ok) {
            return jsonResponse({ error: validation.error }, 400, { 'Cache-Control': 'no-store' });
          }

          const date = body.date || getHockeyDayET();
          const listMode = String(env?.LIST_PROVIDER || 'auto');
          const ttl = Number(env?.BOARD_CACHE_TTL_SECONDS) || 600;
          const publishedAt = new Date().toISOString();

          const storedLists = {
            date,
            publishedAt,
            list1: body.list1 || '',
            list2: body.list2 || '',
            list3: body.list3 || '',
          };

          // Build the full ranked V5 board immediately using live NHL logs & ESPN injuries
          const built = await buildDailyBoard({
            date,
            listMode: 'manual',
            manualInput: {
              list1: storedLists.list1,
              list2: storedLists.list2,
              list3: storedLists.list3,
            },
            fetcher,
            kv: env.PUCKPULSE_KV,
          });

          const publishedBoard = {
            ...built,
            source: 'tims-published',
            sourceLabel: 'Today’s Tim Hortons Lists',
            publishedAt,
          };

          const boardJson = JSON.stringify(publishedBoard);

          // Persist BOTH raw published lists (24h, so Cron keeps refreshing injuries)
          // and precomputed board JSON in Cloudflare KV, and clear stale auto/live-goals caches
          await Promise.all([
            env.PUCKPULSE_KV.put(publishedListsKvKey(date), JSON.stringify(storedLists), {
              expirationTtl: PUBLISHED_LIST_TTL,
            }),
            env.PUCKPULSE_KV.put(publishedBoardKvKey(date), boardJson, {
              expirationTtl: ttl,
            }),
            env.PUCKPULSE_KV.delete(autoBoardKvKey(date, listMode)),
            env.PUCKPULSE_KV.delete(liveGoalsKvKey(date)),
          ]);

          memBoardCache.set(`${date}:${listMode}`, boardJson, Math.min(120_000, ttl * 1000), 'KV-PUBLISHED');
          memLiveGoalsCache.delete(date);

          // Immediately refresh edge cache so all visitors see the new picks within 1 second
          const cache = getCache();
          if (cache) {
            const cacheKey = new Request(boardCacheKeyUrl(date, listMode));
            const cacheRes = new Response(boardJson, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
              },
            });
            const putTask = Promise.all([
              cache.put(cacheKey, cacheRes),
              cache.delete(new Request(liveGoalsCacheKeyUrl(date))),
            ]);
            if (ctx?.waitUntil) ctx.waitUntil(putTask);
            else await putTask;
          }

          const unmatched = [];
          for (const n of [1, 2, 3]) {
            for (const p of publishedBoard.lists[n]) {
              if (!p.playerId) unmatched.push({ list: n, name: p.name });
            }
          }

          console.log(
            JSON.stringify({
              level: 'info',
              event: 'admin_lists_published',
              date,
              counts: [
                publishedBoard.lists[1].length,
                publishedBoard.lists[2].length,
                publishedBoard.lists[3].length,
              ],
              unmatchedCount: unmatched.length,
              buildMs: publishedBoard.buildMs,
            })
          );

          return jsonResponse(
            {
              ok: true,
              date,
              publishedAt,
              counts: {
                1: publishedBoard.lists[1].length,
                2: publishedBoard.lists[2].length,
                3: publishedBoard.lists[3].length,
              },
              unmatched,
              recommended: {
                1: publishedBoard.recommendedTicket[1]?.name || null,
                2: publishedBoard.recommendedTicket[2]?.name || null,
                3: publishedBoard.recommendedTicket[3]?.name || null,
              },
            },
            200,
            { 'Cache-Control': 'no-store' }
          );
        } catch (err) {
          const status = err?.status || 502;
          return jsonResponse(
            {
              error:
                status < 500
                  ? err.message
                  : 'Failed to publish lists right now. Please verify names and try again.',
            },
            status,
            { 'Cache-Control': 'no-store' }
          );
        }
      }

      // ---- Admin Clear Published Lists ----
      if (path === '/api/admin/publish' && method === 'DELETE') {
        const authErr = await requireAdmin(request, env);
        if (authErr) return authErr;

        const date = url.searchParams.get('date') || getHockeyDayET();
        if (!isValidIsoDate(date)) {
          return jsonResponse({ error: 'Invalid date.' }, 400);
        }

        const listMode = String(env?.LIST_PROVIDER || 'auto');

        if (env?.PUCKPULSE_KV) {
          await Promise.all([
            env.PUCKPULSE_KV.delete(publishedListsKvKey(date)),
            env.PUCKPULSE_KV.delete(publishedBoardKvKey(date)),
            env.PUCKPULSE_KV.delete(autoBoardKvKey(date, listMode)),
            env.PUCKPULSE_KV.delete(liveGoalsKvKey(date)),
          ]);
        }

        memBoardCache.delete(`${date}:${listMode}`);
        memLiveGoalsCache.delete(date);

        const cache = getCache();
        if (cache) {
          const delTask = Promise.all([
            cache.delete(new Request(boardCacheKeyUrl(date, listMode))),
            cache.delete(new Request(liveGoalsCacheKeyUrl(date))),
          ]);
          if (ctx?.waitUntil) ctx.waitUntil(delTask);
          else await delTask;
        }

        return jsonResponse({ ok: true, date, cleared: true }, 200, {
          'Cache-Control': 'no-store',
        });
      }

      // ---- Live Goal Scorers Endpoint (Edge-cached 60s for periodic client checks) ----
      if (path === '/api/live-goals' && method === 'GET') {
        const rawDate = url.searchParams.get('date');
        if (rawDate && !isValidIsoDate(rawDate)) {
          return jsonResponse({ error: 'Invalid date parameter. Expected YYYY-MM-DD.' }, 400);
        }
        const date = rawDate || getHockeyDayET();

        if (env?.PUCKPULSE_OFFLINE_DEMO === '1' || url.searchParams.get('preview') === 'sample') {
          return jsonResponse(
            {
              date,
              checkedAt: new Date().toISOString(),
              totalGames: 0,
              liveGames: 0,
              finalGames: 0,
              upcomingGames: 0,
              allFinal: false,
              scopedToTimsList: false,
              scorersById: {},
              scorersByName: {},
            },
            200,
            { 'Cache-Control': 'no-store' }
          );
        }

        const memHit = memLiveGoalsCache.get(date);
        if (memHit) {
          return new Response(memHit.value, {
            status: 200,
            headers: {
              ...getSecurityHeaders(),
              'Cache-Control': memHit.meta?.allFinal
                ? 'public, max-age=300, stale-while-revalidate=600'
                : 'public, max-age=60, stale-while-revalidate=90',
              'X-PuckPulse-Cache': 'MEM-HIT',
            },
          });
        }

        const cache = getCache();
        const cacheKey = new Request(liveGoalsCacheKeyUrl(date));
        if (cache) {
          const cached = await cache.match(cacheKey);
          if (cached) {
            const resp = withSecurityHeaders(cached);
            resp.headers.set('X-PuckPulse-Cache', 'HIT');
            return resp;
          }
        }

        if (env?.PUCKPULSE_KV) {
          const kvGoals = await env.PUCKPULSE_KV.get(liveGoalsKvKey(date));
          if (kvGoals) {
            let allFinal = false;
            try {
              allFinal = Boolean(JSON.parse(kvGoals)?.allFinal);
            } catch {
              // ignore
            }
            memLiveGoalsCache.set(date, kvGoals, allFinal ? 180_000 : 45_000, { allFinal });
            return new Response(kvGoals, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': allFinal
                  ? 'public, max-age=300, stale-while-revalidate=600'
                  : 'public, max-age=60, stale-while-revalidate=90',
                'X-PuckPulse-Cache': 'KV-HIT',
              },
            });
          }
        }

        try {
          const rawResult = await fetchLiveGoalScorers(date, fetcher);
          let result = rawResult;

          // Scope live goal scorers strictly to today's published Tim Hortons list when available in KV
          if (env?.PUCKPULSE_KV) {
            const pubBoardRaw = await env.PUCKPULSE_KV.get(publishedBoardKvKey(date));
            if (pubBoardRaw) {
              try {
                const pubBoard = JSON.parse(pubBoardRaw);
                if (pubBoard?.lists) {
                  result = filterScorersToBoardLists(rawResult, pubBoard.lists);
                }
              } catch {
                // ignore malformed KV entry
              }
            }
          }

          const bodyStr = JSON.stringify(result);
          const kvTtl = result.allFinal ? 600 : result.liveGames > 0 ? 120 : 180;
          memLiveGoalsCache.set(date, bodyStr, result.allFinal ? 180_000 : 45_000, {
            allFinal: result.allFinal,
          });

          const response = new Response(bodyStr, {
            status: 200,
            headers: {
              ...getSecurityHeaders(),
              'Cache-Control': result.allFinal
                ? 'public, max-age=300, stale-while-revalidate=600'
                : 'public, max-age=60, stale-while-revalidate=90',
              'X-PuckPulse-Cache': 'MISS',
            },
          });

          const bgTasks = [];
          if (cache) bgTasks.push(cache.put(cacheKey, response.clone()));
          if (env?.PUCKPULSE_KV) {
            bgTasks.push(
              env.PUCKPULSE_KV.put(liveGoalsKvKey(date), bodyStr, { expirationTtl: kvTtl })
            );
          }
          if (bgTasks.length > 0) {
            const allTasks = Promise.all(bgTasks);
            if (ctx?.waitUntil) ctx.waitUntil(allTasks);
            else await allTasks;
          }
          return response;
        } catch (err) {
          console.error(
            JSON.stringify({
              level: 'error',
              event: 'live_goals_failed',
              date,
              message: err?.message || 'Unknown error',
            })
          );
          return jsonResponse(
            { error: 'Unable to check live scores right now.', date },
            502,
            { 'Cache-Control': 'no-store' }
          );
        }
      }

      // ---- Public Board Endpoint (Published KV Lists -> Edge Cache -> Live Fallback) ----
      if (path === '/api/board' && method === 'GET') {
        const rawDate = url.searchParams.get('date');
        if (rawDate && !isValidIsoDate(rawDate)) {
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

        const memBoardKey = `${date}:${listMode}`;
        const memBoard = memBoardCache.get(memBoardKey);
        if (memBoard) {
          return new Response(memBoard.value, {
            status: 200,
            headers: {
              ...getSecurityHeaders(),
              'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
              'X-PuckPulse-Cache': memBoard.meta || 'MEM-HIT',
            },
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

        // 2. Check KV precomputed published board first, then general KV board cache
        if (env?.PUCKPULSE_KV) {
          const pubBoard = await env.PUCKPULSE_KV.get(publishedBoardKvKey(date));
          if (pubBoard) {
            memBoardCache.set(memBoardKey, pubBoard, Math.min(90_000, ttl * 1000), 'KV-PUBLISHED');
            const resp = new Response(pubBoard, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
                'X-PuckPulse-Cache': 'KV-PUBLISHED',
              },
            });
            if (cache) {
              const p = cache.put(cacheKey, resp.clone());
              if (ctx?.waitUntil) ctx.waitUntil(p);
              else await p;
            }
            return resp;
          }

          const autoBoard = await env.PUCKPULSE_KV.get(autoBoardKvKey(date, listMode));
          if (autoBoard) {
            memBoardCache.set(memBoardKey, autoBoard, Math.min(90_000, ttl * 1000), 'KV-AUTO');
            const resp = new Response(autoBoard, {
              status: 200,
              headers: {
                ...getSecurityHeaders(),
                'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
                'X-PuckPulse-Cache': 'KV-AUTO',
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
          const board = await buildBoardWithKvPriority({ date, listMode, env, fetcher });
          const bodyStr = JSON.stringify(board);
          const cacheTag = board.source === 'tims-published' ? 'KV-REBUILT' : 'MISS';
          memBoardCache.set(memBoardKey, bodyStr, Math.min(90_000, ttl * 1000), cacheTag);

          const response = new Response(bodyStr, {
            status: 200,
            headers: {
              ...getSecurityHeaders(),
              'Cache-Control': `public, max-age=${Math.min(180, ttl)}, stale-while-revalidate=${ttl}`,
              'X-PuckPulse-Cache': cacheTag,
            },
          });

          const bgTasks = [];
          if (cache) {
            bgTasks.push(cache.put(cacheKey, response.clone()));
          }
          if (env?.PUCKPULSE_KV) {
            const kvKey =
              board.source === 'tims-published'
                ? publishedBoardKvKey(date)
                : autoBoardKvKey(date, listMode);
            bgTasks.push(env.PUCKPULSE_KV.put(kvKey, bodyStr, { expirationTtl: ttl }));
          }
          if (bgTasks.length > 0) {
            const allTasks = Promise.all(bgTasks);
            if (ctx?.waitUntil) ctx.waitUntil(allTasks);
            else await allTasks;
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
                'Unable to reach live NHL feeds right now. Try refreshing in a moment.',
              date,
            },
            502,
            { 'Cache-Control': 'no-store' }
          );
        }
      }

      // ---- Public Ad-Hoc Custom Board (Personal, non-persisted) ----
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
            kv: env?.PUCKPULSE_KV || null,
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
    // (Workers Assets automatically resolves /admin -> public/admin.html cleanly without redirect loops)
    const isWorkersDevHost = url.hostname.endsWith('.workers.dev');
    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      let assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status === 404 && method === 'GET') {
        const notFoundUrl = new URL('/404.html', url.origin);
        const notFoundAsset = await env.ASSETS.fetch(new Request(notFoundUrl.toString()));
        if (notFoundAsset.ok) {
          assetRes = new Response(notFoundAsset.body, {
            status: 404,
            headers: notFoundAsset.headers,
          });
        }
      }
      const secured = withSecurityHeaders(assetRes);
      if (
        isWorkersDevHost ||
        path === '/admin' ||
        path === '/admin/' ||
        path === '/admin.html'
      ) {
        secured.headers.set('X-Robots-Tag', 'noindex, nofollow');
      }
      return secured;
    }

    return new Response(
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Page Not Found | PuckPulse</title></head><body><h1>404 — Page Not Found</h1><p><a href="/">Back to Today’s Picks</a></p></body></html>',
      {
        status: 404,
        headers: {
          ...getSecurityHeaders('text/html; charset=utf-8'),
          'X-Robots-Tag': 'noindex, nofollow',
        },
      }
    );
  }

  async function handleScheduled(_event, env = {}, ctx = null) {
    const date = getHockeyDayET();
    const listMode = String(env?.LIST_PROVIDER || 'auto');
    const ttl = Number(env?.BOARD_CACHE_TTL_SECONDS) || 900;

    const task = (async () => {
      try {
        // Incrementally keep all 32 NHL team rosters warm in KV (10 teams/tick -> 0 subrequests during user/admin requests)
        if (env?.PUCKPULSE_KV) {
          await warmRosterCache({
            kv: env.PUCKPULSE_KV,
            teams: ALL_NHL_TEAMS,
            maxFetch: 10,
            fetcher,
          });
        }

        const board = await buildBoardWithKvPriority({ date, listMode, env, fetcher });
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

        if (env?.PUCKPULSE_KV) {
          const kvKey =
            board.source === 'tims-published'
              ? publishedBoardKvKey(date)
              : autoBoardKvKey(date, listMode);
          await env.PUCKPULSE_KV.put(kvKey, bodyStr, {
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
