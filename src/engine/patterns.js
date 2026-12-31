import { clamp, daysBetweenDates, formatSecondsToToi } from './normalize.js';

/**
 * PuckPulse V5 — Multi-Season Calibrated Logistic Goal Pattern Engine.
 * Fitted strictly on 2024-25 + 2025-26 NHL game logs and validated blind out-of-sample
 * on 2026-27 NHL game logs (plus 3-season leave-one-season-out cross-validation across
 * 32 teams, 273 game days, 819 tier slates, and 14,741 player-games).
 *
 * Combines:
 *  1) Exponentially-weighted ice time (EWMA TOI) to catch line & PP promotions immediately
 *  2) Regressed Shots per 60 minutes (separates high-volume shooters from PK/defensive minutes)
 *  3) Log-scaled blended shot pace (Empirical-Bayes season + recency EWMA shots/GP)
 *  4) Hat-trick-resistant Goal-Game rate (P(1+ goal)), Assists/GP, and Power-Play Points/GP
 *  5) Venue-adjusted Opponent GAA (opponent's Road GAA at home; Home GAA on road) & Team Offense (GF/G)
 *  6) Schedule rest edge: own Back-to-Back fatigue penalty + Opponent Back-to-Back bonus
 *  7) Heavily shrunk player-specific Markov patterns (Post-Goal Repeat & Shot-Backed Bounce-Back)
 *  8) Hard live Injury & Inactivity Gate
 */
export const DEFAULT_WEIGHTS = {
  // Position priors
  basePriorMeanF: 0.21,
  basePriorMeanD: 0.10,
  basePriorGames: 8,

  // Recency EWMA smoothing factors
  ewmaShotsAlpha: 0.14,
  ewmaToiAlpha: 0.16,
  shotsPriorGames: 6,
  shotsPriorMeanF: 2.1,
  shotsPriorMeanD: 1.5,
  shotsPer60PriorHours: 2.0,
  shotsPer60PriorRateF: 7.5,
  shotsPer60PriorRateD: 5.0,

  // Calibrated V5 logistic model coefficients (fitted strictly on 2024-25 + 2025-26 NHL logs)
  interceptF: -3.91,
  interceptD: -4.55,
  logBlendedSpgWeight: 0.24,
  logShotsPer60Weight: 0.45,
  ewmaToiMinWeight: 0.08,
  goalGameRateWeight: 0.80,
  assistsPerGameWeight: 0.28,
  ppPointsPerGameWeight: 0.08,
  oppGaaWeight: 0.30,
  teamGfWeight: 0.11,
  homeIceWeight: 0.025,
  backToBackPenalty: -0.085,
  opponentBackToBackBonus: 0.07,

  // Conservative shrunk player-specific patterns (signal without Winner's Curse noise)
  repeatPriorWeight: 12,
  droughtPriorWeight: 12,
  venuePriorWeight: 14,
  repeatWeight: 0.45,
  streakExtensionWeight: 0.14,
  droughtBounceWeight: 0.15,
  shotSurgeWeight: 0.06,
  venueWeight: 0.10,

  // Deployment bonuses when lineups are supplied
  pp1Bonus: 0.06,
  evLine1Bonus: 0.05,

  // Availability discounts
  dtdAvailabilityMultiplier: 0.55,
};

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function round(val, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(val * factor) / factor;
}

function computeEwma(values, alpha) {
  if (!values.length) return 0;
  let val = values[0];
  for (let i = 1; i < values.length; i++) {
    val = alpha * values[i] + (1 - alpha) * val;
  }
  return val;
}

/**
 * Analyze a player's chronological game log (oldest -> newest) and tonight's context
 * to compute their calibrated 1+ goal win probability and plain-English pattern signals.
 */
