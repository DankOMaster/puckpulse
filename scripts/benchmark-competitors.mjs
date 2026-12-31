import { analyzePlayerPatterns, DEFAULT_WEIGHTS } from '../src/engine/patterns.js';
import {
  fetchTeamClubStats,
  fetchPlayerGameLog,
  fetchTeamGaaMap,
  mapWithConcurrency,
} from '../src/providers/nhl.js';

const ALL_NHL_TEAMS = [
  'ANA', 'BOS', 'BUF', 'CAR', 'CBJ', 'CGY', 'CHI', 'COL',
  'DAL', 'DET', 'EDM', 'FLA', 'LAK', 'MIN', 'MTL', 'NJD',
  'NSH', 'NYI', 'NYR', 'OTT', 'PHI', 'PIT', 'SEA', 'SJS',
  'STL', 'TBL', 'TOR', 'UTA', 'VAN', 'VGK', 'WPG', 'WSH',
];

async function fetchSeasonStandingsGaa(seasonId) {
  // For 2026-27 use current standings; for prior seasons use final regular-season date
  const url =
    seasonId === '20262027'
      ? 'https://api-web.nhle.com/v1/standings/now'
      : seasonId === '20242025'
        ? 'https://api-web.nhle.com/v1/standings/2025-04-17'
        : 'https://api-web.nhle.com/v1/standings/2026-04-17';
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return { teamGaa: new Map(), leagueAvgGaa: 3.05, leagueAvgGf: 3.05 };
    const data = await res.json();
    const rows = Array.isArray(data?.standings) ? data.standings : [];
    const teamGaa = new Map();
    let totalGa = 0;
    let totalGf = 0;
    let totalGp = 0;
    for (const r of rows) {
      const abbrev = r?.teamAbbrev?.default || r?.teamAbbrev || '';
      const gp = Number(r?.gamesPlayed) || 0;
      const ga = Number(r?.goalAgainst) || 0;
      const gf = Number(r?.goalFor) || 0;
      if (!abbrev || gp <= 0) continue;
      const gaa = ga / gp;
      const hGp = Number(r?.homeGamesPlayed) || 0;
      const rGp = Number(r?.roadGamesPlayed) || 0;
      const hGa = Number(r?.homeGoalsAgainst) || 0;
      const rGa = Number(r?.roadGoalsAgainst) || 0;
      const homeGaa = hGp > 0 ? (hGa + 12 * gaa) / (hGp + 12) : gaa;
      const roadGaa = rGp > 0 ? (rGa + 12 * gaa) / (rGp + 12) : gaa;
      teamGaa.set(abbrev, {
        gaa: Number(gaa.toFixed(2)),
        homeGaa: Number(homeGaa.toFixed(2)),
        roadGaa: Number(roadGaa.toFixed(2)),
        goalsForPerGame: Number((gf / gp).toFixed(2)),
      });
      totalGa += ga;
      totalGf += gf;
      totalGp += gp;
    }
    return {
      teamGaa,
      leagueAvgGaa: totalGp > 0 ? Number((totalGa / totalGp).toFixed(2)) : 3.05,
      leagueAvgGf: totalGp > 0 ? Number((totalGf / totalGp).toFixed(2)) : 3.05,
    };
  } catch {
    return { teamGaa: new Map(), leagueAvgGaa: 3.05, leagueAvgGf: 3.05 };
  }
}

async function fetchSeasonData(seasonId, selectedPlayers) {
  const gaaData = await fetchSeasonStandingsGaa(seasonId);
  const byDate = new Map();
  const teamDates = new Set();
  let loadedPlayers = 0;

  await mapWithConcurrency(selectedPlayers, 10, async (s) => {
    try {
      const { gameLog } = await fetchPlayerGameLog(s.playerId, fetch, {
        seasonId,
        includePriorSeason: false,
      });
      if (gameLog.length < 18) return;
      loadedPlayers++;
      for (const g of gameLog) {
        if (s.team && g.gameDate) teamDates.add(`${s.team}:${g.gameDate}`);
        if (g.opponent && g.gameDate) teamDates.add(`${g.opponent}:${g.gameDate}`);
      }
      for (let i = 12; i < gameLog.length; i++) {
        const g = gameLog[i];
        const bucket = byDate.get(g.gameDate) || [];
        bucket.push({ player: s, target: g, prior: gameLog.slice(0, i) });
        byDate.set(g.gameDate, bucket);
      }
    } catch {
      // skip rookie or unavailable season
    }
  });

  return { seasonId, loadedPlayers, byDate, gaaData, teamDates };
}

