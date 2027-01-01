import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler, verifyAdminSecret } from '../worker/index.js';

function createMockKv() {
  const store = new Map();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, String(value));
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function createMockUpstreamFetcher() {
  return async (url) => {
    const u = String(url);
    if (u.includes('/schedule/')) {
      return new Response(
        JSON.stringify({
          gameWeek: [
            {
              date: '2026-12-31',
              games: [
                {
                  id: 1,
                  startTimeUTC: '2027-01-01T00:00:00Z',
                  gameState: 'FUT',
                  homeTeam: { abbrev: 'EDM' },
                  awayTeam: { abbrev: 'TOR' },
                },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('/standings/now')) {
      return new Response(
        JSON.stringify({
          standings: [
            { teamAbbrev: { default: 'EDM' }, gamesPlayed: 30, goalAgainst: 90, goalFor: 105 },
            { teamAbbrev: { default: 'TOR' }, gamesPlayed: 30, goalAgainst: 96, goalFor: 100 },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('espn.com')) {
      return new Response(JSON.stringify({ injuries: [] }), { status: 200 });
    }
    if (u.includes('/roster/EDM/')) {
      return new Response(
        JSON.stringify({
          forwards: [
            { id: 8478402, firstName: { default: 'Connor' }, lastName: { default: 'McDavid' }, positionCode: 'C' },
            { id: 8477934, firstName: { default: 'Leon' }, lastName: { default: 'Draisaitl' }, positionCode: 'C' },
            { id: 8475786, firstName: { default: 'Zach' }, lastName: { default: 'Hyman' }, positionCode: 'L' },
          ],
          defensemen: [],
        }),
        { status: 200 }
      );
    }
    if (u.includes('/roster/TOR/')) {
      return new Response(JSON.stringify({ forwards: [], defensemen: [] }), { status: 200 });
    }
    if (u.includes('/player/')) {
      return new Response(
        JSON.stringify({
          seasonId: 20262027,
          gameLog: Array.from({ length: 12 }, (_, i) => ({
            gameDate: `2026-12-${String(i + 18).padStart(2, '0')}`,
            opponentAbbrev: 'TOR',
            homeRoadFlag: 'H',
            goals: i % 2 === 0 ? 1 : 0,
            shots: 4,
            toi: '20:30',
          })),
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({}), { status: 404 });
  };
}

test('Worker health endpoint returns 200 with strict security headers', async () => {
  const worker = createWorkerHandler();
  const res = await worker.fetch(new Request('https://puckpulse.app/api/health'), {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.ok(res.headers.get('Content-Security-Policy').includes("font-src 'self'"));
  const json = await res.json();
  assert.equal(json.status, 'ok');
  assert.equal(json.service, 'puckpulse');
});

test('Worker validates date and player ID inputs strictly', async () => {
  const worker = createWorkerHandler();
  const badDate = await worker.fetch(
    new Request('https://puckpulse.app/api/board?date=not-a-date'),
    {}
  );
  assert.equal(badDate.status, 400);

  const badPlayer = await worker.fetch(
    new Request('https://puckpulse.app/api/player/abc;DROP'),
    {}
  );
  assert.equal(badPlayer.status, 400);

  const emptyPost = await worker.fetch(
    new Request('https://puckpulse.app/api/custom-board', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ list1: '', list2: '', list3: '' }),
    }),
    {}
  );
  assert.equal(emptyPost.status, 400);
});

test('Worker enforces per-IP rate limiting and returns 429 with Retry-After', async () => {
  const worker = createWorkerHandler({
    getRateLimit: { maxRequests: 2, windowMs: 60_000 },
  });

  const req = () =>
    new Request('https://puckpulse.app/api/health', {
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
    });

  assert.equal((await worker.fetch(req(), {})).status, 200);
  assert.equal((await worker.fetch(req(), {})).status, 200);
  const blocked = await worker.fetch(req(), {});
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('Retry-After')) >= 1);
});

test('Worker sample preview mode computes a complete 3-list board with zero network calls', async () => {
  const worker = createWorkerHandler({
    fetcher: async () => {
      throw new Error('Should not hit network in sample preview');
    },
  });

  const res = await worker.fetch(
    new Request('https://puckpulse.app/api/board?preview=sample'),
    {}
  );
  assert.equal(res.status, 200);
  const board = await res.json();
  assert.equal(board.source, 'sample-preview');
  assert.ok(board.lists[1].length >= 3);
  assert.ok(board.recommendedTicket[1].injury.severity === 'HEALTHY');
});

test('Admin secret comparison is strict and admin publish persists official lists in KV for all users', async () => {
  assert.equal(await verifyAdminSecret('my-secret-pass', 'my-secret-pass'), true);
  assert.equal(await verifyAdminSecret('wrong-pass', 'my-secret-pass'), false);
  assert.equal(await verifyAdminSecret('', 'my-secret-pass'), false);

  const kv = createMockKv();
  const worker = createWorkerHandler({
    fetcher: createMockUpstreamFetcher(),
    getCache: () => null,
  });

  const env = {
    ADMIN_PASSWORD: 'test-admin-secret-2026',
    PUCKPULSE_KV: kv,
    AI: {
      async run() {
        return { response: '1. Connor McDavid\n- Leon Draisaitl\nZach Hyman' };
      },
    },
  };

  // Unconfigured secret -> 503
  const noSecret = await worker.fetch(
    new Request('https://puckpulse.app/api/admin/status'),
    { PUCKPULSE_KV: kv }
  );
  assert.equal(noSecret.status, 503);

  // Wrong password -> 401
  const badAuth = await worker.fetch(
    new Request('https://puckpulse.app/api/admin/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Password': 'nope' },
      body: JSON.stringify({ list1: 'Connor McDavid' }),
    }),
    env
  );
  assert.equal(badAuth.status, 401);

  // Screenshot OCR endpoint parses AI lines & rejects invalid MIME
  const badImg = await worker.fetch(
    new Request('https://puckpulse.app/api/admin/parse-screenshot', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Password': 'test-admin-secret-2026',
      },
      body: JSON.stringify({ image: 'data:text/plain;base64,SGVsbG8=' }),
    }),
    env
  );
  assert.equal(badImg.status, 400);

  const goodImg = await worker.fetch(
    new Request('https://puckpulse.app/api/admin/parse-screenshot', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Password': 'test-admin-secret-2026',
      },
      body: JSON.stringify({ image: 'data:image/png;base64,iVBORw0KGgo=' }),
    }),
    env
  );
  assert.equal(goodImg.status, 200);
  const ocrJson = await goodImg.json();
  assert.deepEqual(ocrJson.players, ['Connor McDavid', 'Leon Draisaitl', 'Zach Hyman']);

  // Publish official lists -> stored in KV and served to ALL public visitors on /api/board
  const pubRes = await worker.fetch(
    new Request('https://puckpulse.app/api/admin/publish', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Password': 'test-admin-secret-2026',
      },
      body: JSON.stringify({
        date: '2026-12-31',
        list1: 'Connor McDavid',
        list2: 'Leon Draisaitl',
        list3: 'Zach Hyman',
      }),
    }),
    env
  );
  assert.equal(pubRes.status, 200);
  const pubJson = await pubRes.json();
  assert.equal(pubJson.ok, true);
  assert.equal(pubJson.unmatched.length, 0);
  assert.equal(pubJson.recommended[1], 'Connor McDavid');

  const publicBoardRes = await worker.fetch(
    new Request('https://puckpulse.app/api/board?date=2026-12-31'),
    env
  );
  assert.equal(publicBoardRes.status, 200);
  assert.equal(publicBoardRes.headers.get('X-PuckPulse-Cache'), 'KV-PUBLISHED');
  const publicBoard = await publicBoardRes.json();
  assert.equal(publicBoard.source, 'tims-published');
  assert.equal(publicBoard.lists[1][0].name, 'Connor McDavid');

  // Clear published lists -> deletes published KV entries (roster cache may remain warm)
  const delRes = await worker.fetch(
    new Request('https://puckpulse.app/api/admin/publish?date=2026-12-31', {
      method: 'DELETE',
      headers: { 'X-Admin-Password': 'test-admin-secret-2026' },
    }),
    env
  );
  assert.equal(delRes.status, 200);
  assert.equal(kv.store.has('published-lists:2026-12-31'), false);
  assert.equal(kv.store.has('board:2026-12-31:published'), false);
});

test('Worker caches auto boards, live goals, and all NHL rosters in KV and serves friendly 404 HTML', async () => {
  const kv = createMockKv();
  let upstreamCalls = 0;
  const baseFetcher = createMockUpstreamFetcher();
  const countingFetcher = async (url) => {
    upstreamCalls++;
    return baseFetcher(url);
  };

  const worker = createWorkerHandler({
    fetcher: countingFetcher,
    getCache: () => null,
  });

  const env = { PUCKPULSE_KV: kv };

  // First auto board request populates KV
  const res1 = await worker.fetch(
    new Request('https://getpuckpulse.pages.dev/api/board?date=2026-12-31'),
    env
  );
  assert.equal(res1.status, 200);
  const callsAfterFirst = upstreamCalls;
  assert.ok(callsAfterFirst > 0);
  assert.equal(kv.store.has('board:2026-12-31:auto:auto'), true);

  // Fresh Worker instance (cold isolate memory) should serve straight from KV with 0 upstream calls
  const coldWorker = createWorkerHandler({
    fetcher: countingFetcher,
    getCache: () => null,
  });
  const res2 = await coldWorker.fetch(
    new Request('https://getpuckpulse.pages.dev/api/board?date=2026-12-31'),
    env
  );
  assert.equal(res2.status, 200);
  assert.equal(res2.headers.get('X-PuckPulse-Cache'), 'KV-AUTO');
  assert.equal(upstreamCalls, callsAfterFirst);

  // Friendly HTML 404 on unknown non-API route and noindex header on *.workers.dev
  const notFound = await worker.fetch(
    new Request('https://puckpulse.example.workers.dev/does-not-exist'),
    {
      ASSETS: {
        async fetch(req) {
          if (new URL(req.url).pathname === '/404.html') {
            return new Response('<html><body><h1>Page Not Found</h1></body></html>', {
              status: 200,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            });
          }
          return new Response('Not found', { status: 404 });
        },
      },
    }
  );
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get('X-Robots-Tag'), 'noindex, nofollow');
  const html = await notFound.text();
  assert.ok(html.includes('Page Not Found'));
});

test('Pages Function API proxy forwards requests to PUCKPULSE_WORKER service binding', async () => {
  const { onRequest } = await import('../functions/api/[[path]].js');
  const res = await onRequest({
    request: new Request('https://getpuckpulse.pages.dev/api/health'),
    env: {
      PUCKPULSE_WORKER: {
        async fetch(req) {
          return new Response(JSON.stringify({ proxied: new URL(req.url).pathname }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
    },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { proxied: '/api/health' });

  const unconfigured = await onRequest({
    request: new Request('https://getpuckpulse.pages.dev/api/health'),
    env: {},
  });
  assert.equal(unconfigured.status, 503);
});

test('Worker /api/live-goals extracts real scorers and ignores shootout goals', async () => {
  const worker = createWorkerHandler({
    getCache: () => null,
    fetcher: async (url) => {
      if (String(url).includes('/score/2026-12-31')) {
        return new Response(
          JSON.stringify({
            currentDate: '2026-12-31',
            games: [
              {
                id: 1,
                gameState: 'LIVE',
                goals: [
                  {
                    playerId: 8478402,
                    firstName: { default: 'Connor' },
                    lastName: { default: 'McDavid' },
                    teamAbbrev: 'EDM',
                    periodDescriptor: { periodType: 'REG' },
                  },
                  {
                    playerId: 8478402,
                    firstName: { default: 'Connor' },
                    lastName: { default: 'McDavid' },
                    teamAbbrev: 'EDM',
                    periodDescriptor: { periodType: 'OT' },
                  },
                  {
                    playerId: 8479318,
                    firstName: { default: 'Auston' },
                    lastName: { default: 'Matthews' },
                    teamAbbrev: 'TOR',
                    periodDescriptor: { periodType: 'SO' },
                  },
                ],
              },
              {
                id: 2,
                gameState: 'OFF',
                goals: [],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    },
  });

  const badDate = await worker.fetch(
    new Request('https://puckpulse.app/api/live-goals?date=2026-02-31'),
    {}
  );
  assert.equal(badDate.status, 400);

  // When a Tim Hortons board is published in KV, /api/live-goals ONLY returns scorers on that list
  const kv = createMockKv();
  await kv.put(
    'board:2026-12-31:published',
    JSON.stringify({
      date: '2026-12-31',
      source: 'tims-published',
      lists: {
        1: [{ id: 8478402, playerId: 8478402, name: 'Connor McDavid', team: 'EDM' }],
        2: [],
        3: [],
      },
    })
  );

  const scopedWorker = createWorkerHandler({
    getCache: () => null,
    fetcher: async (url) => {
      if (String(url).includes('/score/2026-12-31')) {
        return new Response(
          JSON.stringify({
            currentDate: '2026-12-31',
            games: [
              {
                id: 1,
                gameState: 'LIVE',
                goals: [
                  {
                    playerId: 8478402,
                    firstName: { default: 'Connor' },
                    lastName: { default: 'McDavid' },
                    teamAbbrev: 'EDM',
                    periodDescriptor: { periodType: 'REG' },
                  },
                  {
                    playerId: 8471675,
                    firstName: { default: 'Sidney' },
                    lastName: { default: 'Crosby' },
                    teamAbbrev: 'PIT',
                    periodDescriptor: { periodType: 'REG' },
                  },
                ],
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    },
  });

  const scopedRes = await scopedWorker.fetch(
    new Request('https://puckpulse.app/api/live-goals?date=2026-12-31'),
    { PUCKPULSE_KV: kv }
  );
  assert.equal(scopedRes.status, 200);
  const scopedData = await scopedRes.json();
  assert.equal(scopedData.scopedToTimsList, true);
  assert.equal(scopedData.scorersById['8478402'], 1);
  assert.equal(scopedData.scorersById['8471675'], undefined);

  const res = await worker.fetch(
    new Request('https://puckpulse.app/api/live-goals?date=2026-12-31'),
    {}
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.totalGames, 2);
  assert.equal(data.liveGames, 1);
  assert.equal(data.finalGames, 1);
  assert.equal(data.allFinal, false);
  assert.equal(data.scorersById['8478402'], 2);
  assert.equal(data.scorersByName['EDM:connor mcdavid'], 2);
  assert.equal(data.scorersById['8479318'], undefined);
});
