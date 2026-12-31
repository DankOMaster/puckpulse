import { clamp, daysBetweenDates, formatSecondsToToi } from './normalize.js';

/**
 * Calibrated V2 weights for PuckPulse's causal Goal Pattern Engine.
 * Combines:
 *  1) Shot-regressed Poisson expected goal-game probability (beats noisy G/GP!)
 *  2) Exponentially decayed recent form, shot volume, and ice-time (TOI)
 *  3) Player-specific Markov post-goal repeat momentum
 *  4) Shot-backed drought bounce-back (due shooters who are still firing)
 *  5) Power-play usage, Home/Away venue split, Opponent GAA, and Back-to-Back rest
 *  6) Hard Injury & Scratch Gate
 */
export const DEFAULT_WEIGHTS = {
  // Empirical Bayes priors
  basePriorMeanF: 0.21,
  basePriorMeanD: 0.11,
  basePriorGames: 8,

  // Shooting percentage Empirical Bayes shrinkage (~200 shots needed for Sh% to stabilize in NHL)
  leagueShPctF: 0.12,
  leagueShPctD: 0.062,
  shPctPriorShots: 200,

  // Exponential decay per game back (0.94 gives ~11-game half-life)
  recencyDecay: 0.94,

  // Adaptive Poisson-shot blend: low-goal depth players lean more on repeatable shot volume
  // (up to 0.88), while proven high-goal stars keep strong empirical goal-game weight (0.62)
  poissonShotBlendMin: 0.62,
  poissonShotBlendMax: 0.88,

  // Smoothing pseudocounts for conditional player patterns
  repeatPriorWeight: 10,
  droughtPriorWeight: 11,
  venuePriorWeight: 12,

  // Log-odds adjustment weights
  repeatWeight: 1.75,
  streakExtensionWeight: 0.5,
  droughtBounceWeight: 1.45,
  shotSurgeWeight: 0.35,
  toiSurgeWeight: 0.3,
  ppGoalRateWeight: 1.0,
  venueWeight: 0.8,
  opponentGaaWeight: 0.45,
  backToBackPenalty: -0.08,
  pp1Bonus: 0.08,
  evLine1Bonus: 0.06,

  // Availability discounts
  dtdAvailabilityMultiplier: 0.55,
};