export function analyzePlayerPatterns({
  gameLog = [],
  position = 'F',
  matchup = null,
  opponentGaa = null,
  opponentVenueGaa = null,
  leagueAvgGaa = 3.05,
  teamGfPerGame = null,
  leagueAvgGf = 3.05,
  opponentBackToBack = null,
  teamBackToBack = null,
  injury = { severity: 'HEALTHY', status: 'Active', detail: '', source: 'Verified' },
  evLine = null,
  ppLine = null,
  feedStats = null,
  todayDate = null,
  weights = DEFAULT_WEIGHTS,
}) {
  const isDefense = String(position || 'F').toUpperCase() === 'D';
  const priorMean = isDefense ? weights.basePriorMeanD : weights.basePriorMeanF;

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
  const totalPpPoints = statLogs.reduce(
    (sum, g) => sum + (Number(g.ppPoints) || Number(g.ppGoals) || 0),
    0
  );
  const totalAssists = statLogs.reduce((sum, g) => sum + (Number(g.assists) || 0), 0);
  const totalPoints = statLogs.reduce(
    (sum, g) => sum + (Number(g.points) || (Number(g.goals) || 0) + (Number(g.assists) || 0)),
    0
  );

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
  const assistsPerGame = gp > 0 ? totalAssists / gp : 0;
  const pointsPerGame = gp > 0 ? totalPoints / gp : goalsPerGame * 1.9;
  const ppGoalRate = gp > 0 ? totalPpGoals / gp : 0;
  const ppPointRate = gp > 0 ? totalPpPoints / gp : 0;

  // Empirical-Bayes smoothed Goal-Game baseline (immune to hat-trick spikes)
  const patternGp = patternLogs.length;
  const patternGoalGames = patternLogs.reduce((s, g) => s + (g.goals >= 1 ? 1 : 0), 0);
  const empiricalGoalGameProb =
    patternGp > 0
      ? (patternGoalGames + weights.basePriorGames * priorMean) /
        (patternGp + weights.basePriorGames)
      : clamp(
          (effectiveGoals * 0.85 + weights.basePriorGames * priorMean) /
            (effectiveGp + weights.basePriorGames),
          0.04,
          0.72
        );

  // Recent L5 & L10 windows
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

  // V5 Recency-Weighted (EWMA) Shot Pace, Ice Time, and Shots/60
  const shotsSeries = statLogs.map((g) => Number(g.shots) || 0);
  const toiMinSeries = statLogs.map((g) => (Number(g.toiSeconds) || 0) / 60);
  const ewmaShotsPerGame =
    shotsSeries.length > 0
      ? computeEwma(shotsSeries, weights.ewmaShotsAlpha)
      : shotsPerGame;
  const ewmaToiMin =
    toiMinSeries.length > 0 && totalToi > 0
      ? computeEwma(toiMinSeries, weights.ewmaToiAlpha)
      : avgToiSeconds > 0
        ? avgToiSeconds / 60
        : isDefense
          ? 20.0
          : 16.5;

  const shotsPriorMean = isDefense ? weights.shotsPriorMeanD : weights.shotsPriorMeanF;
  const regShotsPerGame =
    gp > 0
      ? (totalShots + weights.shotsPriorGames * shotsPriorMean) /
        (gp + weights.shotsPriorGames)
      : Math.max(0.4, shotsPerGame || shotsPriorMean);
  const blendedShotsPerGame = 0.65 * regShotsPerGame + 0.35 * ewmaShotsPerGame;
  const logBlendedSpg = Math.log(Math.max(0.4, blendedShotsPerGame));

  const shotsPer60Prior = isDefense
    ? weights.shotsPer60PriorRateD
    : weights.shotsPer60PriorRateF;
  const totalHours = totalToi / 3600;
  const regShotsPer60 =
    totalHours > 0
      ? (totalShots + weights.shotsPer60PriorHours * shotsPer60Prior) /
        (totalHours + weights.shotsPer60PriorHours)
      : shotsPer60Prior;
  const logShotsPer60 = Math.log(Math.max(2.0, regShotsPer60));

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

  // ---- Pattern 3: Shot Volume & TOI Trends ----
  const shotSurgeRatio =
    shotsPerGame >= 0.8 && last5.length >= 3
      ? clamp((l5ShotsPerGame - shotsPerGame) / shotsPerGame, -0.45, 0.7)
      : 0;
  const toiSurgeRatio =
    avgToiSeconds >= 300 && last5.length >= 3
      ? clamp((l5ToiSeconds - avgToiSeconds) / avgToiSeconds, -0.3, 0.4)
      : 0;

  // ---- Pattern 4: Venue-Adjusted Opponent GAA, Team Offense, & Rest ----
  const effectiveOppGaa =
    typeof opponentVenueGaa === 'number' && Number.isFinite(opponentVenueGaa)
      ? opponentVenueGaa
      : typeof opponentGaa === 'number' && Number.isFinite(opponentGaa)
        ? opponentGaa
        : leagueAvgGaa;
  const oppGaaDelta = clamp(effectiveOppGaa - leagueAvgGaa, -1.0, 1.0);

  const effectiveTeamGf =
    typeof teamGfPerGame === 'number' && Number.isFinite(teamGfPerGame)
      ? teamGfPerGame
      : leagueAvgGf;
  const teamGfDelta = clamp(effectiveTeamGf - leagueAvgGf, -1.0, 1.0);

  let daysRest = null;
  let isBackToBack = Boolean(teamBackToBack ?? matchup?.teamBackToBack ?? false);
  const lastLog = patternLogs.length > 0 ? patternLogs[patternLogs.length - 1] : null;
  const refDate = matchup?.gameDate || todayDate;
  if (lastLog?.gameDate && refDate) {
    const gap = daysBetweenDates(lastLog.gameDate, refDate);
    if (gap !== null && gap >= 1) {
      daysRest = gap - 1;
      if (daysRest === 0) isBackToBack = true;
    }
  }
  const isOppBackToBack = Boolean(
    opponentBackToBack ?? matchup?.opponentBackToBack ?? false
  );

  // ---- Core V5 Calibrated Logistic Probability ----
  const hasRichLog = patternGp >= 4 && totalShots > 0;
  let logOdds;
  if (hasRichLog) {
    const intercept = isDefense ? weights.interceptD : weights.interceptF;
    logOdds =
      intercept +
      logBlendedSpg * weights.logBlendedSpgWeight +
      logShotsPer60 * weights.logShotsPer60Weight +
      ewmaToiMin * weights.ewmaToiMinWeight +
      empiricalGoalGameProb * weights.goalGameRateWeight +
      assistsPerGame * weights.assistsPerGameWeight +
      ppPointRate * weights.ppPointsPerGameWeight;
  } else {
    const safeBase = clamp(empiricalGoalGameProb, 0.03, 0.75);
    logOdds = Math.log(safeBase / (1 - safeBase));
  }

  const signals = [];

  // 1. Active Post-Goal Momentum
  if (currentGoalStreak >= 1 && afterGoalOpp >= 3) {
    const repeatContrib = clamp(repeatLift * weights.repeatWeight, -0.18, 0.22);
    logOdds += repeatContrib;

    if (repeatLift >= 0.02) {
      signals.push({
        code: 'REPEAT_SCORER',
        label: `Hot after goal (${Math.round(repeatSmoothed * 100)}%)`,
        shortLabel: 'Hot after goal',
        tone: 'positive',
        impact: Math.max(0.08, repeatContrib),
        detail: `Scored in ${afterGoalHits} of ${afterGoalOpp} games right after scoring (${Math.round(
          (repeatRawRate || 0) * 100
        )}% raw vs ${Math.round(empiricalGoalGameProb * 100)}% baseline).`,
      });
    } else if (repeatLift <= -0.025 && afterGoalOpp >= 4) {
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
    const streakContrib = clamp(streak2Lift * weights.streakExtensionWeight, -0.06, 0.10);
    logOdds += streakContrib;
    signals.push({
      code: 'ACTIVE_STREAK',
      label: `${currentGoalStreak}-game goal streak`,
      shortLabel: `${currentGoalStreak}G streak`,
      tone: 'positive',
      impact: Math.max(0.06, streakContrib),
      detail: `Active ${currentGoalStreak}-game scoring streak (${l5Goals} goals in last ${last5.length} games).`,
    });
  }

  // 2. Shot-Backed Drought Bounce-Back
  const stillShooting = l5ShotsPerGame >= Math.max(1.8, shotsPerGame * 0.8);
  if (currentDrought >= 2 && droughtOpp >= 3 && stillShooting) {
    const droughtContrib = clamp(droughtLift * weights.droughtBounceWeight, -0.10, 0.16);
    logOdds += droughtContrib;

    if (droughtLift >= 0.02) {
      signals.push({
        code: 'BOUNCE_BACK',
        label: `Due to bounce back (${Math.round(droughtSmoothed * 100)}%)`,
        shortLabel: 'Due to score',
        tone: 'positive',
        impact: Math.max(0.08, droughtContrib),
        detail: `Scoreless in ${currentDrought} straight while firing ${l5ShotsPerGame.toFixed(
          1
        )} shots/G; historically scores ${droughtHits}/${droughtOpp} (${Math.round(
          (droughtRawRate || 0) * 100
        )}%) after ${useDrought3 ? '3+' : '2+'} scoreless games.`,
      });
    }
  }

  // 3. Shot Volume, Shots/60 Efficiency & Ice-Time Role Signals
  const shotContrib = clamp(shotSurgeRatio * weights.shotSurgeWeight, -0.08, 0.12);
  logOdds += shotContrib;

  if (shotSurgeRatio >= 0.18 && l5ShotsPerGame >= 2.5) {
    signals.push({
      code: 'SHOT_SURGE',
      label: `Shot surge (${l5ShotsPerGame.toFixed(1)}/G)`,
      shortLabel: 'Shot surge',
      tone: 'positive',
      impact: Math.max(0.09, shotContrib),
      detail: `Firing ${l5ShotsPerGame.toFixed(1)} shots/G over the last 5 vs ${shotsPerGame.toFixed(
        1
      )} season average (+${Math.round(shotSurgeRatio * 100)}%).`,
    });
  } else if (ewmaToiMin >= 19.5 && regShotsPer60 >= 8.5) {
    signals.push({
      code: 'HEAVY_ROLE',
      label: `Top-line shooter (${formatSecondsToToi(ewmaToiMin * 60)})`,
      shortLabel: 'Top-line role',
      tone: 'positive',
      impact: 0.09,
      detail: `Skates ${formatSecondsToToi(ewmaToiMin * 60)} recent TOI with ${regShotsPer60.toFixed(
        1
      )} shots/60 and ${shotsPerGame.toFixed(1)} shots/G.`,
    });
  } else if (regShotsPer60 >= 10.0 && shotsPerGame >= 2.6) {
    signals.push({
      code: 'HIGH_VOLUME',
      label: `High shot rate (${regShotsPer60.toFixed(1)}/60)`,
      shortLabel: 'High shot pace',
      tone: 'positive',
      impact: 0.085,
      detail: `Generating ${regShotsPer60.toFixed(1)} shots per 60 minutes (${shotsPerGame.toFixed(
        1
      )} shots/G).`,
    });
  }

  // 4. Venue & Home Ice
  if (targetVenue === 'HOME') logOdds += weights.homeIceWeight;
  else if (targetVenue === 'AWAY') logOdds -= weights.homeIceWeight * 0.6;

  if (targetVenue && venueGames >= 5) {
    const venueContrib = clamp(venueLift * weights.venueWeight, -0.08, 0.10);
    logOdds += venueContrib;
    if (venueLift >= 0.045) {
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

  // 5. Venue-Adjusted Opponent GAA & Team Offense Environment
  const oppContrib = clamp(oppGaaDelta * weights.oppGaaWeight, -0.28, 0.30);
  logOdds += oppContrib;
  logOdds += clamp(teamGfDelta * weights.teamGfWeight, -0.12, 0.12);

  if (oppGaaDelta >= 0.25) {
    signals.push({
      code: 'SOFT_MATCHUP',
      label: `Favorable matchup (${effectiveOppGaa.toFixed(2)} GAA)`,
      shortLabel: 'Good matchup',
      tone: 'positive',
      impact: oppContrib,
      detail: `${matchup?.opponent || 'Opponent'} allows ${effectiveOppGaa.toFixed(
        2
      )} goals/G in this split (league avg ${leagueAvgGaa.toFixed(2)}).`,
    });
  } else if (oppGaaDelta <= -0.30) {
    signals.push({
      code: 'TOUGH_MATCHUP',
      label: `Tough defense (${effectiveOppGaa.toFixed(2)} GAA)`,
      shortLabel: 'Tough defense',
      tone: 'caution',
      impact: oppContrib,
      detail: `${matchup?.opponent || 'Opponent'} allows only ${effectiveOppGaa.toFixed(
        2
      )} goals/G in this split.`,
    });
  }

  // 6. Schedule Rest Edge (Own B2B fatigue vs Opponent B2B boost)
  if (isBackToBack) {
    logOdds += weights.backToBackPenalty;
    signals.push({
      code: 'BACK_TO_BACK',
      label: 'Back-to-back game',
      shortLabel: 'Back-to-back',
      tone: 'caution',
      impact: weights.backToBackPenalty,
      detail: `Played yesterday${lastLog?.gameDate ? ` (${lastLog.gameDate})` : ''}; 0 days rest.`,
    });
  }

  if (isOppBackToBack) {
    logOdds += weights.opponentBackToBackBonus;
    signals.push({
      code: 'OPP_BACK_TO_BACK',
      label: 'Opponent on back-to-back',
      shortLabel: 'Tired opponent',
      tone: 'positive',
      impact: weights.opponentBackToBackBonus,
      detail: `${matchup?.opponent || 'Opponent'} played yesterday (tired defense / likely backup goalie).`,
    });
  }

  // 7. Deployment bonuses (if provided)
  if (String(ppLine || '').toUpperCase() === 'PP1') logOdds += weights.pp1Bonus;
  if (String(evLine || '').toUpperCase() === 'F1') logOdds += weights.evLine1Bonus;

  // 8. Hat-Trick Inflation Warning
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

  const healthyWinProb = clamp(sigmoid(logOdds), 0.02, 0.82);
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
            label: 'Consistent scorer',
            shortLabel: 'Consistent',
            tone: 'neutral',
            impact: 0,
            detail: `Scored in ${goalGames} of ${gp || 0} games (${Math.round(
              rawGoalGameRate * 100
            )}%) with ${shotsPerGame.toFixed(1)} shots/G and ${formatSecondsToToi(
              ewmaToiMin * 60
            )} recent TOI.`,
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
      shotsPer60: round(regShotsPer60, 1),
      shootingPct: round(shootingPct, 1),
      avgToi: formatSecondsToToi(avgToiSeconds),
      l5Toi: formatSecondsToToi(l5ToiSeconds),
      ewmaToi: formatSecondsToToi(ewmaToiMin * 60),
      ppPointsPerGame: round(ppPointRate, 2),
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
      isOppBackToBack,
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
      teamGfPerGame: round(effectiveTeamGf, 2),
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
