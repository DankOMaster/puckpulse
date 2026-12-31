import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerHandler } from '../worker/index.js';
import { extractTimsListsFromResponse } from '../src/providers/tims-sync.js';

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

function createMockTimsFetcher({ timsStatus = 200 } = {}) {
  return async (url, init) => {
    const u = String(url);

    if (u === 'https://tims.example.com/api/hockey-challenge/picks') {
      assert.equal(init?.headers?.Authorization, 'Bearer secret-throwaway-token');
      if (timsStatus !== 200) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: timsStatus });
      }
      return new Response(
        JSON.stringify({
          data: {
            hockeyChallenge: {
              groups: [
                {
                  groupNumber: 1,
                  players: [{ firstName: 'Connor', lastName: 'McDavid', team: 'EDM' }],
                },
                {
                  groupNumber: 2,
                  players: [{ firstName: 'Leon', lastName: 'Draisaitl', team: 'EDM' }],
                },
                {
                  groupNumber: 3,
                  players: [{ firstName: 'Zach', lastName: 'Hyman', team: 'EDM' }],
                },
              ],
            },
          },
        }),
        { status: 200 }
      );
    }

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

test('Worker health endpoint returns 200 with strict security headers and no admin routes', async () => {
  const worker = createWorkerHandler();
  const res = await worker.fetch(new Request('https://puckpulse.app/api/health'), {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.ok(res.headers.get('Content-Security-Policy').includes("font-src 'self'"));

  const adminGone = await worker.fetch(new Request('https://puckpulse.app/api/admin/status'), {});
  assert.equal(adminGone.status, 404);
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

test('extractTimsListsFromResponse handles GraphQL nested groups and flat tagged arrays', () => {
  const graphql = extractTimsListsFromResponse({
    data: {
      dailyChallenge: {
        sets: [
          { setNumber: 1, options: [{ fullName: 'Auston Matthews', teamCode: 'TOR' }] },
          { setNumber: 2, options: [{ fullName: 'William Nylander', teamCode: 'TOR' }] },
          { setNumber: 3, options: [{ fullName: 'Matthew Knies', teamCode: 'TOR' }] },
        ],
      },
    },
  });
  assert.equal(graphql[1][0].name, 'Auston Matthews');
  assert.equal(graphql[2][0].name, 'William Nylander');
  assert.equal(graphql[3][0].name, 'Matthew Knies');

  const flat = extractTimsListsFromResponse({
    players: [
      { playerName: 'Player One', team: 'EDM', tier: 1 },
      { playerName: 'Player Two', team: 'CGY', tier: 2 },
      { playerName: 'Player Three', team: 'VAN', tier: 3 },
    ],
  });
  assert.equal(flat[1][0].name, 'Player One');
  assert.equal(flat[2][0].name, 'Player Two');
  assert.equal(flat[3][0].name, 'Player Three');
});

test('Cron Option 2 sync populates KV, serves tims-synced to all users, and survives mid-day 401 token expiry', async () => {
  const kv = createMockKv();
  const env = {
    PUCKPULSE_KV: kv,
    TIMS_FEED_URL: 'https://tims.example.com/api/hockey-challenge/picks',
    TIMS_AUTH_HEADER: 'Bearer secret-throwaway-token',
  };

  // Run 1: Successful Cron sync writes synced lists & board into KV
  const workerOk = createWorkerHandler({
    fetcher: createMockTimsFetcher({ timsStatus: 200 }),
    getCache: () => null,
  });
  await workerOk.scheduled({}, env, null);

  const health1 = await (await workerOk.fetch(new Request('https://puckpulse.app/api/health'), env)).json();
  assert.equal(health1.timsSyncConfigured, true);
  assert.equal(health1.syncStatus.status, 'ok');
  assert.deepEqual(health1.syncStatus.counts, [1, 1, 1]);

  const boardRes = await workerOk.fetch(new Request('https://puckpulse.app/api/board?date=2026-12-31'), env);
  assert.equal(boardRes.status, 200);
  const board = await boardRes.json();
  assert.equal(board.source, 'tims-synced');
  assert.equal(board.lists[1][0].name, 'Connor McDavid');

  // Run 2: Suppose token expires (HTTP 401) mid-day -> status flags error cleanly (no secret leaked),
  // AND visitors STILL receive today's last good synced lists from KV!
  const workerExpired = createWorkerHandler({
    fetcher: createMockTimsFetcher({ timsStatus: 401 }),
    getCache: () => null,
  });
  await workerExpired.scheduled({}, env, null);

  const health2 = await (await workerExpired.fetch(new Request('https://puckpulse.app/api/health'), env)).json();
  assert.equal(health2.syncStatus.status, 'error');
  assert.ok(health2.syncStatus.error.includes('401'));
  assert.ok(!JSON.stringify(health2).includes('secret-throwaway-token'));

  const resilientBoard = await (
    await workerExpired.fetch(new Request('https://puckpulse.app/api/board?date=2026-12-31'), env)
  ).json();
  assert.equal(resilientBoard.source, 'tims-synced');
  assert.equal(resilientBoard.lists[1][0].name, 'Connor McDavid');
});
