import { runWalkForwardBacktest } from '../src/engine/backtest.js';
import {
  fetchPlayerGameLog,
  fetchTeamRoster,
  fetchTeamGaaMap,
  mapWithConcurrency,
} from '../src/providers/nhl.js';

function buildSyntheticPlayerLogs() {
  let seed = 20261231;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const profiles = [
    { id: 'repeater-1', base: 0.24, repeatBoost: 0.34, droughtBoost: 0.0, hatTrickRate: 0.05 },
    { id: 'repeater-2', base: 0.26, repeatBoost: 0.30, droughtBoost: 0.0, hatTrickRate: 0.06 },
    { id: 'bounceback-1', base: 0.25, repeatBoost: -0.08, droughtBoost: 0.24, hatTrickRate: 0.05 },
    { id: 'hattrick-skewed', base: 0.22, repeatBoost: -0.05, droughtBoost: 0.0, hatTrickRate: 0.55 },
    { id: 'steady-1', base: 0.34, repeatBoost: 0.04, droughtBoost: 0.05, hatTrickRate: 0.08 },
    { id: 'home-specialist', base: 0.20, repeatBoost: 0.05, droughtBoost: 0.04, hatTrickRate: 0.05, homeBoost: 0.22 },
  ];

  const playerLogsById = {};
  const startTs = Date.parse('2026-10-10T00:00:00Z');

  for (const prof of profiles) {
    const logs = [];
    let prevScored = false;
    let drought = 0;

    for (let g = 0; g < 180; g++) {
      const gameDate = new Date(startTs + g * 2 * 86400000).toISOString().slice(0, 10);
      const homeAway = g % 2 === 0 ? 'HOME' : 'AWAY';
      let p = prof.base;
      if (prevScored) p += prof.repeatBoost;
      if (drought >= 2) p += prof.droughtBoost;
      if (prof.homeBoost && homeAway === 'HOME') p += prof.homeBoost;
      p = Math.max(0.05, Math.min(0.8, p));

      const scored = rand() < p;
      const goals = scored ? (rand() < prof.hatTrickRate ? 3 : 1) : 0;
      const shots = Math.max(1, Math.round(2.5 + p * 4 + (rand() - 0.5) * 2));

      logs.push({
        gameDate,
        season: '20262027',
        opponent: 'OPP',
        homeAway,
        goals,
        shots,
        toiSeconds: 1080 + Math.round(p * 300),
      });

      if (scored) {
        prevScored = true;
        drought = 0;
      } else {
        prevScored = false;
        drought++;
      }
    }
    playerLogsById[prof.id] = logs;
  }

  return playerLogsById;
}

async function main() {
  const isLive = process.argv.includes('--live');

  if (!isLive) {
    const report = runWalkForwardBacktest({
      playerLogsById: buildSyntheticPlayerLogs(),
      minPriorGames: 12,
      minCandidatesPerSlate: 4,
    });
    console.log(JSON.stringify({ mode: 'synthetic', ...report }, null, 2));
    return;
  }

  console.log('Fetching live NHL regular-season game logs across 12 teams for tiered Tims backtest...');
  const sampleTeams = ['EDM', 'TOR', 'COL', 'FLA', 'DAL', 'NYR', 'TBL', 'WPG', 'CAR', 'VAN', 'BOS', 'NJD'];
  const [rosters, gaaData] = await Promise.all([
    mapWithConcurrency(sampleTeams, 4, (t) => fetchTeamRoster(t)),
    fetchTeamGaaMap(),
  ]);

  const forwards = rosters
    .flat()
    .filter((p) => p.position === 'F')
    .slice(0, 96);

  const playerEntries = [];
  await mapWithConcurrency(forwards, 8, async (p) => {
    try {
      const { gameLog } = await fetchPlayerGameLog(p.playerId);
      if (gameLog.length >= 16) {
        const totalGoals = gameLog.reduce((s, g) => s + g.goals, 0);
        const gpg = totalGoals / gameLog.length;
        playerEntries.push({ id: String(p.playerId), gpg, gameLog });
      }
    } catch {
      // skip
    }
  });

  // Split players into 3 Tim Hortons-like scoring tiers (Tier 1 stars, Tier 2 secondary, Tier 3 depth)
  playerEntries.sort((a, b) => b.gpg - a.gpg);
  const third = Math.floor(playerEntries.length / 3);
  const tiers = {
    tier1_stars: Object.fromEntries(playerEntries.slice(0, third).map((e) => [e.id, e.gameLog])),
    tier2_secondary: Object.fromEntries(playerEntries.slice(third, third * 2).map((e) => [e.id, e.gameLog])),
    tier3_depth: Object.fromEntries(playerEntries.slice(third * 2).map((e) => [e.id, e.gameLog])),
  };

  const results = {};
  for (const [tierName, pool] of Object.entries(tiers)) {
    results[tierName] = runWalkForwardBacktest({
      playerLogsById: pool,
      opponentGaaMap: gaaData.teamGaa,
      leagueAvgGaa: gaaData.leagueAvgGaa,
      minPriorGames: 12,
      minCandidatesPerSlate: 6,
    });
  }

  console.log(JSON.stringify({ mode: 'live-nhl-tiered', playersAnalyzed: playerEntries.length, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
