import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzePlayerPatterns } from '../src/engine/patterns.js';
import { runWalkForwardBacktest } from '../src/engine/backtest.js';
import {
  normalizeName,
  shortNameKey,
  parseToiToSeconds,
  formatSecondsToToi,
} from '../src/engine/normalize.js';

function makeLog(patternGoals, opts = {}) {
  const startTs = Date.parse(opts.startDate || '2026-10-15T00:00:00Z');
  return patternGoals.map((goals, idx) => ({
    gameDate: new Date(startTs + idx * 2 * 86400000).toISOString().slice(0, 10),
    season: '20262027',
    opponent: opts.opponent || 'MTL',
    homeAway: opts.homeAway ? opts.homeAway[idx] : idx % 2 === 0 ? 'HOME' : 'AWAY',
    goals,
    shots: opts.shots ? opts.shots[idx] : 3,
    toiSeconds: opts.toi ? opts.toi[idx] : 1080,
    isPriorSeason: false,
  }));
}

test('normalize helpers handle accents, abbreviations, and TOI cleanly', () => {
  assert.equal(normalizeName('Tim Stützle'), 'tim stutzle');
  assert.equal(shortNameKey('Connor McDavid'), 'c mcdavid');
  assert.equal(shortNameKey('C. McDavid'), 'c mcdavid');
  assert.equal(parseToiToSeconds('19:45'), 1185);
  assert.equal(formatSecondsToToi(1185), '19:45');
});

test('Post-Goal Momentum (Repeat Scorer) beats equal-baseline non-repeater after scoring', () => {
  // Both players scored in 10 of 26 games (~38.5%) and BOTH scored in their latest game.
  // Repeater scores in back-to-back clusters (1,1,0,0,0,...); Non-repeater alternates (1,0,1,0,...).
  const repeaterLog = makeLog([
    1, 1, 0, 0, 0,
    1, 1, 0, 0, 0,
    1, 1, 0, 0, 0,
    1, 1, 0, 0, 0,
    0, 0, 0, 0, 1, 1,
  ]);

  const cooldownLog = makeLog([
    1, 0, 1, 0, 0,
    1, 0, 1, 0, 0,
    1, 0, 1, 0, 0,
    1, 0, 1, 0, 0,
    0, 1, 0, 0, 0, 1,
  ]);

  const repeater = analyzePlayerPatterns({
    gameLog: repeaterLog,
    matchup: { gameDate: '2026-12-10', opponent: 'OTT', homeAway: 'HOME' },
  });
  const cooldown = analyzePlayerPatterns({
    gameLog: cooldownLog,
    matchup: { gameDate: '2026-12-10', opponent: 'OTT', homeAway: 'HOME' },
  });

  assert.equal(repeater.stats.goals, cooldown.stats.goals);
  assert.ok(
    repeater.patterns.repeatAfterGoal.smoothedRate >
      cooldown.patterns.repeatAfterGoal.smoothedRate,
    'Repeater should have higher smoothed repeat rate'
  );
  assert.ok(
    repeater.winProbability > cooldown.winProbability + 0.02,
    `Expected repeater (${repeater.winProbability}) > cooldown (${cooldown.winProbability})`
  );
  assert.ok(
    repeater.signals.some((s) => s.code === 'REPEAT_SCORER'),
    'Should emit REPEAT_SCORER signal'
  );
  assert.ok(
    cooldown.signals.some((s) => s.code === 'POST_GOAL_COOLDOWN'),
    'Should emit POST_GOAL_COOLDOWN caution'
  );
});

test('Consistent 1-goal scorer beats hat-trick inflated player with higher G/GP', () => {
  // Player A: 12 goals across 12 separate games (0.40 G/GP, 40% scoring-game rate)
  const consistentLog = makeLog([
    1, 0, 1, 0, 0, 1, 0, 0, 1, 0,
    1, 0, 0, 1, 0, 1, 0, 0, 1, 0,
    1, 0, 0, 1, 0, 1, 0, 0, 1, 0,
  ]);

  // Player B: 15 goals across only 5 hat-trick games (0.50 G/GP, 16.7% scoring-game rate!)
  const hatTrickLog = makeLog([
    3, 0, 0, 0, 0, 0, 3, 0, 0, 0,
    0, 0, 3, 0, 0, 0, 0, 0, 3, 0,
    0, 0, 0, 0, 3, 0, 0, 0, 0, 0,
  ]);

  const consistent = analyzePlayerPatterns({ gameLog: consistentLog });
  const hatTrick = analyzePlayerPatterns({ gameLog: hatTrickLog });

  assert.ok(hatTrick.stats.goalsPerGame > consistent.stats.goalsPerGame);
  assert.ok(
    consistent.winProbability > hatTrick.winProbability,
    `Consistent scorer (${consistent.winProbability}) must outrank hat-trick skewed (${hatTrick.winProbability})`
  );
  assert.ok(
    hatTrick.signals.some((s) => s.code === 'MULTI_GOAL_VOLATILITY'),
    'Should flag hat-trick skew'
  );
});

test('Drought bounce-back pattern detects players who reliably score after 2+ scoreless games', () => {
  // Pattern: 0, 0, 1 repeated cleanly, currently ending on 0, 0 (due!)
  const bounceLog = makeLog([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
  ]);

  const res = analyzePlayerPatterns({ gameLog: bounceLog });
  assert.equal(res.patterns.currentDrought, 2);
  assert.equal(res.patterns.droughtBounceBack.active, true);
  assert.ok(res.patterns.droughtBounceBack.lift > 0.1);
  assert.ok(res.signals.some((s) => s.code === 'BOUNCE_BACK'));
});

