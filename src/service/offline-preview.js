import { analyzePlayerPatterns } from '../engine/patterns.js';

/**
 * Clearly-labeled sample preview board used ONLY when ?preview=sample or
 * PUCKPULSE_OFFLINE_DEMO=1 is explicitly enabled (e.g. offline UI inspection).
 * Every number is computed honestly through the real Goal Pattern Engine from
 * deterministic game-log fixtures.
 */
function buildLog(goalsArr, shotsArr, homeAwayArr, startIso = '2026-11-28') {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  return goalsArr.map((goals, idx) => ({
    gameDate: new Date(start + idx * 2 * 86400000).toISOString().slice(0, 10),
    season: '20262027',
    opponent: ['MTL', 'OTT', 'CGY', 'BOS', 'DET', 'BUF', 'CHI', 'SJS'][idx % 8],
    homeAway: homeAwayArr ? homeAwayArr[idx] : idx % 2 === 0 ? 'HOME' : 'AWAY',
    goals,
    shots: shotsArr ? shotsArr[idx] : 3 + (goals > 0 ? 1 : 0),
    toiSeconds: 1080 + (idx % 4) * 45,
    isPriorSeason: false,
  }));
}

export function buildOfflinePreviewBoard(date = '2026-12-31') {
  const fixtures = {
    1: [
      {
        playerId: 8477934,
        name: 'Leon Draisaitl',
        team: 'EDM',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'SJS', homeAway: 'HOME', startTimeUTC: `${date}T02:00:00Z`, gameState: 'FUT', opponentGaa: 3.58 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog(
          [1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 1],
          [4, 5, 3, 2, 4, 4, 3, 3, 5, 4, 3, 4, 5, 5, 4, 6]
        ),
      },
      {
        playerId: 8478402,
        name: 'Connor McDavid',
        team: 'EDM',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'SJS', homeAway: 'HOME', startTimeUTC: `${date}T02:00:00Z`, gameState: 'FUT', opponentGaa: 3.58 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog(
          [3, 0, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 3, 0, 0, 0],
          [4, 3, 3, 2, 3, 4, 3, 2, 3, 4, 3, 2, 5, 3, 2, 3]
        ),
      },
      {
        playerId: 8479318,
        name: 'Auston Matthews',
        team: 'TOR',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'DET', homeAway: 'HOME', startTimeUTC: `${date}T00:00:00Z`, gameState: 'FUT', opponentGaa: 3.24 },
        injury: { severity: 'OUT', status: 'Injured Reserve', detail: 'Upper-body injury (Sample Fixture)', source: 'Sample Fixture' },
        log: buildLog([1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1]),
      },
      {
        playerId: 8477492,
        name: 'Nathan MacKinnon',
        team: 'COL',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'WPG', homeAway: 'AWAY', startTimeUTC: `${date}T01:00:00Z`, gameState: 'FUT', opponentGaa: 2.48 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog(
          [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0],
          [4, 5, 6, 4, 5, 5, 4, 5, 6, 4, 4, 5, 5, 6, 6, 5, 6]
        ),
      },
    ],
    2: [
      {
        playerId: 8480012,
        name: 'Elias Pettersson',
        team: 'VAN',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'ANA', homeAway: 'HOME', startTimeUTC: `${date}T03:00:00Z`, gameState: 'FUT', opponentGaa: 3.46 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog(
          [1, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1, 1, 0, 0, 0, 1],
          [2, 3, 2, 2, 2, 3, 3, 2, 2, 2, 3, 4, 4, 5, 5, 5]
        ),
      },
      {
        playerId: 8477404,
        name: 'Jake Guentzel',
        team: 'TBL',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'MTL', homeAway: 'AWAY', startTimeUTC: `${date}T00:00:00Z`, gameState: 'FUT', opponentGaa: 3.31 },
        injury: { severity: 'DTD', status: 'Day-To-Day', detail: 'Upper-body, game-time decision (Sample Fixture)', source: 'Sample Fixture' },
        log: buildLog([1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0]),
      },
      {
        playerId: 8475786,
        name: 'Zach Hyman',
        team: 'EDM',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'SJS', homeAway: 'HOME', startTimeUTC: `${date}T02:00:00Z`, gameState: 'FUT', opponentGaa: 3.58 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog(
          [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0],
          [3, 3, 4, 3, 3, 4, 3, 3, 4, 3, 3, 4, 4, 5, 5, 5]
        ),
      },
    ],
    3: [
      {
        playerId: 8481557,
        name: 'Matt Boldy',
        team: 'MIN',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'CHI', homeAway: 'HOME', startTimeUTC: `${date}T01:00:00Z`, gameState: 'FUT', opponentGaa: 3.51 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog(
          [0, 1, 1, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1],
          [3, 4, 4, 3, 2, 3, 4, 4, 3, 3, 4, 5, 4, 4, 5, 5]
        ),
      },
      {
        playerId: 8482116,
        name: 'Tim Stutzle',
        team: 'OTT',
        position: 'F',
        evLine: 'F1',
        ppLine: 'PP1',
        matchup: { opponent: 'BUF', homeAway: 'HOME', startTimeUTC: `${date}T00:30:00Z`, gameState: 'FUT', opponentGaa: 3.38 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog(
          [0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0],
          [2, 2, 3, 2, 2, 2, 3, 2, 2, 3, 3, 4, 4, 4, 5, 5]
        ),
      },
      {
        playerId: 8480069,
        name: 'Cale Makar',
        team: 'COL',
        position: 'D',
        evLine: 'D1',
        ppLine: 'PP1',
        matchup: { opponent: 'WPG', homeAway: 'AWAY', startTimeUTC: `${date}T01:00:00Z`, gameState: 'FUT', opponentGaa: 2.48 },
        injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Sample Fixture' },
        log: buildLog([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
      },
    ],
  };

  const lists = { 1: [], 2: [], 3: [] };
  const warnings = [];
  const recommendedTicket = { 1: null, 2: null, 3: null };

  for (const num of [1, 2, 3]) {
    const evaluated = fixtures[num].map((f) => {
      const analysis = analyzePlayerPatterns({
        gameLog: f.log,
        matchup: { ...f.matchup, gameDate: date },
        opponentGaa: f.matchup.opponentGaa,
        leagueAvgGaa: 3.05,
        injury: f.injury,
        evLine: f.evLine,
        ppLine: f.ppLine,
        todayDate: date,
      });

      const row = {
        id: f.playerId,
        playerId: f.playerId,
        listNumber: num,
        name: f.name,
        team: f.team,
        position: f.position,
        evLine: f.evLine,
        ppLine: f.ppLine,
        nhlUrl: `https://www.nhl.com/player/${f.playerId}`,
        matchup: f.matchup,
        ...analysis,
      };

      if (f.injury.severity !== 'HEALTHY') {
        warnings.push({
          listNumber: num,
          playerId: f.playerId,
          name: f.name,
          team: f.team,
          severity: f.injury.severity,
          status: f.injury.status,
          detail: f.injury.detail,
          source: f.injury.source,
        });
      }
      return row;
    });

    evaluated.sort((a, b) => {
      const aOut = a.injury.severity === 'OUT' ? 1 : 0;
      const bOut = b.injury.severity === 'OUT' ? 1 : 0;
      if (aOut !== bOut) return aOut - bOut;
      return b.winProbability - a.winProbability;
    });

    const byGpg = [...evaluated]
      .filter((p) => p.injury.severity !== 'OUT')
      .sort((a, b) => b.stats.goalsPerGame - a.stats.goalsPerGame);
    const gpgRankMap = new Map(byGpg.map((p, idx) => [p.id, idx + 1]));

    evaluated.forEach((p, idx) => {
      p.rank = idx + 1;
      p.naiveGpgRank = gpgRankMap.get(p.id) ?? null;
      p.rankGainVsGpg =
        p.naiveGpgRank !== null && p.injury.severity !== 'OUT'
          ? p.naiveGpgRank - p.rank
          : 0;
    });

    lists[num] = evaluated;
    recommendedTicket[num] =
      evaluated.find((p) => p.injury.severity === 'HEALTHY') || null;
  }

  return {
    date,
    generatedAt: new Date().toISOString(),
    buildMs: 2,
    noGamesToday: false,
    nextGameDate: null,
    source: 'sample-preview',
    sourceLabel: 'Sample Fixture Preview (computed live by Pattern Engine)',
    injuryFeedStatus: 'sample-preview',
    leagueAvgGaa: 3.05,
    games: [
      { gameId: 1, date, homeTeam: 'EDM', awayTeam: 'SJS', startTimeUTC: `${date}T02:00:00Z`, gameState: 'FUT' },
      { gameId: 2, date, homeTeam: 'TOR', awayTeam: 'DET', startTimeUTC: `${date}T00:00:00Z`, gameState: 'FUT' },
      { gameId: 3, date, homeTeam: 'WPG', awayTeam: 'COL', startTimeUTC: `${date}T01:00:00Z`, gameState: 'FUT' },
      { gameId: 4, date, homeTeam: 'VAN', awayTeam: 'ANA', startTimeUTC: `${date}T03:00:00Z`, gameState: 'FUT' },
      { gameId: 5, date, homeTeam: 'MIN', awayTeam: 'CHI', startTimeUTC: `${date}T01:00:00Z`, gameState: 'FUT' },
    ],
    warnings,
    recommendedTicket,
    lists,
  };
}