function logit(p) {
  const safe = clamp(p, 0.015, 0.985);
  return Math.log(safe / (1 - safe));
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function round(val, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

/**
 * Compute exponentially weighted averages (newest game has weight 1, older games decay by `decay`).
 */
function computeRecencyStats(logs, decay) {
  if (!logs.length) {
    return {
      weightedGoalGameRate: 0,
      weightedShots: 0,
      weightedToi: 0,
      weightedPpGoals: 0,
      effectiveGames: 0,
    };
  }

  let wSum = 0;
  let wGoalGames = 0;
  let wShots = 0;
  let wToi = 0;
  let wPpGoals = 0;

  const n = logs.length;
  for (let i = 0; i < n; i++) {
    const gamesAgo = n - 1 - i;
    const w = decay ** gamesAgo;
    const g = logs[i];
    wSum += w;
    if (g.goals >= 1) wGoalGames += w;
    wShots += w * (Number(g.shots) || 0);
    wToi += w * (Number(g.toiSeconds) || 0);
    wPpGoals += w * (Number(g.ppGoals) || 0);
  }

  return {
    weightedGoalGameRate: wSum > 0 ? wGoalGames / wSum : 0,
    weightedShots: wSum > 0 ? wShots / wSum : 0,
    weightedToi: wSum > 0 ? wToi / wSum : 0,
    weightedPpGoals: wSum > 0 ? wPpGoals / wSum : 0,
    effectiveGames: wSum,
  };
}

/**
 * Analyze a player's chronological game log (oldest -> newest) and tonight's context
 * to compute their goal-scoring patterns, win probability (1+ goal), and plain-English signals.
 */
export function analyzePlayerPatterns({
  gameLog = [],
  position = 'F',
  matchup = null,
  opponentGaa = null,
  leagueAvgGaa = 3.05,
  injury = { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Verified' },
  evLine = null,
  ppLine = null,
  feedStats = null,
  todayDate = null,
  weights = DEFAULT_WEIGHTS,
}) {
  const isDefense = String(position || 'F').toUpperCase() === 'D';
  const priorMean = isDefense ? weights.basePriorMeanD : weights.basePriorMeanF;
  const leagueShPct = isDefense ? weights.leagueShPctD : weights.leagueShPctF;

  const currentLogs = gameLog.filter((g) => !g.isPriorSeason);
  const statLogs = currentLogs.length > 0 ? currentLogs : gameLog;
  const patternLogs = gameLog;

  const gp = statLogs.length;
  const totalGoals = statLogs.reduce((sum, g) => sum + (Number(g.goals) || 0), 0);
  const goalGames = statLogs.reduce((sum, g) => sum + (g.goals >= 1 ? 1 : 0), 0);
  const multiGoalGames = statLogs.reduce((sum, g) => sum + (g.goals >= 2 ? 1 : 0), 0);
  const totalShots = statLogs.reduce((sum, g) => sum + (Number(g.shots) || 0), 0);
  const totalToi = statLogs.reduce((sum, g) => sum + (Number(g.toiSeconds) || 0), 0);
  const totalPpGoals = statLogs.reduce((sum, g) => sum + (Number(g.ppGoals) || 0), 0);

  const fallbackGp = feedStats?.gp || 0;
  const fallbackGoals = feedStats?.goals || 0;
  const effectiveGp = gp > 0 ? gp : fallbackGp;
  const effectiveGoals = gp > 0 ? totalGoals : fallbackGoals;

  const goalsPerGame = effectiveGp > 0 ? effectiveGoals / effectiveGp : 0;
  const rawGoalGameRate =
    gp > 0
      ? goalGames / gp
      : effectiveGp > 0
        ? clamp(1 - Math.exp(-goalsPerGame), 0, 0.78)
        : priorMean;
  const shotsPerGame =
    gp > 0 ? totalShots / gp : Number(feedStats?.shotsPerGame) || 0;
  const shootingPct = totalShots > 0 ? (totalGoals / totalShots) * 100 : 0;
  const avgToiSeconds = gp > 0 ? totalToi / gp : 0;

  // ---- Core V2 Upgrade: Recency-Weighted Empirical + Shot-Regressed Poisson Baseline ----
  const patternGp = patternLogs.length;
  const patternGoals = patternLogs.reduce((s, g) => s + (Number(g.goals) || 0), 0);
  const patternShots = patternLogs.reduce((s, g) => s + (Number(g.shots) || 0), 0);
  const recency = computeRecencyStats(patternLogs, weights.recencyDecay);

  // 1) Recency-weighted Goal-Game probability shrunk toward position prior
  const empiricalGoalGameProb =
    patternGp > 0
      ? (recency.weightedGoalGameRate * recency.effectiveGames +
          weights.basePriorGames * priorMean) /
        (recency.effectiveGames + weights.basePriorGames)
      : clamp(
          (effectiveGoals * 0.85 + weights.basePriorGames * priorMean) /
            (effectiveGp + weights.basePriorGames),
          0.04,
          0.72
        );

  // 2) Shot-regressed Poisson expected goal-game probability: P(G >= 1) = 1 - exp(-lambda)
  // Shots on goal are ~3x more repeatable than goals; shrinking Sh% catches both hot-luck traps
  // and unlucky high-volume shooters before G/GP adjusts.
  const regressedShPct =
    (patternGoals + weights.shPctPriorShots * leagueShPct) /
    (patternShots + weights.shPctPriorShots);

  let expectedLambda = null;
  let poissonGoalGameProb = empiricalGoalGameProb;
  if (patternGp >= 4 && patternShots > 0) {
    // Expected shots tonight blends stable season shots (55%) with recency-weighted shots (45%)
    const expectedShots = shotsPerGame * 0.55 + recency.weightedShots * 0.45;
    // Slight TOI multiplier if player skates top-line minutes vs bottom-six
    const avgToiMin = (avgToiSeconds * 0.55 + recency.weightedToi * 0.45) / 60;
    const toiFactor = avgToiMin > 0 ? clamp(0.86 + (avgToiMin / 16) * 0.14, 0.84, 1.16) : 1;
    expectedLambda = Math.max(0.03, expectedShots * regressedShPct * toiFactor);
    poissonGoalGameProb = clamp(1 - Math.exp(-expectedLambda), 0.03, 0.78);
  }

  // Adaptive blend: when goal sample size is small (Pick #2/#3 depth players), rely more
  // heavily on repeatable shot volume; when goal count is high (Pick #1 stars), trust empirical rate more.
  const hasShotModel = expectedLambda !== null;
  const goalConfidence = clamp(patternGoals / 18, 0, 1);
  const adaptiveShotBlend =
    weights.poissonShotBlendMax -
    goalConfidence * (weights.poissonShotBlendMax - weights.poissonShotBlendMin);

  const baseProb = hasShotModel
    ? clamp(
        adaptiveShotBlend * poissonGoalGameProb +
          (1 - adaptiveShotBlend) * empiricalGoalGameProb,
        0.03,
        0.78
      )
    : empiricalGoalGameProb;

  // Last 5 & Last 10 recent windows
  const last5 = patternLogs.slice(-5);
  const last10 = patternLogs.slice(-10);
  const l5GoalGames = last5.filter((g) => g.goals >= 1).length;
  const l5Goals = last5.reduce((s, g) => s + (g.goals || 0), 0);
  const l10GoalGames = last10.filter((g) => g.goals >= 1).length;
  const l10Goals = last10.reduce((s, g) => s + (g.goals || 0), 0);

  const l5ShotsPerGame =
    last5.length > 0
      ? last5.reduce((s, g) => s + (g.shots || 0), 0) / last5.length
      : shotsPerGame;
  const l5ToiSeconds =
    last5.length > 0
      ? last5.reduce((s, g) => s + (g.toiSeconds || 0), 0) / last5.length
      : avgToiSeconds;

  // Active streak / drought lengths
  let currentGoalStreak = 0;
  for (let i = patternLogs.length - 1; i >= 0; i--) {
    if (patternLogs[i].goals >= 1) currentGoalStreak++;
    else break;
  }

  let currentDrought = 0;
  for (let i = patternLogs.length - 1; i >= 0; i--) {
    if (patternLogs[i].goals === 0) currentDrought++;
    else break;
  }

  // ---- Pattern 1: Post-Goal Momentum (Markov Repeat) & Drought Bounce-Back ----
  let afterGoalOpp = 0;
  let afterGoalHits = 0;
  let after2StreakOpp = 0;
  let after2StreakHits = 0;
  let afterDrought2Opp = 0;
  let afterDrought2Hits = 0;
  let afterDrought3Opp = 0;
  let afterDrought3Hits = 0;

  let runningStreak = 0;
  let runningDrought = 0;
  for (let i = 0; i < patternLogs.length; i++) {
    const g = patternLogs[i];
    const prev = i > 0 ? patternLogs[i - 1] : null;
    const sameSeason = !prev || !prev.season || !g.season || prev.season === g.season;
    const scored = g.goals >= 1;

    if (prev && sameSeason) {
      if (runningStreak >= 1) {
        afterGoalOpp++;
        if (scored) afterGoalHits++;
      }
      if (runningStreak >= 2) {
        after2StreakOpp++;
        if (scored) after2StreakHits++;
      }
      if (runningDrought >= 2) {
        afterDrought2Opp++;
        if (scored) afterDrought2Hits++;
      }
      if (runningDrought >= 3) {
        afterDrought3Opp++;
        if (scored) afterDrought3Hits++;
      }
    } else if (prev && !sameSeason) {
      runningStreak = 0;
      runningDrought = 0;
    }

    if (scored) {
      runningStreak++;
      runningDrought = 0;
    } else {
      runningDrought++;
      runningStreak = 0;
    }
  }

  const repeatRawRate = afterGoalOpp > 0 ? afterGoalHits / afterGoalOpp : null;
  const repeatSmoothed =
    (afterGoalHits + weights.repeatPriorWeight * empiricalGoalGameProb) /
    (afterGoalOpp + weights.repeatPriorWeight);
  const repeatLift = repeatSmoothed - empiricalGoalGameProb;

  const streak2Smoothed =
    (after2StreakHits + weights.repeatPriorWeight * empiricalGoalGameProb) /
    (after2StreakOpp + weights.repeatPriorWeight);
  const streak2Lift = streak2Smoothed - empiricalGoalGameProb;

  const useDrought3 = currentDrought >= 3 && afterDrought3Opp >= 3;
  const droughtOpp = useDrought3 ? afterDrought3Opp : afterDrought2Opp;
  const droughtHits = useDrought3 ? afterDrought3Hits : afterDrought2Hits;
  const droughtRawRate = droughtOpp > 0 ? droughtHits / droughtOpp : null;
  const droughtSmoothed =
    (droughtHits + weights.droughtPriorWeight * empiricalGoalGameProb) /
    (droughtOpp + weights.droughtPriorWeight);
  const droughtLift = droughtSmoothed - empiricalGoalGameProb;

  // ---- Pattern 2: Home / Away Venue Split ----
  const targetVenue = matchup?.homeAway || null;
  const homeLogs = patternLogs.filter((g) => g.homeAway === 'HOME');
  const awayLogs = patternLogs.filter((g) => g.homeAway === 'AWAY');
  const homeGoalGames = homeLogs.filter((g) => g.goals >= 1).length;
  const awayGoalGames = awayLogs.filter((g) => g.goals >= 1).length;
  const homeRate = homeLogs.length > 0 ? homeGoalGames / homeLogs.length : null;
  const awayRate = awayLogs.length > 0 ? awayGoalGames / awayLogs.length : null;

  let venueSmoothed = empiricalGoalGameProb;
  let venueGames = 0;
  let venueHits = 0;
  if (targetVenue === 'HOME') {
    venueGames = homeLogs.length;
    venueHits = homeGoalGames;
    venueSmoothed =
      (venueHits + weights.venuePriorWeight * empiricalGoalGameProb) /
      (venueGames + weights.venuePriorWeight);
  } else if (targetVenue === 'AWAY') {
    venueGames = awayLogs.length;
    venueHits = awayGoalGames;
    venueSmoothed =
      (venueHits + weights.venuePriorWeight * empiricalGoalGameProb) /
      (venueGames + weights.venuePriorWeight);
  }
  const venueLift = venueSmoothed - empiricalGoalGameProb;

  // ---- Pattern 3: Shot Volume & TOI Surges (relative to player's own season avg) ----
  const shotSurgeRatio =
    shotsPerGame >= 0.8 && last5.length >= 3
      ? clamp((l5ShotsPerGame - shotsPerGame) / shotsPerGame, -0.45, 0.7)
      : 0;
  const toiSurgeRatio =
    avgToiSeconds >= 300 && last5.length >= 3
      ? clamp((l5ToiSeconds - avgToiSeconds) / avgToiSeconds, -0.3, 0.4)
      : 0;

  // ---- Pattern 4: Opponent GAA & Rest / Back-to-Back ----
  const effectiveOppGaa =
    typeof opponentGaa === 'number' && Number.isFinite(opponentGaa)
      ? opponentGaa
      : leagueAvgGaa;
  const oppGaaDelta = clamp(effectiveOppGaa - leagueAvgGaa, -1.0, 1.0);

  let daysRest = null;
  let isBackToBack = false;
  const lastLog = patternLogs.length > 0 ? patternLogs[patternLogs.length - 1] : null;
  const refDate = matchup?.gameDate || todayDate;
  if (lastLog?.gameDate && refDate) {
    const gap = daysBetweenDates(lastLog.gameDate, refDate);
    if (gap !== null && gap >= 1) {
      daysRest = gap - 1;
      isBackToBack = daysRest === 0;
    }
  }

  // ---- Combine Adjustments in Log-Odds Space ----
  const baseLogOdds = logit(baseProb);
  let deltaLogOdds = 0;
  const signals = [];

  // 1. Active Post-Goal Momentum (require >= 3 repeat opportunities to avoid small-sample noise)
  if (currentGoalStreak >= 1 && afterGoalOpp >= 3) {
    const repeatContrib = clamp(repeatLift * weights.repeatWeight, -0.3, 0.4);
    deltaLogOdds += repeatContrib;

    if (repeatLift >= 0.025) {
      signals.push({
        code: 'REPEAT_SCORER',
        label: `Hot after goal (${Math.round(repeatSmoothed * 100)}%)`,
        shortLabel: 'Hot after goal',
        tone: 'positive',
        impact: repeatContrib,
        detail: `Scored in ${afterGoalHits} of ${afterGoalOpp} games right after scoring (${Math.round(
          (repeatRawRate || 0) * 100
        )}% raw vs ${Math.round(empiricalGoalGameProb * 100)}% baseline).`,
      });
    } else if (repeatLift <= -0.03 && afterGoalOpp >= 4) {
      signals.push({
        code: 'POST_GOAL_COOLDOWN',
        label: 'Often cools after a goal',
        shortLabel: 'Cooldown risk',
        tone: 'caution',
        impact: repeatContrib,
        detail: `Only scored in ${afterGoalHits} of ${afterGoalOpp} games right after a goal.`,
      });
    }
  }

  if (currentGoalStreak >= 2 && after2StreakOpp >= 2) {
    const streakContrib = clamp(streak2Lift * weights.streakExtensionWeight, -0.15, 0.2);
    deltaLogOdds += streakContrib;
    signals.push({
      code: 'ACTIVE_STREAK',
      label: `${currentGoalStreak}-game goal streak`,
      shortLabel: `${currentGoalStreak}G streak`,
      tone: 'positive',
      impact: Math.max(0.06, streakContrib),
      detail: `Active ${currentGoalStreak}-game scoring streak (${l5Goals} goals in last ${last5.length} games).`,
    });
  }

  // 2. Shot-Backed Drought Bounce-Back (only boosts players still generating shots)
  const stillShooting = l5ShotsPerGame >= Math.max(1.8, shotsPerGame * 0.8);
  if (currentDrought >= 2 && droughtOpp >= 3 && stillShooting) {
    const droughtContrib = clamp(droughtLift * weights.droughtBounceWeight, -0.2, 0.32);
    deltaLogOdds += droughtContrib;

    if (droughtLift >= 0.025) {
      signals.push({
        code: 'BOUNCE_BACK',
        label: `Due to bounce back (${Math.round(droughtSmoothed * 100)}%)`,
        shortLabel: 'Due to score',
        tone: 'positive',
        impact: droughtContrib,
        detail: `Scoreless in ${currentDrought} straight while firing ${l5ShotsPerGame.toFixed(
          1
        )} shots/G; historically scores ${droughtHits}/${droughtOpp} (${Math.round(
          (droughtRawRate || 0) * 100
        )}%) after ${useDrought3 ? '3+' : '2+'} scoreless games.`,
      });
    }
  }

  // 3. Shot Volume & Ice-Time Surge
  const shotContrib = clamp(shotSurgeRatio * weights.shotSurgeWeight, -0.16, 0.26);
  const toiContrib = clamp(toiSurgeRatio * weights.toiSurgeWeight, -0.12, 0.16);
  deltaLogOdds += shotContrib + toiContrib;

  if (shotSurgeRatio >= 0.16 && l5ShotsPerGame >= 2.5) {
    signals.push({
      code: 'SHOT_SURGE',
      label: `Shot surge (${l5ShotsPerGame.toFixed(1)}/G)`,
      shortLabel: 'Shot surge',
      tone: 'positive',
      impact: Math.max(0.08, shotContrib),
      detail: `Firing ${l5ShotsPerGame.toFixed(1)} shots/G over the last 5 vs ${shotsPerGame.toFixed(
        1
      )} season average (+${Math.round(shotSurgeRatio * 100)}%).`,
    });
  } else if (hasShotModel && poissonGoalGameProb - empiricalGoalGameProb >= 0.045 && shotsPerGame >= 2.6) {
    signals.push({
      code: 'UNDERVALUED_SHOOTER',
      label: `High shot pace (${shotsPerGame.toFixed(1)}/G)`,
      shortLabel: 'High shot pace',
      tone: 'positive',
      impact: 0.09,
      detail: `Shot volume (${shotsPerGame.toFixed(1)} SOG/G) projects ${Math.round(
        poissonGoalGameProb * 100
      )}% goal-game odds vs ${Math.round(rawGoalGameRate * 100)}% actual so far.`,
    });
  } else if (toiSurgeRatio >= 0.09 && l5ToiSeconds >= 900) {
    signals.push({
      code: 'TOI_SURGE',
      label: `Ice time up (${formatSecondsToToi(l5ToiSeconds)})`,
      shortLabel: 'Ice time up',
      tone: 'positive',
      impact: toiContrib,
      detail: `Skating ${formatSecondsToToi(l5ToiSeconds)} over L5 vs ${formatSecondsToToi(
        avgToiSeconds
      )} season average.`,
    });
  }

  // 4. Power-Play Threat Bonus
  const ppGoalRate = gp >= 6 ? totalPpGoals / gp : 0;
  if (ppGoalRate >= 0.08) {
    const ppContrib = clamp((ppGoalRate - 0.06) * weights.ppGoalRateWeight, 0, 0.16);
    deltaLogOdds += ppContrib;
  }

  // 5. Home / Away Split
  if (targetVenue && venueGames >= 5) {
    const venueContrib = clamp(venueLift * weights.venueWeight, -0.2, 0.22);
    deltaLogOdds += venueContrib;
    if (venueLift >= 0.04) {
      signals.push({
        code: 'VENUE_SPLIT',
        label: `Strong ${targetVenue === 'HOME' ? 'at home' : 'on the road'}`,
        shortLabel: targetVenue === 'HOME' ? 'Home edge' : 'Road edge',
        tone: 'positive',
        impact: venueContrib,
        detail: `Scored in ${venueHits} of ${venueGames} ${targetVenue.toLowerCase()} games (${Math.round(
          (venueHits / venueGames) * 100
        )}%).`,
      });
    }
  }

  // 6. Opponent Matchup GAA
  const oppContrib = clamp(oppGaaDelta * weights.opponentGaaWeight, -0.34, 0.36);
  deltaLogOdds += oppContrib;
  if (oppGaaDelta >= 0.25) {
    signals.push({
      code: 'SOFT_MATCHUP',
      label: `Favorable matchup (${effectiveOppGaa.toFixed(2)} GAA)`,
      shortLabel: 'Good matchup',
      tone: 'positive',
      impact: oppContrib,
      detail: `${matchup?.opponent || 'Opponent'} allows ${effectiveOppGaa.toFixed(
        2
      )} goals per game (league avg ${leagueAvgGaa.toFixed(2)}).`,
    });
  } else if (oppGaaDelta <= -0.32) {
    signals.push({
      code: 'TOUGH_MATCHUP',
      label: `Tough defense (${effectiveOppGaa.toFixed(2)} GAA)`,
      shortLabel: 'Tough defense',
      tone: 'caution',
      impact: oppContrib,
      detail: `${matchup?.opponent || 'Opponent'} allows only ${effectiveOppGaa.toFixed(
        2
      )} goals per game.`,
    });
  }

  // 7. Back-to-Back Fatigue
  if (isBackToBack) {
    deltaLogOdds += weights.backToBackPenalty;
    signals.push({
      code: 'BACK_TO_BACK',
      label: 'Back-to-back game',
      shortLabel: 'Back-to-back',
      tone: 'caution',
      impact: weights.backToBackPenalty,
      detail: `Played yesterday (${lastLog.gameDate}); 0 days rest.`,
    });
  }

  // 8. Deployment context (if provided)
  if (String(ppLine || '').toUpperCase() === 'PP1') deltaLogOdds += weights.pp1Bonus;
  if (String(evLine || '').toUpperCase() === 'F1') deltaLogOdds += weights.evLine1Bonus;

  // 9. Hat-Trick Inflation Warning
  if (gp >= 10 && goalsPerGame >= 0.28 && rawGoalGameRate / goalsPerGame <= 0.72) {
    signals.push({
      code: 'MULTI_GOAL_VOLATILITY',
      label: 'Hat-trick skewed G/GP',
      shortLabel: 'Streaky G/GP',
      tone: 'caution',
      impact: -0.04,
      detail: `${multiGoalGames} multi-goal games inflate G/GP (${goalsPerGame.toFixed(
        2
      )}); only scored in ${goalGames}/${gp} games (${Math.round(rawGoalGameRate * 100)}%).`,
    });
  }

  // Raw healthy probability before injury gate
  const healthyWinProb = clamp(sigmoid(baseLogOdds + deltaLogOdds), 0.02, 0.85);
  const patternDelta = healthyWinProb - empiricalGoalGameProb;

  // Hard Injury & Availability Gate
  const severity = injury?.severity || 'HEALTHY';
  let availabilityMultiplier = 1.0;
  if (severity === 'OUT') availabilityMultiplier = 0;
  else if (severity === 'DTD') availabilityMultiplier = weights.dtdAvailabilityMultiplier;

  const winProbability = round(healthyWinProb * availabilityMultiplier, 4);
  const edgeScore = Math.round(clamp(winProbability * 155, 0, 99));

  signals.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));

  const primarySignal =
    severity === 'OUT'
      ? {
          code: 'INJURED_OUT',
          label: `Out — ${injury.status || 'Injured'}`,
          shortLabel: 'OUT',
          tone: 'danger',
          impact: -1,
          detail: injury.detail || 'Listed Out / IR.',
        }
      : severity === 'DTD'
        ? {
            code: 'INJURED_DTD',
            label: `Caution — ${injury.status || 'Day-to-Day'}`,
            shortLabel: 'DTD',
            tone: 'caution',
            impact: -0.45,
            detail: injury.detail || 'Day-to-Day; verify before locking.',
          }
        : signals[0] || {
            code: 'STEADY_BASE',
            label: `Consistent scorer`,
            shortLabel: 'Consistent',
            tone: 'neutral',
            impact: 0,
            detail: `Scored in ${goalGames} of ${gp || 0} games (${Math.round(
              rawGoalGameRate * 100
            )}%) with ${shotsPerGame.toFixed(1)} shots/G.`,
          };

  const recentPulse = last10.map((g) => ({
    date: g.gameDate,
    opponent: g.opponent,
    homeAway: g.homeAway,
    goals: g.goals,
    shots: g.shots,
    toi: formatSecondsToToi(g.toiSeconds),
    scored: g.goals >= 1,
    multiGoal: g.goals >= 2,
  }));

  return {
    winProbability,
    healthyWinProb: round(healthyWinProb, 4),
    baseGoalGameProb: round(empiricalGoalGameProb, 4),
    expectedGoalGameProb: round(poissonGoalGameProb, 4),
    patternDelta: round(patternDelta, 4),
    edgeScore,
    stats: {
      gp: effectiveGp,
      goals: effectiveGoals,
      goalsPerGame: round(goalsPerGame, 3),
      goalGames,
      goalGameRate: round(rawGoalGameRate, 3),
      multiGoalGames,
      shotsPerGame: round(shotsPerGame, 2),
      l5ShotsPerGame: round(l5ShotsPerGame, 2),
      shootingPct: round(shootingPct, 1),
      avgToi: formatSecondsToToi(avgToiSeconds),
      l5Toi: formatSecondsToToi(l5ToiSeconds),
      l5Goals,
      l5GoalGames,
      l5Games: last5.length,
      l10Goals,
      l10GoalGames,
      l10Games: last10.length,
    },
    patterns: {
      currentGoalStreak,
      currentDrought,
      daysRest,
      isBackToBack,
      repeatAfterGoal: {
        hits: afterGoalHits,
        opportunities: afterGoalOpp,
        rawRate: repeatRawRate !== null ? round(repeatRawRate, 3) : null,
        smoothedRate: round(repeatSmoothed, 3),
        lift: round(repeatLift, 3),
        active: currentGoalStreak >= 1,
      },
      droughtBounceBack: {
        threshold: useDrought3 ? 3 : 2,
        hits: droughtHits,
        opportunities: droughtOpp,
        rawRate: droughtRawRate !== null ? round(droughtRawRate, 3) : null,
        smoothedRate: round(droughtSmoothed, 3),
        lift: round(droughtLift, 3),
        active: currentDrought >= 2 && stillShooting,
      },
      venueSplit: {
        tonight: targetVenue,
        homeRate: homeRate !== null ? round(homeRate, 3) : null,
        homeGames: homeLogs.length,
        awayRate: awayRate !== null ? round(awayRate, 3) : null,
        awayGames: awayLogs.length,
        tonightLift: round(venueLift, 3),
      },
      shotSurgePct: Math.round(shotSurgeRatio * 100),
      toiSurgePct: Math.round(toiSurgeRatio * 100),
      opponentGaa: round(effectiveOppGaa, 2),
      leagueAvgGaa: round(leagueAvgGaa, 2),
    },
    injury: {
      severity,
      status: injury?.status || 'Active',
      detail: injury?.detail || '',
      source: injury?.source || 'Verified',
    },
    primarySignal,
    signals: signals.slice(0, 4),
    recentPulse,
  };
}