test('Shot volume surge boosts probability even before season G/GP rises', () => {
  const baseGoals = new Array(20).fill(0).map((_, i) => (i % 5 === 0 ? 1 : 0));
  const flatShots = new Array(20).fill(2);
  const surgingShots = [...new Array(15).fill(2), 5, 6, 5, 5, 6];

  const flat = analyzePlayerPatterns({ gameLog: makeLog(baseGoals, { shots: flatShots }) });
  const surging = analyzePlayerPatterns({
    gameLog: makeLog(baseGoals, { shots: surgingShots }),
  });

  assert.ok(surging.winProbability > flat.winProbability);
  assert.ok(surging.signals.some((s) => s.code === 'SHOT_SURGE'));
});

test('Hard Injury Gate zeroes OUT/IR players and heavily discounts DTD players', () => {
  const eliteLog = makeLog([1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1]);

  const healthy = analyzePlayerPatterns({
    gameLog: eliteLog,
    injury: { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Verified' },
  });
  const dtd = analyzePlayerPatterns({
    gameLog: eliteLog,
    injury: { severity: 'DTD', status: 'Day-To-Day', detail: 'Upper Body', source: 'ESPN' },
  });
  const out = analyzePlayerPatterns({
    gameLog: eliteLog,
    injury: { severity: 'OUT', status: 'Injured Reserve', detail: 'Knee', source: 'ESPN' },
  });

  assert.equal(out.winProbability, 0);
  assert.equal(out.edgeScore, 0);
  assert.equal(out.primarySignal.code, 'INJURED_OUT');
  assert.ok(dtd.winProbability < healthy.winProbability * 0.6);
  assert.equal(dtd.primarySignal.code, 'INJURED_DTD');
});

test('Walk-forward backtest outperforms naive G/GP on pattern-driven synthetic slates', () => {
  const startTs = Date.parse('2026-10-10T00:00:00Z');
  const buildSeries = (goalsArr) =>
    goalsArr.map((goals, idx) => ({
      gameDate: new Date(startTs + idx * 2 * 86400000).toISOString().slice(0, 10),
      season: '20262027',
      opponent: 'OPP',
      homeAway: idx % 2 === 0 ? 'HOME' : 'AWAY',
      goals,
      shots: 3,
      toiSeconds: 1100,
    }));

  // 4 players across 30 slates: hat-trick trap vs steady repeater vs bounce-back
  const playerLogsById = {
    hatTrap: buildSeries([
      3, 0, 0, 0, 0, 3, 0, 0, 0, 0,
      3, 0, 0, 0, 0, 3, 0, 0, 0, 0,
      3, 0, 0, 0, 0, 3, 0, 0, 0, 0,
    ]),
    steady: buildSeries([
      1, 1, 0, 1, 0, 1, 1, 0, 1, 0,
      1, 1, 0, 1, 0, 1, 1, 0, 1, 0,
      1, 1, 0, 1, 0, 1, 1, 0, 1, 0,
    ]),
    bouncer: buildSeries([
      0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
      0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
      1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
    ]),
    cold: buildSeries(new Array(30).fill(0)),
  };

  const bt = runWalkForwardBacktest({
    playerLogsById,
    minPriorGames: 10,
    minCandidatesPerSlate: 4,
  });

  assert.equal(bt.slatesEvaluated, 20);
  assert.ok(
    bt.patternHitRate > bt.naiveHitRate,
    `Expected patternHitRate (${bt.patternHitRate}) > naiveHitRate (${bt.naiveHitRate})`
  );
  assert.ok(bt.patternBrier < bt.naiveBrier);
});

test('V5 Shots/60 separates active trigger-shooters from PK-inflated TOI skaters', () => {
  const sameGoals = [1, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0];
  // Shooter: 3.5 shots/G in 17:00 TOI (~12.4 shots/60)
  const sniper = analyzePlayerPatterns({
    gameLog: makeLog(sameGoals, {
      shots: sameGoals.map((_, i) => (i % 2 === 0 ? 4 : 3)),
      toi: sameGoals.map(() => 1020),
    }),
  });
  // PK Grinder: 1.5 shots/G in 19:00 TOI (~4.7 shots/60)
  const grinder = analyzePlayerPatterns({
    gameLog: makeLog(sameGoals, {
      shots: sameGoals.map((_, i) => (i % 2 === 0 ? 2 : 1)),
      toi: sameGoals.map(() => 1140),
    }),
  });

  assert.ok(sniper.stats.shotsPer60 > grinder.stats.shotsPer60);
  assert.ok(
    sniper.winProbability > grinder.winProbability,
    `Sniper (${sniper.winProbability}) should outrank PK grinder (${grinder.winProbability})`
  );
});

test('V5 Opponent Back-to-Back and Venue-Adjusted GAA lift win probability cleanly', () => {
  const baseLog = makeLog([1, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1]);

  const restedTight = analyzePlayerPatterns({
    gameLog: baseLog,
    matchup: { gameDate: '2026-12-31', opponent: 'CAR', homeAway: 'HOME' },
    opponentVenueGaa: 2.35,
    teamGfPerGame: 2.75,
    opponentBackToBack: false,
  });

  const tiredLeaky = analyzePlayerPatterns({
    gameLog: baseLog,
    matchup: { gameDate: '2026-12-31', opponent: 'SJS', homeAway: 'HOME' },
    opponentVenueGaa: 3.75,
    teamGfPerGame: 3.55,
    opponentBackToBack: true,
  });

  assert.ok(
    tiredLeaky.winProbability > restedTight.winProbability + 0.05,
    `Expected tired leaky matchup (${tiredLeaky.winProbability}) > rested tight (${restedTight.winProbability})`
  );
  assert.ok(tiredLeaky.signals.some((s) => s.code === 'OPP_BACK_TO_BACK'));
  assert.equal(tiredLeaky.patterns.isOppBackToBack, true);
});
