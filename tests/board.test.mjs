import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDailyBoard } from '../src/service/board.js';
import { parseCommunityPicksPayload, parseManualListInput } from '../src/providers/tims-lists.js';
import { parseEspnInjuriesPayload } from '../src/providers/injuries.js';

function createMockFetcher() {
  return async (url) => {
    const u = String(url);

    if (u.includes('/schedule/')) {
      return new Response(
        JSON.stringify({
          gameWeek: [
            {
              date: '2026-12-30',
              games: [
                {
                  id: 2026020499,
                  homeTeam: { abbrev: 'TOR' },
                  awayTeam: { abbrev: 'MTL' },
                },
              ],
            },
            {
              date: '2026-12-31',
              games: [
                {
                  id: 2026020501,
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
            { teamAbbrev: { default: 'EDM' }, gamesPlayed: 35, goalAgainst: 112, goalFor: 120 },
            { teamAbbrev: { default: 'TOR' }, gamesPlayed: 35, goalAgainst: 126, goalFor: 110 },
          ],
        }),
        { status: 200 }
      );
    }

    if (u.includes('espn.com') && u.includes('/injuries')) {
      return new Response(
        JSON.stringify({
          injuries: [
            {
              displayName: 'Toronto Maple Leafs',
              injuries: [
                {
                  status: 'Out',
                  shortComment: 'Upper-body injury, placed on IR',
                  athlete: {
                    displayName: 'Auston Matthews',
                    team: { abbreviation: 'TOR' },
                  },
                },
              ],
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (u.includes('api.hockeychallengehelper.com/api/picks')) {
      return new Response(
        JSON.stringify({
          list1: [
            { playerId: 8478402, name: 'Connor McDavid', team: 'EDM', pos: 'F', evLine: 'F1', ppLine: 'PP1' },
            { playerId: 8479318, name: 'Auston Matthews', team: 'TOR', pos: 'F', evLine: 'F1', ppLine: 'PP1' },
          ],
          list2: [
            { playerId: 8477934, name: 'Leon Draisaitl', team: 'EDM', pos: 'F', evLine: 'F2', ppLine: 'PP1' },
          ],
          list3: [
            { playerId: 8475786, name: 'Zach Hyman', team: 'EDM', pos: 'F', evLine: 'F1', ppLine: 'PP1' },
          ],
        }),
        { status: 200 }
      );
    }

    if (u.includes('/player/8478402/game-log/')) {
      return new Response(
        JSON.stringify({
          seasonId: 20262027,
          gameLog: Array.from({ length: 16 }, (_, i) => ({
            gameDate: `2026-12-${String(i + 14).padStart(2, '0')}`,
            opponentAbbrev: 'CGY',
            homeRoadFlag: i % 2 === 0 ? 'H' : 'R',
            goals: i % 3 === 0 || i === 15 ? 1 : 0,
            shots: 4,
            toi: '21:30',
          })),
        }),
        { status: 200 }
      );
    }

    if (u.includes('/player/')) {
      return new Response(
        JSON.stringify({
          seasonId: 20262027,
          gameLog: Array.from({ length: 16 }, (_, i) => ({
            gameDate: `2026-12-${String(i + 14).padStart(2, '0')}`,
            opponentAbbrev: 'MTL',
            homeRoadFlag: 'H',
            goals: i % 2 === 0 ? 1 : 0,
            shots: 3,
            toi: '19:00',
          })),
        }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({}), { status: 404 });
  };
}

test('buildDailyBoard excludes OUT injured stars from top recommendation and emits warning', async () => {
  const board = await buildDailyBoard({
    date: '2026-12-31',
    fetcher: createMockFetcher(),
  });

  assert.equal(board.noGamesToday, false);
  assert.equal(board.source, 'tims-live-feed');
  assert.equal(board.lists[1].length, 2);

  // Matthews is OUT on ESPN injuries -> must rank below healthy McDavid with 0% winProb
  assert.equal(board.lists[1][0].name, 'Connor McDavid');
  assert.equal(board.lists[1][0].patterns.isOppBackToBack, true);
  assert.equal(board.lists[1][1].name, 'Auston Matthews');
  assert.equal(board.lists[1][1].injury.severity, 'OUT');
  assert.equal(board.lists[1][1].winProbability, 0);
  assert.equal(board.recommendedTicket[1].name, 'Connor McDavid');
  assert.equal(board.warnings.length, 1);
  assert.equal(board.warnings[0].name, 'Auston Matthews');
});

test('parseCommunityPicksPayload supports multiple community JSON structures', () => {
  const flat = parseCommunityPicksPayload([
    { name: 'Player A', team: 'EDM', pickNumber: 1 },
    { name: 'Player B', team: 'TOR', pickNumber: 2 },
    { name: 'Player C', team: 'VAN', pickNumber: 3 },
  ]);
  assert.equal(flat[1][0].name, 'Player A');
  assert.equal(flat[2][0].name, 'Player B');
  assert.equal(flat[3][0].name, 'Player C');

  const manual = parseManualListInput({
    list1: 'Connor McDavid (EDM)\nWilliam Nylander - TOR',
    list2: 'Leon Draisaitl',
    list3: 'Zach Hyman',
  });
  assert.equal(manual[1].length, 2);
  assert.equal(manual[1][0].team, 'EDM');
  assert.equal(manual[1][1].team, 'TOR');
});

test('parseEspnInjuriesPayload matches abbreviated names cleanly', () => {
  const idx = parseEspnInjuriesPayload({
    injuries: [
      {
        displayName: 'Tampa Bay Lightning',
        injuries: [
          {
            status: 'Day-To-Day',
            shortComment: 'Head',
            athlete: { displayName: 'Jake Guentzel', team: { abbreviation: 'TB' } },
          },
        ],
      },
    ],
  });

  const hit = idx.lookup('J. Guentzel', 'TBL');
  assert.ok(hit);
  assert.equal(hit.severity, 'DTD');
  assert.equal(hit.team, 'TBL');
});

test('parseEspnInjuriesPayload never leaks injuries across teams for same-name players', () => {
  const idx = parseEspnInjuriesPayload({
    injuries: [
      {
        displayName: 'New York Islanders',
        injuries: [
          {
            status: 'Out',
            shortComment: 'Lower body',
            athlete: { displayName: 'Sebastian Aho', team: { abbreviation: 'NYI' } },
          },
        ],
      },
    ],
  });

  // Sebastian Aho (NYI) is injured, Sebastian Aho (CAR) must NOT be flagged!
  assert.equal(idx.lookup('Sebastian Aho', 'NYI')?.severity, 'OUT');
  assert.equal(idx.lookup('Sebastian Aho', 'CAR'), null);
});
