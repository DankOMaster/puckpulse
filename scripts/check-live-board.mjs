import { buildDailyBoard } from '../src/service/board.js';

async function main() {
  // First inspect raw community picks shape to verify parser alignment
  try {
    const rawRes = await fetch('https://api.hockeychallengehelper.com/api/picks', {
      headers: { Accept: 'application/json', 'User-Agent': 'PuckPulse/1.0' },
    });
    const rawJson = await rawRes.json();
    console.log('RAW COMMUNITY PICKS STATUS:', rawRes.status);
    console.log('RAW KEYS:', Array.isArray(rawJson) ? `Array(${rawJson.length})` : Object.keys(rawJson));
    if (!Array.isArray(rawJson)) {
      for (const k of Object.keys(rawJson).slice(0, 5)) {
        const v = rawJson[k];
        console.log(`  key "${k}":`, Array.isArray(v) ? `Array(${v.length}) sample=${JSON.stringify(v[0])?.slice(0, 260)}` : typeof v);
      }
    } else if (rawJson[0]) {
      console.log('  item[0]:', JSON.stringify(rawJson[0]).slice(0, 300));
    }
  } catch (err) {
    console.log('RAW COMMUNITY FETCH ERROR:', err.message);
  }

  console.log('\n--- BUILDING FULL LIVE BOARD ---');
  const board = await buildDailyBoard();
  console.log(
    JSON.stringify(
      {
        date: board.date,
        source: board.source,
        sourceLabel: board.sourceLabel,
        injuryFeedStatus: board.injuryFeedStatus,
        gamesCount: board.games.length,
        buildMs: board.buildMs,
        warningsCount: board.warnings.length,
        warningsSample: board.warnings.slice(0, 5),
        counts: {
          1: board.lists[1].length,
          2: board.lists[2].length,
          3: board.lists[3].length,
        },
        recommended: {
          1: board.recommendedTicket[1] && {
            name: board.recommendedTicket[1].name,
            team: board.recommendedTicket[1].team,
            winProb: board.recommendedTicket[1].winProbability,
            gpg: board.recommendedTicket[1].stats.goalsPerGame,
            goalGameRate: board.recommendedTicket[1].stats.goalGameRate,
            signal: board.recommendedTicket[1].primarySignal.label,
            rankGainVsGpg: board.recommendedTicket[1].rankGainVsGpg,
          },
          2: board.recommendedTicket[2] && {
            name: board.recommendedTicket[2].name,
            team: board.recommendedTicket[2].team,
            winProb: board.recommendedTicket[2].winProbability,
            gpg: board.recommendedTicket[2].stats.goalsPerGame,
            goalGameRate: board.recommendedTicket[2].stats.goalGameRate,
            signal: board.recommendedTicket[2].primarySignal.label,
            rankGainVsGpg: board.recommendedTicket[2].rankGainVsGpg,
          },
          3: board.recommendedTicket[3] && {
            name: board.recommendedTicket[3].name,
            team: board.recommendedTicket[3].team,
            winProb: board.recommendedTicket[3].winProbability,
            gpg: board.recommendedTicket[3].stats.goalsPerGame,
            goalGameRate: board.recommendedTicket[3].stats.goalGameRate,
            signal: board.recommendedTicket[3].primarySignal.label,
            rankGainVsGpg: board.recommendedTicket[3].rankGainVsGpg,
          },
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
