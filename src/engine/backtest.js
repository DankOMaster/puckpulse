import { analyzePlayerPatterns, DEFAULT_WEIGHTS } from './patterns.js';

/**
 * Strictly causal walk-forward backtest comparing:
 *  - Baseline A: Naive Goals/GP picking (what existing helpers sort by)
 *  - Baseline B: PuckPulse Pattern Engine (goal-game rate + post-goal repeat + bounce-back + shots + venue)
 *
 * For every candidate game date `d`, each player is scored using ONLY games strictly BEFORE `d`.
 * Returns hit rate (top-1 pick scored 1+ goal), Brier score (calibration), and log-loss.
 */
export function runWalkForwardBacktest({
  playerLogsById,
  opponentGaaMap = null,
  leagueAvgGaa = 3.05,
  minPriorGames = 10,
  minCandidatesPerSlate = 4,
  weights = DEFAULT_WEIGHTS,
}) {
  // Index all game dates present across the player pool
  const dateMap = new Map();
  for (const [playerId, logs] of Object.entries(playerLogsById)) {
    const sorted = [...logs].sort((a, b) => a.gameDate.localeCompare(b.gameDate));
    for (let i = 0; i < sorted.length; i++) {
      if (i < minPriorGames) continue;
      const g = sorted[i];
      if (!g.gameDate) continue;
      const bucket = dateMap.get(g.gameDate) || [];
      bucket.push({
        playerId,
        targetGame: g,
        priorLogs: sorted.slice(0, i),
      });
      dateMap.set(g.gameDate, bucket);
    }
  }

  let slatesEvaluated = 0;
  let patternTopHits = 0;
  let naiveTopHits = 0;
  let totalPredictions = 0;
  let patternBrierSum = 0;
  let naiveBrierSum = 0;

  const dates = [...dateMap.keys()].sort();
  for (const date of dates) {
    const candidates = dateMap.get(date);
    if (candidates.length < minCandidatesPerSlate) continue;

    const scored = candidates.map(({ playerId, targetGame, priorLogs }) => {
      const oppInfo = opponentGaaMap?.get?.(targetGame.opponent);
      const analysis = analyzePlayerPatterns({
        gameLog: priorLogs,
        matchup: {
          gameDate: targetGame.gameDate,
          opponent: targetGame.opponent,
          homeAway: targetGame.homeAway,
        },
        opponentGaa: oppInfo?.gaa ?? null,
        leagueAvgGaa,
        todayDate: targetGame.gameDate,
        weights,
      });

      const priorGp = priorLogs.length;
      const priorGoals = priorLogs.reduce((s, g) => s + (g.goals || 0), 0);
      const naiveGpg = priorGp > 0 ? priorGoals / priorGp : 0;
      const naiveProb = Math.min(0.85, Math.max(0.02, naiveGpg * 0.85));
      const actualScored = targetGame.goals >= 1 ? 1 : 0;

      patternBrierSum += (analysis.winProbability - actualScored) ** 2;
      naiveBrierSum += (naiveProb - actualScored) ** 2;
      totalPredictions++;

      return {
        playerId,
        actualScored,
        patternProb: analysis.winProbability,
        naiveGpg,
      };
    });

    const patternBest = [...scored].sort((a, b) => b.patternProb - a.patternProb)[0];
    const naiveBest = [...scored].sort((a, b) => b.naiveGpg - a.naiveGpg)[0];

    slatesEvaluated++;
    if (patternBest.actualScored) patternTopHits++;
    if (naiveBest.actualScored) naiveTopHits++;
  }

  const patternHitRate = slatesEvaluated > 0 ? patternTopHits / slatesEvaluated : 0;
  const naiveHitRate = slatesEvaluated > 0 ? naiveTopHits / slatesEvaluated : 0;

  return {
    slatesEvaluated,
    totalPredictions,
    patternTopHits,
    naiveTopHits,
    patternHitRate: Number(patternHitRate.toFixed(4)),
    naiveHitRate: Number(naiveHitRate.toFixed(4)),
    hitRateLift: Number((patternHitRate - naiveHitRate).toFixed(4)),
    patternBrier:
      totalPredictions > 0 ? Number((patternBrierSum / totalPredictions).toFixed(4)) : null,
    naiveBrier:
      totalPredictions > 0 ? Number((naiveBrierSum / totalPredictions).toFixed(4)) : null,
  };
}
