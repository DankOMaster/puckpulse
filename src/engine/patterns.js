import { clamp, daysBetweenDates, formatSecondsToToi } from './normalize.js';

/**
 * Default calibrated weights for PuckPulse's causal Goal Pattern Engine.
 * All probability adjustments operate cleanly in log-odds space so probabilities
 * always stay bounded in (0, 1) and compose multiplicatively.
 */
export const DEFAULT_WEIGHTS = {
  // Empirical Bayes prior for base goal-game probability
  basePriorMean: 0.22,
  basePriorGames: 5,

  // Smoothing pseudocounts for conditional patterns
  repeatPriorWeight: 5,
  droughtPriorWeight: 6,
  venuePriorWeight: 8,
  l5PriorWeight: 6,

  // Log-odds scaling factors (auditable & tunable via walk-forward backtest)
  repeatWeight: 2.6,
  streakExtensionWeight: 0.9,
  droughtBounceWeight: 2.2,
  recentFormWeight: 0.95,
  shotSurgeWeight: 0.5,
  toiSurgeWeight: 0.4,
  venueWeight: 1.15,
  opponentGaaWeight: 0.42,
  backToBackPenalty: -0.09,
  pp1Bonus: 0.08,
  evLine1Bonus: 0.07,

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
 * Analyze a player's chronological game log (oldest -> newest) and tonight's context
 * to compute their goal-scoring patterns, win probability (1+ goal), and signals.
 */
export function analyzePlayerPatterns({
  gameLog = [],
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
  // Separate current-season display stats from full pattern history (which may include prior season if < 12 GP)
  const currentLogs = gameLog.filter((g) => !g.isPriorSeason);
  const statLogs = currentLogs.length > 0 ? currentLogs : gameLog;
  const patternLogs = gameLog;

  const gp = statLogs.length;
  const totalGoals = statLogs.reduce((sum, g) => sum + (Number(g.goals) || 0), 0);
  const goalGames = statLogs.reduce((sum, g) => sum + (g.goals >= 1 ? 1 : 0), 0);
  const multiGoalGames = statLogs.reduce((sum, g) => sum + (g.goals >= 2 ? 1 : 0), 0);
  const totalShots = statLogs.reduce((sum, g) => sum + (Number(g.shots) || 0), 0);
  const totalToi = statLogs.reduce((sum, g) => sum + (Number(g.toiSeconds) || 0), 0);

  // Fallback to feed stats if game log was temporarily unavailable
  const fallbackGp = feedStats?.gp || 0;
  const fallbackGoals = feedStats?.goals || 0;
  const effectiveGp = gp > 0 ? gp : fallbackGp;
  const effectiveGoals = gp > 0 ? totalGoals : fallbackGoals;

  const goalsPerGame = effectiveGp > 0 ? effectiveGoals / effectiveGp : 0;
  const rawGoalGameRate =
    gp > 0
      ? goalGames / gp
      : effectiveGp > 0
        ? clamp(goalsPerGame * 0.86, 0, 0.78)
        : weights.basePriorMean;
  const shotsPerGame =
    gp > 0 ? totalShots / gp : Number(feedStats?.shotsPerGame) || 0;
  const shootingPct =
    totalShots > 0 ? (totalGoals / totalShots) * 100 : 0;
  const avgToiSeconds = gp > 0 ? totalToi / gp : 0;

  // Empirical-Bayes base probability of scoring 1+ goal in any game
  const patternGp = patternLogs.length;
  const patternGoalGames = patternLogs.reduce(
    (sum, g) => sum + (g.goals >= 1 ? 1 : 0),
    0
  );
  const baseProb =
    patternGp > 0
      ? (patternGoalGames + weights.basePriorGames * weights.basePriorMean) /
        (patternGp + weights.basePriorGames)
      : clamp(
          (effectiveGoals * 0.86 + weights.basePriorGames * weights.basePriorMean) /
            (effectiveGp + weights.basePriorGames),
          0.05,
          0.75
        );

  // Last 5 & Last 10 recent windows (from chronological patternLogs)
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

  // Active streak / drought lengths at end of chronological log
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

  // ---- Pattern 1: Post-Goal Momentum (Markov Repeat Rate: P(Score | Scored Last Game)) ----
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
    (afterGoalHits + weights.repeatPriorWeight * baseProb) /
    (afterGoalOpp + weights.repeatPriorWeight);
  const repeatLift = repeatSmoothed - baseProb;

  const streak2Smoothed =
    (after2StreakHits + weights.repeatPriorWeight * baseProb) /
    (after2StreakOpp + weights.repeatPriorWeight);
  const streak2Lift = streak2Smoothed - baseProb;

  // Choose drought bucket matching current drought (3+ if >=3 and enough samples, else 2+)
  const useDrought3 = currentDrought >= 3 && afterDrought3Opp >= 3;
  const droughtOpp = useDrought3 ? afterDrought3Opp : afterDrought2Opp;
  const droughtHits = useDrought3 ? afterDrought3Hits : afterDrought2Hits;
  const droughtRawRate = droughtOpp > 0 ? droughtHits / droughtOpp : null;
  const droughtSmoothed =
    (droughtHits + weights.droughtPriorWeight * baseProb) /
    (droughtOpp + weights.droughtPriorWeight);
  const droughtLift = droughtSmoothed - baseProb;

  // ---- Pattern 2: Home / Away Venue Split ----
  const targetVenue = matchup?.homeAway || null;
  const homeLogs = patternLogs.filter((g) => g.homeAway === 'HOME');
  const awayLogs = patternLogs.filter((g) => g.homeAway === 'AWAY');
  const homeGoalGames = homeLogs.filter((g) => g.goals >= 1).length;
  const awayGoalGames = awayLogs.filter((g) => g.goals >= 1).length;
  const homeRate = homeLogs.length > 0 ? homeGoalGames / homeLogs.length : null;
  const awayRate = awayLogs.length > 0 ? awayGoalGames / awayLogs.length : null;

  let venueSmoothed = baseProb;
  let venueGames = 0;
  let venueHits = 0;
  if (targetVenue === 'HOME') {
    venueGames = homeLogs.length;
    venueHits = homeGoalGames;
    venueSmoothed =
      (venueHits + weights.venuePriorWeight * baseProb) /
      (venueGames + weights.venuePriorWeight);
  } else if (targetVenue === 'AWAY') {
    venueGames = awayLogs.length;
    venueHits = awayGoalGames;
    venueSmoothed =
      (venueHits + weights.venuePriorWeight * baseProb) /
      (venueGames + weights.venuePriorWeight);
  }
  const venueLift = venueSmoothed - baseProb;

  // ---- Pattern 3: Recent Form (L5) + Shot Volume & TOI Surge ----
  const l5Smoothed =
    (l5GoalGames + weights.l5PriorWeight * baseProb) /
    (last5.length + weights.l5PriorWeight);
  const formLift = l5Smoothed - baseProb;

  const shotSurgeRatio =
    shotsPerGame >= 0.8 && last5.length >= 3
      ? clamp((l5ShotsPerGame - shotsPerGame) / shotsPerGame, -0.5, 0.75)
      : 0;
  const toiSurgeRatio =
    avgToiSeconds >= 300 && last5.length >= 3
      ? clamp((l5ToiSeconds - avgToiSeconds) / avgToiSeconds, -0.35, 0.45)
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

  // ---- Combine in Log-Odds Space ----
  const baseLogOdds = logit(baseProb);
  let deltaLogOdds = 0;
  const signals = [];

  // 1. Active Post-Goal Momentum or Streak Extension
  if (currentGoalStreak >= 1 && afterGoalOpp >= 2) {
    const repeatContrib = clamp(repeatLift * weights.repeatWeight, -0.35, 0.45);
    deltaLogOdds += repeatContrib;

    if (repeatLift >= 0.025) {
      signals.push({
        code: 'REPEAT_SCORER',
        label: `Hot After Goal (${Math.round(repeatSmoothed * 100)}%)`,
        shortLabel: 'Hot Repeat',
        tone: 'positive',
        impact: repeatContrib,
        detail: `Scored in ${afterGoalHits}/${afterGoalOpp} games right after scoring (${Math.round(
          (repeatRawRate || 0) * 100
        )}% raw vs ${Math.round(baseProb * 100)}% base).`,
      });
    } else if (repeatLift <= -0.03 && afterGoalOpp >= 4) {
      signals.push({
        code: 'POST_GOAL_COOLDOWN',
        label: 'Post-Goal Cooldown',
        shortLabel: 'Cooldown',
        tone: 'caution',
        impact: repeatContrib,
        detail: `Historically cools off after scoring (${afterGoalHits}/${afterGoalOpp} repeat rate vs ${Math.round(
          baseProb * 100
        )}% base).`,
      });
    }
  }

  if (currentGoalStreak >= 2 && after2StreakOpp >= 2) {
    const streakContrib = clamp(
      streak2Lift * weights.streakExtensionWeight,
      -0.15,
      0.22
    );
    deltaLogOdds += streakContrib;
    signals.push({
      code: 'ACTIVE_STREAK',
      label: `${currentGoalStreak}-Game Goal Streak`,
      shortLabel: `${currentGoalStreak}G Streak`,
      tone: 'positive',
      impact: streakContrib,
      detail: `Active ${currentGoalStreak}-game scoring streak (${l5Goals}G in last ${last5.length} games).`,
    });
  }

  // 2. Active Drought Bounce-Back
  if (currentDrought >= 2 && droughtOpp >= 3) {
    const droughtContrib = clamp(
      droughtLift * weights.droughtBounceWeight,
      -0.25,
      0.35
    );
    deltaLogOdds += droughtContrib;

    if (droughtLift >= 0.025) {
      signals.push({
        code: 'BOUNCE_BACK',
        label: `Bounce-Back (${Math.round(droughtSmoothed * 100)}%)`,
        shortLabel: 'Bounce-Back',
        tone: 'positive',
        impact: droughtContrib,
        detail: `On a ${currentDrought}G drought; scored in ${droughtHits}/${droughtOpp} games (${Math.round(
          (droughtRawRate || 0) * 100
        )}%) after ${useDrought3 ? '3+' : '2+'} scoreless games.`,
      });
    }
  }

  // 3. Recent Form (L5)
  const formContrib = clamp(formLift * weights.recentFormWeight, -0.25, 0.3);
  deltaLogOdds += formContrib;

  // 4. Shot Volume & Ice-Time Surge (Leading Indicators — relative to player's own baseline)
  const shotContrib = clamp(shotSurgeRatio * weights.shotSurgeWeight, -0.18, 0.3);
  const toiContrib = clamp(toiSurgeRatio * weights.toiSurgeWeight, -0.14, 0.18);
  deltaLogOdds += shotContrib + toiContrib;

  if (shotSurgeRatio >= 0.18 && l5ShotsPerGame >= 2.5) {
    signals.push({
      code: 'SHOT_SURGE',
      label: `Shot Surge (${l5ShotsPerGame.toFixed(1)}/G)`,
      shortLabel: 'Shot Surge',
      tone: 'positive',
      impact: shotContrib,
      detail: `Averaging ${l5ShotsPerGame.toFixed(1)} shots over L5 vs ${shotsPerGame.toFixed(
        1
      )} season average (+${Math.round(shotSurgeRatio * 100)}%).`,
    });
  } else if (toiSurgeRatio >= 0.09 && l5ToiSeconds >= 900) {
    signals.push({
      code: 'TOI_SURGE',
      label: `Ice Time Up (${formatSecondsToToi(l5ToiSeconds)})`,
      shortLabel: 'TOI Up',
      tone: 'positive',
      impact: toiContrib,
      detail: `L5 ice time jumped to ${formatSecondsToToi(
        l5ToiSeconds
      )} vs ${formatSecondsToToi(avgToiSeconds)} season average.`,
    });
  }

  // 5. Home / Away Split
  if (targetVenue && venueGames >= 5) {
    const venueContrib = clamp(venueLift * weights.venueWeight, -0.22, 0.25);
    deltaLogOdds += venueContrib;
    if (venueLift >= 0.035) {
      signals.push({
        code: 'VENUE_SPLIT',
        label: `${targetVenue === 'HOME' ? 'Home' : 'Road'} Edge (${Math.round(
          (venueHits / venueGames) * 100
        )}%)`,
        shortLabel: targetVenue === 'HOME' ? 'Home Edge' : 'Road Edge',
        tone: 'positive',
        impact: venueContrib,
        detail: `Scored in ${venueHits}/${venueGames} ${targetVenue.toLowerCase()} games vs ${Math.round(
          baseProb * 100
        )}% overall.`,
      });
    } else if (venueLift <= -0.04) {
      signals.push({
        code: 'VENUE_COLD',
        label: `Cold ${targetVenue === 'HOME' ? 'at Home' : 'on Road'}`,
        shortLabel: targetVenue === 'HOME' ? 'Home Dip' : 'Road Dip',
        tone: 'caution',
        impact: venueContrib,
        detail: `Only ${venueHits}/${venueGames} scoring games ${
          targetVenue === 'HOME' ? 'at home' : 'on the road'
        }.`,
      });
    }
  }

  // 6. Opponent Matchup GAA
  const oppContrib = clamp(oppGaaDelta * weights.opponentGaaWeight, -0.32, 0.34);
  deltaLogOdds += oppContrib;
  if (oppGaaDelta >= 0.28) {
    signals.push({
      code: 'SOFT_MATCHUP',
      label: `Soft Opp (${effectiveOppGaa.toFixed(2)} GAA)`,
      shortLabel: `${effectiveOppGaa.toFixed(2)} GAA`,
      tone: 'positive',
      impact: oppContrib,
      detail: `Facing ${matchup?.opponent || 'opponent'} allowing ${effectiveOppGaa.toFixed(
        2
      )} GA/GP (league avg ${leagueAvgGaa.toFixed(2)}).`,
    });
  } else if (oppGaaDelta <= -0.32) {
    signals.push({
      code: 'TOUGH_MATCHUP',
      label: `Tough Opp (${effectiveOppGaa.toFixed(2)} GAA)`,
      shortLabel: 'Tough D',
      tone: 'caution',
      impact: oppContrib,
      detail: `Facing ${matchup?.opponent || 'opponent'} allowing only ${effectiveOppGaa.toFixed(
        2
      )} GA/GP.`,
    });
  }

  // 7. Back-to-Back Fatigue
  if (isBackToBack) {
    deltaLogOdds += weights.backToBackPenalty;
    signals.push({
      code: 'BACK_TO_BACK',
      label: 'Back-to-Back (0d Rest)',
      shortLabel: 'B2B',
      tone: 'caution',
      impact: weights.backToBackPenalty,
      detail: `Played yesterday (${lastLog.gameDate}); 0 days rest.`,
    });
  }

  // 8. Deployment context (if provided by feed)
  if (String(ppLine || '').toUpperCase() === 'PP1') {
    deltaLogOdds += weights.pp1Bonus;
  }
  if (String(evLine || '').toUpperCase() === 'F1') {
    deltaLogOdds += weights.evLine1Bonus;
  }

  // 9. Consistency vs Hat-Trick Inflation insight
  if (gp >= 10 && goalsPerGame >= 0.28 && rawGoalGameRate / goalsPerGame <= 0.72) {
    signals.push({
      code: 'MULTI_GOAL_VOLATILITY',
      label: 'Hat-Trick Skewed',
      shortLabel: 'Streaky',
      tone: 'caution',
      impact: -0.02,
      detail: `${multiGoalGames} multi-goal games inflate G/GP (${goalsPerGame.toFixed(
        2
      )}); only scored in ${goalGames}/${gp} games (${Math.round(
        rawGoalGameRate * 100
      )}%).`,
    });
  }

  // Raw healthy probability before injury gate
  const healthyWinProb = clamp(sigmoid(baseLogOdds + deltaLogOdds), 0.02, 0.85);
  const patternDelta = healthyWinProb - baseProb;

  // Hard Injury & Availability Gate
  const severity = injury?.severity || 'HEALTHY';
  let availabilityMultiplier = 1.0;
  if (severity === 'OUT') {
    availabilityMultiplier = 0;
  } else if (severity === 'DTD') {
    availabilityMultiplier = weights.dtdAvailabilityMultiplier;
  }

  const winProbability = round(healthyWinProb * availabilityMultiplier, 4);
  const edgeScore = Math.round(clamp(winProbability * 155, 0, 99));

  // Sort signals by absolute impact descending
  signals.sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact));

  const primarySignal =
    severity === 'OUT'
      ? {
          code: 'INJURED_OUT',
          label: `Avoid: ${injury.status || 'Out'}`,
          shortLabel: 'OUT',
          tone: 'danger',
          impact: -1,
          detail: injury.detail || 'Listed Out / IR.',
        }
      : severity === 'DTD'
        ? {
            code: 'INJURED_DTD',
            label: `Caution: ${injury.status || 'DTD'}`,
            shortLabel: 'DTD',
            tone: 'caution',
            impact: -0.45,
            detail: injury.detail || 'Day-to-Day / monitor warmups.',
          }
        : signals[0] || {
            code: 'STEADY_BASE',
            label: `Steady ${Math.round(baseProb * 100)}% Rate`,
            shortLabel: 'Steady',
            tone: 'neutral',
            impact: 0,
            detail: `Consistent ${goalGames}/${gp || 0} scoring-game baseline with no extreme pattern swings.`,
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
    baseGoalGameProb: round(baseProb, 4),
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
        active: currentDrought >= 2,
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
    signals: signals.slice(0, 5),
    recentPulse,
  };
}