function prevDateStr(dateStr) {
  return new Date(Date.parse(`${dateStr}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
}

function evaluateSeason({ seasonId, loadedPlayers, byDate, gaaData, teamDates }, weights = DEFAULT_WEIGHTS) {
  const makeStats = () => ({
    slates: 0,
    predictions: 0,
    puckpulseHits: 0,
    gpgHits: 0,
    l5TrendHits: 0,
    shotsHits: 0,
    puckpulseBrier: 0,
    gpgBrier: 0,
  });

  const tierStats = { 1: makeStats(), 2: makeStats(), 3: makeStats() };
  let fullDays = 0;
  let pp3for3 = 0;
  let gpg3for3 = 0;
  let shots3for3 = 0;
  let ppAny = 0;
  let gpgAny = 0;
  let shotsAny = 0;

  const dates = [...byDate.keys()].sort();
  for (const date of dates) {
    const dayCandidates = byDate.get(date);
    if (dayCandidates.length < 24) continue;

    const evaluated = dayCandidates.map(({ player, target, prior }) => {
      const oppInfo = gaaData.teamGaa.get(target.opponent);
      const ownInfo = gaaData.teamGaa.get(player.team);
      const oppVenueGaa = oppInfo
        ? target.homeAway === 'HOME'
          ? oppInfo.roadGaa ?? oppInfo.gaa
          : target.homeAway === 'AWAY'
            ? oppInfo.homeGaa ?? oppInfo.gaa
            : oppInfo.gaa
        : null;
      const oppB2B = teamDates?.has?.(`${target.opponent}:${prevDateStr(target.gameDate)}`) || false;

      const analysis = analyzePlayerPatterns({
        gameLog: prior,
        position: player.position,
        matchup: {
          gameDate: target.gameDate,
          opponent: target.opponent,
          homeAway: target.homeAway,
        },
        opponentGaa: oppInfo?.gaa ?? null,
        opponentVenueGaa: oppVenueGaa,
        leagueAvgGaa: gaaData.leagueAvgGaa,
        teamGfPerGame: ownInfo?.goalsForPerGame ?? null,
        leagueAvgGf: gaaData.leagueAvgGf ?? gaaData.leagueAvgGaa,
        opponentBackToBack: oppB2B,
        todayDate: target.gameDate,
        weights,
      });

      const gp = prior.length;
      const goals = prior.reduce((s, x) => s + x.goals, 0);
      const shots = prior.reduce((s, x) => s + x.shots, 0);
      const l5Goals = prior.slice(-5).reduce((s, x) => s + x.goals, 0);
      const gpg = goals / gp;
      const spg = shots / gp;
      const actual = target.goals >= 1 ? 1 : 0;

      return {
        actual,
        ppProb: analysis.winProbability,
        gpg,
        l5Goals,
        spg,
      };
    });

    // Strictly causal 3-tier split using prior G/GP ONLY
    const causalOrder = [...evaluated].sort((a, b) => b.gpg - a.gpg || b.spg - a.spg);
    const third = Math.floor(causalOrder.length / 3);
    const buckets = {
      1: causalOrder.slice(0, third),
      2: causalOrder.slice(third, third * 2),
      3: causalOrder.slice(third * 2),
    };

    let ppDay = 0;
    let gpgDay = 0;
    let shotsDay = 0;

    for (const num of [1, 2, 3]) {
      const pool = buckets[num];
      const st = tierStats[num];
      for (const c of pool) {
        st.puckpulseBrier += (c.ppProb - c.actual) ** 2;
        st.gpgBrier += (Math.min(0.85, Math.max(0.02, 1 - Math.exp(-c.gpg))) - c.actual) ** 2;
        st.predictions++;
      }

      const byPP = [...pool].sort((a, b) => b.ppProb - a.ppProb)[0];
      const byGpg = [...pool].sort((a, b) => b.gpg - a.gpg)[0];
      const byL5 = [...pool].sort((a, b) => b.l5Goals - a.l5Goals || b.gpg - a.gpg)[0];
      const bySpg = [...pool].sort((a, b) => b.spg - a.spg)[0];

      st.slates++;
      if (byPP.actual) { st.puckpulseHits++; ppDay++; }
      if (byGpg.actual) { st.gpgHits++; gpgDay++; }
      if (byL5.actual) st.l5TrendHits++;
      if (bySpg.actual) { st.shotsHits++; shotsDay++; }
    }

    fullDays++;
    if (ppDay === 3) pp3for3++;
    if (gpgDay === 3) gpg3for3++;
    if (shotsDay === 3) shots3for3++;
    if (ppDay >= 1) ppAny++;
    if (gpgDay >= 1) gpgAny++;
    if (shotsDay >= 1) shotsAny++;
  }

  const fmt = (st) => ({
    slates: st.slates,
    predictions: st.predictions,
    ppPct: Number(((st.puckpulseHits / st.slates) * 100).toFixed(2)),
    gpgPct: Number(((st.gpgHits / st.slates) * 100).toFixed(2)),
    l5Pct: Number(((st.l5TrendHits / st.slates) * 100).toFixed(2)),
    shotsPct: Number(((st.shotsHits / st.slates) * 100).toFixed(2)),
    liftVsGpg: Number((((st.puckpulseHits - st.gpgHits) / st.slates) * 100).toFixed(2)),
    ppBrier: Number((st.puckpulseBrier / st.predictions).toFixed(4)),
    gpgBrier: Number((st.gpgBrier / st.predictions).toFixed(4)),
  });

  const totSlates = tierStats[1].slates + tierStats[2].slates + tierStats[3].slates;
  const totPreds = tierStats[1].predictions + tierStats[2].predictions + tierStats[3].predictions;
  const totPP = tierStats[1].puckpulseHits + tierStats[2].puckpulseHits + tierStats[3].puckpulseHits;
  const totGpg = tierStats[1].gpgHits + tierStats[2].gpgHits + tierStats[3].gpgHits;
  const totL5 = tierStats[1].l5TrendHits + tierStats[2].l5TrendHits + tierStats[3].l5TrendHits;
  const totSpg = tierStats[1].shotsHits + tierStats[2].shotsHits + tierStats[3].shotsHits;

  return {
    seasonId,
    loadedPlayers,
    fullDays,
    totSlates,
    totPreds,
    totPP,
    totGpg,
    totL5,
    totSpg,
    ppAny,
    gpgAny,
    shotsAny,
    pp3for3,
    gpg3for3,
    shots3for3,
    summary: {
      streakKeepPct: {
        puckpulse: Number(((ppAny / fullDays) * 100).toFixed(2)),
        gpg: Number(((gpgAny / fullDays) * 100).toFixed(2)),
        shots: Number(((shotsAny / fullDays) * 100).toFixed(2)),
      },
      perfect3for3: { puckpulse: pp3for3, gpg: gpg3for3, shots: shots3for3 },
      all3CombinedPct: {
        puckpulse: Number(((totPP / totSlates) * 100).toFixed(2)),
        gpg: Number(((totGpg / totSlates) * 100).toFixed(2)),
        l5Trend: Number(((totL5 / totSlates) * 100).toFixed(2)),
        shots: Number(((totSpg / totSlates) * 100).toFixed(2)),
        liftVsGpg: Number((((totPP - totGpg) / totSlates) * 100).toFixed(2)),
      },
      tiers: {
        pick1: fmt(tierStats[1]),
        pick2: fmt(tierStats[2]),
        pick3: fmt(tierStats[3]),
      },
    },
  };
}

async function main() {
  console.log('Fetching active NHL forwards across 24 teams...');
  const sampleTeams = ALL_NHL_TEAMS.slice(0, 24);
  const clubLists = await mapWithConcurrency(sampleTeams, 6, (t) =>
    fetchTeamClubStats(t).catch(() => [])
  );

  const skaters = clubLists
    .flat()
    .filter((p) => p.position === 'F' && p.seasonGp >= 15)
    .sort((a, b) => b.seasonGpg - a.seasonGpg);

  const step = Math.max(1, Math.floor(skaters.length / 180));
  const selected = [];
  for (let i = 0; i < skaters.length && selected.length < 180; i += step) {
    selected.push(skaters[i]);
  }

  console.log(`Loading BOTH 2025-26 full season AND 2026-27 season logs for ${selected.length} forwards...`);
  const [data2526, data2627] = await Promise.all([
    fetchSeasonData('20252026', selected),
    fetchSeasonData('20262027', selected),
  ]);

  const res2526 = evaluateSeason(data2526, DEFAULT_WEIGHTS);
  const res2627 = evaluateSeason(data2627, DEFAULT_WEIGHTS);

  const combinedDays = res2526.fullDays + res2627.fullDays;
  const combinedSlates = res2526.totSlates + res2627.totSlates;
  const combinedPreds = res2526.totPreds + res2627.totPreds;
  const combinedPP = res2526.totPP + res2627.totPP;
  const combinedGpg = res2526.totGpg + res2627.totGpg;
  const combinedL5 = res2526.totL5 + res2627.totL5;
  const combinedShots = res2526.totSpg + res2627.totSpg;

  console.log(
    JSON.stringify(
      {
        twoSeasonCombined: {
          fullGameDays: combinedDays,
          totalTierSlates: combinedSlates,
          totalPredictions: combinedPreds,
          streakKeepPct: {
            puckpulse: Number((((res2526.ppAny + res2627.ppAny) / combinedDays) * 100).toFixed(2)),
            gpg: Number((((res2526.gpgAny + res2627.gpgAny) / combinedDays) * 100).toFixed(2)),
            shots: Number((((res2526.shotsAny + res2627.shotsAny) / combinedDays) * 100).toFixed(2)),
          },
          perfect3for3: {
            puckpulse: res2526.pp3for3 + res2627.pp3for3,
            gpg: res2526.gpg3for3 + res2627.gpg3for3,
            shots: res2526.shots3for3 + res2627.shots3for3,
          },
          pickAccuracyPct: {
            puckpulse: Number(((combinedPP / combinedSlates) * 100).toFixed(2)),
            gpg: Number(((combinedGpg / combinedSlates) * 100).toFixed(2)),
            l5Trend: Number(((combinedL5 / combinedSlates) * 100).toFixed(2)),
            shots: Number(((combinedShots / combinedSlates) * 100).toFixed(2)),
            liftVsGpg: Number((((combinedPP - combinedGpg) / combinedSlates) * 100).toFixed(2)),
          },
        },
        season_2025_2026: res2526.summary,
        season_2026_2027: res2627.summary,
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
