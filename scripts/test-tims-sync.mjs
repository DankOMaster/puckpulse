import { fetchTimsSyncedLists, isTimsSyncConfigured } from '../src/providers/tims-sync.js';
import { fetchNhlSchedule } from '../src/providers/nhl.js';
import { getHockeyDayET } from '../src/engine/normalize.js';

/**
 * Local verification tool for Option 2 Tim Hortons auto-sync secrets.
 * Usage:
 *   node --env-file=.env scripts/test-tims-sync.mjs
 */
async function main() {
  if (!isTimsSyncConfigured(process.env)) {
    console.error(
      'TIMS_FEED_URL is not set. Copy .env.example to .env, fill in TIMS_FEED_URL and auth headers, then run:\n  node --env-file=.env scripts/test-tims-sync.mjs'
    );
    process.exit(1);
  }

  const date = getHockeyDayET();
  const schedule = await fetchNhlSchedule(date);
  const playingTeams = [...schedule.teamMatchups.keys()];
  const result = await fetchTimsSyncedLists({
    env: process.env,
    playingTeams,
  });

  console.log(
    JSON.stringify(
      {
        date,
        source: result.source,
        counts: {
          1: result.lists[1].length,
          2: result.lists[2].length,
          3: result.lists[3].length,
        },
        matchedNhlIds: {
          1: result.lists[1].filter((p) => p.playerId).length,
          2: result.lists[2].filter((p) => p.playerId).length,
          3: result.lists[3].filter((p) => p.playerId).length,
        },
        sample: {
          1: result.lists[1].slice(0, 3).map((p) => `${p.name} (${p.team || '?'}) [${p.playerId || 'unmatched'}]`),
          2: result.lists[2].slice(0, 3).map((p) => `${p.name} (${p.team || '?'}) [${p.playerId || 'unmatched'}]`),
          3: result.lists[3].slice(0, 3).map((p) => `${p.name} (${p.team || '?'}) [${p.playerId || 'unmatched'}]`),
        },
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Sync test failed:', err.message);
  process.exit(1);
});
