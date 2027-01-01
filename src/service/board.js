import { getHockeyDayET } from '../engine/normalize.js';
import { analyzePlayerPatterns } from '../engine/patterns.js';
import {
  fetchNhlSchedule,
  fetchTeamGaaMap,
  fetchPlayerGameLog,
  getNhlSeasonIdForDate,
  mapWithConcurrency,
} from '../providers/nhl.js';
import { fetchNhlInjuries, resolvePlayerInjury } from '../providers/injuries.js';
import { loadPickLists } from '../providers/tims-lists.js';

/**
 * Build the complete PuckPulse daily 3-list board:
 *  - Fetches today's NHL schedule, standings (opponent GAA), live injuries, and 3 pick lists.
 *  - Enriches every player with their real NHL chronological game log.
 *  - Runs the causal Goal Pattern Engine and ranks each list with healthy top picks first.
 */
export async function buildDailyBoard({
  date = getHockeyDayET(),
  listMode = 'auto',
  manualInput = null,
  fetcher = fetch,
  kv = null,
} = {}) {
  const startedAt = Date.now();

  // Step 1: Parallel fetch schedule, opponent GAA standings, and live ESPN injuries
  const [schedule, gaaData, injuryIndex] = await Promise.all([
    fetchNhlSchedule(date, fetcher),
    fetchTeamGaaMap(fetcher).catch(() => ({
      teamGaa: new Map(),
      leagueAvgGaa: 3.05,
      leagueAvgGf: 3.05,
    })),
    fetchNhlInjuries(fetcher),
  ]);

  const playingTeams = [...schedule.teamMatchups.keys()];

  // Honest off-day empty state if no NHL games scheduled today (unless manual lists provided)
  if (schedule.games.length === 0 && !manualInput) {
    return {
      date: schedule.date,
      generatedAt: new Date().toISOString(),
      buildMs: Date.now() - startedAt,
      noGamesToday: true,
      nextGameDate: schedule.nextGameDate,
      source: 'nhl-schedule',
      sourceLabel: 'No NHL Games Scheduled Today',
      injuryFeedStatus: injuryIndex.sourceStatus,
      leagueAvgGaa: gaaData.leagueAvgGaa,
      games: [],
      warnings: [],
      recommendedTicket: { 1: null, 2: null, 3: null },
      lists: { 1: [], 2: [], 3: [] },
    };
  }

  // Step 2: Load the 3 pick lists via pluggable provider
  const listResult = await loadPickLists({
    mode: listMode,
    manualInput,
    playingTeams,
    fetcher,
    kv,
  });

  // Deduplicate NHL player IDs across the 3 lists so each player's game log is fetched once
  const allEntries = [
    ...listResult.lists[1],
    ...listResult.lists[2],
    ...listResult.lists[3],
  ];
  const uniqueIds = [
    ...new Set(allEntries.map((p) => p.playerId).filter((id) => Number.isFinite(id) && id > 0)),
  ];

  // Step 3: Fetch official NHL game logs concurrently using direct season URL (zero 307 redirects)
  const seasonId = getNhlSeasonIdForDate(schedule.date);
  const gameLogMap = new Map();
  await mapWithConcurrency(uniqueIds, 8, async (playerId) => {
    try {
      const logResult = await fetchPlayerGameLog(playerId, fetcher, {
        seasonId,
        includePriorSeason: false,
      });
      gameLogMap.set(playerId, logResult);
    } catch {
      gameLogMap.set(playerId, { gameLog: [], seasonId, currentSeasonGames: 0 });
    }
  });

  // Step 4: Score every player across Lists 1, 2, 3
  const rankedLists = { 1: [], 2: [], 3: [] };
  const warnings = [];
  const recommendedTicket = { 1: null, 2: null, 3: null };

  for (const listNum of [1, 2, 3]) {
    const evaluated = listResult.lists[listNum].map((entry) => {
      const logBundle = entry.playerId ? gameLogMap.get(entry.playerId) : null;
      const gameLog = logBundle?.gameLog || [];
      const matchup = schedule.teamMatchups.get(entry.team) || null;
      const oppInfo = matchup?.opponent ? gaaData.teamGaa.get(matchup.opponent) : null;
      const ownTeamInfo = entry.team ? gaaData.teamGaa.get(entry.team) : null;
      // When player is HOME, opponent is playing on the ROAD (and vice versa)
      const opponentVenueGaa = oppInfo
        ? matchup?.homeAway === 'HOME'
          ? oppInfo.roadGaa ?? oppInfo.gaa
          : matchup?.homeAway === 'AWAY'
            ? oppInfo.homeGaa ?? oppInfo.gaa
            : oppInfo.gaa
        : null;

      const injury = resolvePlayerInjury({
        playerName: entry.name,
        team: entry.team,
        injuryIndex,
        feedWarning: entry.feedWarning,
        gameLog,
        todayDate: schedule.date,
      });

      const analysis = analyzePlayerPatterns({
        gameLog,
        position: entry.position,
        matchup,
        opponentGaa: oppInfo?.gaa ?? null,
        opponentVenueGaa,
        leagueAvgGaa: gaaData.leagueAvgGaa,
        teamGfPerGame: ownTeamInfo?.goalsForPerGame ?? null,
        leagueAvgGf: gaaData.leagueAvgGf ?? gaaData.leagueAvgGaa,
        opponentBackToBack: Boolean(matchup?.opponentBackToBack),
        teamBackToBack: Boolean(matchup?.teamBackToBack),
        injury,
        evLine: entry.evLine,
        ppLine: entry.ppLine,
        feedStats: entry.feedStats,
        todayDate: schedule.date,
      });

      const playerRow = {
        id: entry.playerId || `${entry.team || 'NHL'}-${entry.name.toLowerCase().replace(/\s+/g, '-')}`,
        playerId: entry.playerId,
        listNumber: listNum,
        name: entry.name,
        team: entry.team,
        position: entry.position,
        evLine: entry.evLine,
        ppLine: entry.ppLine,
        nhlUrl: entry.playerId ? `https://www.nhl.com/player/${entry.playerId}` : null,
        matchup: matchup
          ? {
              opponent: matchup.opponent,
              homeAway: matchup.homeAway,
              startTimeUTC: matchup.startTimeUTC,
              gameState: matchup.gameState,
              opponentGaa: oppInfo?.gaa ?? gaaData.leagueAvgGaa,
            }
          : null,
        ...analysis,
      };

      if (injury.severity !== 'HEALTHY') {
        warnings.push({
          listNumber: listNum,
          playerId: playerRow.id,
          name: playerRow.name,
          team: playerRow.team,
          severity: injury.severity,
          status: injury.status,
          detail: injury.detail,
          source: injury.source,
        });
      }

      return playerRow;
    });

    // Sort: Healthy & DTD by winProbability descending, OUT strictly at the bottom
    evaluated.sort((a, b) => {
      const aOut = a.injury.severity === 'OUT' ? 1 : 0;
      const bOut = b.injury.severity === 'OUT' ? 1 : 0;
      if (aOut !== bOut) return aOut - bOut;
      if (b.winProbability !== a.winProbability) {
        return b.winProbability - a.winProbability;
      }
      return b.stats.goalsPerGame - a.stats.goalsPerGame;
    });

    // Assign rank & naive G/GP rank so users can see pattern risers!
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

    rankedLists[listNum] = evaluated;
    recommendedTicket[listNum] =
      evaluated.find((p) => p.injury.severity === 'HEALTHY') ||
      evaluated.find((p) => p.injury.severity !== 'OUT') ||
      null;
  }

  return {
    date: schedule.date,
    generatedAt: new Date().toISOString(),
    buildMs: Date.now() - startedAt,
    noGamesToday: false,
    nextGameDate: null,
    source: listResult.source,
    sourceLabel: listResult.sourceLabel,
    injuryFeedStatus: injuryIndex.sourceStatus,
    leagueAvgGaa: gaaData.leagueAvgGaa,
    games: schedule.games,
    warnings,
    recommendedTicket,
    lists: rankedLists,
  };
}
