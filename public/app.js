/**
 * PuckPulse Client Application
 * Zero external dependencies, zero sign-up required, local ticket & theme persistence.
 */

const STORAGE_THEME = 'puckpulse_theme_v1';
const STORAGE_TICKET = 'puckpulse_ticket_v1';

const state = {
  board: null,
  activeList: '1',
  sortBy: 'winProb',
  search: '',
  hideOut: true,
  expandedIds: new Set(),
  selectedTicket: { 1: null, 2: null, 3: null },
  loading: false,
  error: null,
};

const els = {
  slateDate: document.getElementById('slate-date'),
  slateSource: document.getElementById('slate-source'),
  slateSubtitle: document.getElementById('slate-subtitle'),
  ticketSlots: document.getElementById('ticket-slots'),
  sourceBanner: document.getElementById('source-banner'),
  sourceBannerTitle: document.getElementById('source-banner-title'),
  sourceBannerDesc: document.getElementById('source-banner-desc'),
  btnBannerLive: document.getElementById('btn-banner-live'),
  injuryPanel: document.getElementById('injury-panel'),
  injurySummaryTitle: document.getElementById('injury-summary-title'),
  injuryCountBadge: document.getElementById('injury-count-badge'),
  injuryList: document.getElementById('injury-list'),
  boardContainer: document.getElementById('board-container'),
  searchInput: document.getElementById('search-input'),
  sortSelect: document.getElementById('sort-select'),
  hideOutToggle: document.getElementById('hide-out-toggle'),
  copyLabel: document.getElementById('copy-ticket-label'),
  mobileTicketText: document.getElementById('mobile-ticket-text'),
  pasteDialog: document.getElementById('paste-dialog'),
  pasteForm: document.getElementById('paste-form'),
  pasteError: document.getElementById('paste-error'),
  privacyDialog: document.getElementById('privacy-dialog'),
  iconMoon: document.getElementById('icon-moon'),
  iconSun: document.getElementById('icon-sun'),
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pct(prob) {
  return `${Math.round((Number(prob) || 0) * 100)}%`;
}

function signedPct(delta) {
  const val = Math.round((Number(delta) || 0) * 100);
  if (val > 0) return `+${val}%`;
  if (val < 0) return `${val}%`;
  return '0%';
}

function formatStartTime(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

/* ---- Theme Management ---- */
function initTheme() {
  const saved = localStorage.getItem(STORAGE_THEME);
  const prefersDark =
    window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved || (prefersDark ? 'dark' : 'light'));
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(STORAGE_THEME, theme);
  const isDark = theme === 'dark';
  els.iconMoon.classList.toggle('hidden', isDark);
  els.iconSun.classList.toggle('hidden', !isDark);
}

/* ---- Ticket Persistence ---- */
function loadSavedTicket(date) {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_TICKET) || 'null');
    if (raw && raw.date === date && raw.picks) {
      return raw.picks;
    }
  } catch {
    // ignore corrupted storage
  }
  return null;
}

function saveTicket() {
  if (!state.board?.date) return;
  try {
    localStorage.setItem(
      STORAGE_TICKET,
      JSON.stringify({
        date: state.board.date,
        picks: {
          1: state.selectedTicket[1]?.id ?? null,
          2: state.selectedTicket[2]?.id ?? null,
          3: state.selectedTicket[3]?.id ?? null,
        },
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

function syncTicketFromBoard(board, forceRecommended = false) {
  const savedIds = !forceRecommended ? loadSavedTicket(board.date) : null;
  for (const num of [1, 2, 3]) {
    const list = board.lists?.[num] || [];
    const savedId = savedIds?.[num];
    const matched = savedId ? list.find((p) => String(p.id) === String(savedId)) : null;
    state.selectedTicket[num] = matched || board.recommendedTicket?.[num] || list[0] || null;
  }
  saveTicket();
}

/* ---- API Fetching ---- */
async function fetchBoard({ sample = false } = {}) {
  state.loading = true;
  state.error = null;
  renderSkeleton();

  try {
    const url = sample ? '/api/board?preview=sample' : '/api/board';
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || `Server returned ${res.status}`);
    }
    state.board = data;
    syncTicketFromBoard(data);
    renderAll();
  } catch (err) {
    state.error = err?.message || 'Unable to load daily picks right now.';
    renderError();
  } finally {
    state.loading = false;
  }
}

async function submitCustomLists(payload) {
  els.pasteError.classList.add('hidden');
  const submitBtn = document.getElementById('btn-analyze-custom');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Analyzing NHL Logs...';

  try {
    const res = await fetch('/api/custom-board', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || 'Could not analyze custom lists.');
    }
    state.board = data;
    syncTicketFromBoard(data, true);
    els.pasteDialog.close();
    renderAll();
  } catch (err) {
    els.pasteError.textContent = err?.message || 'Failed to analyze custom lists.';
    els.pasteError.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Analyze Custom Lists';
  }
}

/* ---- Rendering ---- */
function renderSkeleton() {
  els.ticketSlots.innerHTML = `
    <div class="ticket-slot skeleton-box"></div>
    <div class="ticket-slot skeleton-box"></div>
    <div class="ticket-slot skeleton-box"></div>
  `;
  els.boardContainer.innerHTML = `
    <div class="ledger-skeleton" aria-label="Loading player picks">
      <div class="skeleton-row"></div>
      <div class="skeleton-row"></div>
      <div class="skeleton-row"></div>
      <div class="skeleton-row"></div>
      <div class="skeleton-row"></div>
    </div>
  `;
}

function renderError() {
  els.slateDate.textContent = 'Feed Offline';
  els.ticketSlots.innerHTML = '';
  els.injuryPanel.classList.add('hidden');
  els.boardContainer.innerHTML = `
    <div class="empty-state">
      <h2>Live NHL &amp; Pick Feeds Unreachable</h2>
      <p>${esc(state.error)} You can retry live sync, paste today’s Tim Hortons player names manually, or inspect the pattern engine with a sample fixture slate.</p>
      <div class="empty-actions">
        <button type="button" class="btn-primary" id="err-retry">Retry Live Feed</button>
        <button type="button" class="btn-ghost" id="err-paste">Paste Tim’s Lists</button>
        <button type="button" class="btn-ghost" id="err-sample">Load Sample Preview</button>
      </div>
    </div>
  `;
  document.getElementById('err-retry')?.addEventListener('click', () => fetchBoard());
  document.getElementById('err-paste')?.addEventListener('click', () => els.pasteDialog.showModal());
  document
    .getElementById('err-sample')
    ?.addEventListener('click', () => fetchBoard({ sample: true }));
}

function renderAll() {
  const b = state.board;
  if (!b) return;

  const gameCount = Array.isArray(b.games) ? b.games.length : 0;
  els.slateDate.textContent = `${b.date} · ${gameCount} ${gameCount === 1 ? 'Game' : 'Games'}`;
  els.slateSource.textContent =
    b.source === 'tims-live-feed'
      ? 'Live Tim’s Lists'
      : b.source === 'manual-override'
        ? 'Custom Lists'
        : b.source === 'sample-preview'
          ? 'Sample Preview'
          : 'NHL Slate Fallback';

  // Source disclosure banner when not using live Tim's feed
  if (b.source !== 'tims-live-feed' && !b.noGamesToday) {
    els.sourceBanner.classList.remove('hidden');
    if (b.source === 'sample-preview') {
      els.sourceBannerTitle.textContent = 'Sample Fixture Preview:';
      els.sourceBannerDesc.textContent =
        'Showing deterministic sample game logs run live through PuckPulse’s pattern engine.';
      els.btnBannerLive.classList.remove('hidden');
    } else if (b.source === 'manual-override') {
      els.sourceBannerTitle.textContent = 'Custom Pasted Lists:';
      els.sourceBannerDesc.textContent =
        'Matched against active NHL rosters with official NHL game logs and live ESPN injuries.';
      els.btnBannerLive.classList.remove('hidden');
    } else {
      els.sourceBannerTitle.textContent = 'NHL Slate Fallback Active:';
      els.sourceBannerDesc.textContent =
        'Community Tim’s list feed did not respond. Showing tonight’s NHL skaters, or paste your exact Tim’s lists.';
      els.btnBannerLive.classList.add('hidden');
    }
  } else {
    els.sourceBanner.classList.add('hidden');
  }

  // Update tab counts
  for (const num of [1, 2, 3]) {
    const el = document.getElementById(`count-${num}`);
    if (el) el.textContent = String((b.lists?.[num] || []).length);
  }

  renderTicketStrip();
  renderInjuries();
  renderBoard();
}

function renderTicketStrip() {
  const slotsHtml = [1, 2, 3]
    .map((num) => {
      const p = state.selectedTicket[num];
      const isFocused = state.activeList === String(num);
      if (!p) {
        return `
          <button type="button" class="ticket-slot ${isFocused ? 'ticket-slot-active' : ''}" data-jump-list="${num}">
            <div class="ticket-slot-meta">
              <span class="ticket-list-tag">Pick #${num}</span>
              <div class="ticket-player-name">No healthy player</div>
              <div class="ticket-player-sub">Tap to inspect list</div>
            </div>
          </button>
        `;
      }
      const oppText = p.matchup
        ? `${p.matchup.homeAway === 'HOME' ? 'vs' : '@'} ${p.matchup.opponent}`
        : p.team;
      return `
        <button type="button" class="ticket-slot ${isFocused ? 'ticket-slot-active' : ''}" data-jump-list="${num}">
          <div class="ticket-slot-meta">
            <span class="ticket-list-tag">Pick #${num} · ${esc(p.primarySignal?.shortLabel || 'Top Edge')}</span>
            <div class="ticket-player-name">${esc(p.name)}</div>
            <div class="ticket-player-sub">${esc(p.team)} ${esc(oppText)} · G/GP ${p.stats.goalsPerGame.toFixed(2)}</div>
          </div>
          <div class="ticket-prob">
            <span class="ticket-prob-num">${pct(p.winProbability)}</span>
            <span class="ticket-prob-label">Win Prob</span>
          </div>
        </button>
      `;
    })
    .join('');

  els.ticketSlots.innerHTML = slotsHtml;

  els.ticketSlots.querySelectorAll('[data-jump-list]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setActiveList(btn.getAttribute('data-jump-list'));
    });
  });

  // Update mobile sticky ticket text
  const names = [1, 2, 3]
    .map((n) => {
      const p = state.selectedTicket[n];
      if (!p) return `#${n} —`;
      const last = p.name.split(' ').slice(-1)[0];
      return `#${n} ${last}`;
    })
    .join(' · ');
  els.mobileTicketText.textContent = names;
}

function renderInjuries() {
  const warnings = state.board?.warnings || [];
  if (warnings.length === 0) {
    els.injuryPanel.classList.add('hidden');
    return;
  }

  const outCount = warnings.filter((w) => w.severity === 'OUT').length;
  const dtdCount = warnings.length - outCount;
  els.injurySummaryTitle.textContent = `Injury & Scratch Watch (${outCount} Out, ${dtdCount} Caution)`;
  els.injuryCountBadge.textContent = String(warnings.length);
  els.injuryList.innerHTML = warnings
    .map(
      (w) => `
      <li class="injury-item">
        <span>
          <span class="signal-pill ${w.severity === 'OUT' ? 'signal-danger' : 'signal-caution'}">${esc(w.status)}</span>
          <strong>${esc(w.name)}</strong> (${esc(w.team)} · Pick #${w.listNumber})
        </span>
        <span class="injury-item-detail">${esc(w.detail || w.source)}</span>
      </li>
    `
    )
    .join('');
  els.injuryPanel.classList.remove('hidden');
}

function sortPlayers(players) {
  const copy = [...players];
  copy.sort((a, b) => {
    const aOut = a.injury.severity === 'OUT' ? 1 : 0;
    const bOut = b.injury.severity === 'OUT' ? 1 : 0;
    if (aOut !== bOut) return aOut - bOut;

    switch (state.sortBy) {
      case 'patternDelta':
        return b.patternDelta - a.patternDelta;
      case 'goalGameRate':
        return b.stats.goalGameRate - a.stats.goalGameRate;
      case 'gpg':
        return b.stats.goalsPerGame - a.stats.goalsPerGame;
      case 'l5Shots':
        return b.stats.l5ShotsPerGame - a.stats.l5ShotsPerGame;
      case 'winProb':
      default:
        return b.winProbability - a.winProbability;
    }
  });
  return copy;
}

function renderPulseStrip(pulse) {
  if (!Array.isArray(pulse) || pulse.length === 0) {
    return '<span class="pulse-caption">No recent NHL games</span>';
  }
  const padded =
    pulse.length < 10
      ? [...new Array(10 - pulse.length).fill(null), ...pulse]
      : pulse.slice(-10);

  const cells = padded
    .map((g) => {
      if (!g) return '<span class="pulse-cell" title="No game"></span>';
      const cls = g.multiGoal
        ? 'pulse-cell scored multi'
        : g.scored
          ? 'pulse-cell scored'
          : 'pulse-cell';
      const tip = `${g.date} ${g.homeAway === 'HOME' ? 'vs' : '@'} ${g.opponent}: ${g.goals}G, ${g.shots} SOG, ${g.toi} TOI`;
      return `<span class="${cls}" title="${esc(tip)}"></span>`;
    })
    .join('');

  const scoredCount = pulse.filter((g) => g.scored).length;
  return `
    <div class="pulse-strip" aria-label="Last ${pulse.length} games: scored in ${scoredCount}">${cells}</div>
    <div class="pulse-caption">L${pulse.length}: scored in ${scoredCount}/${pulse.length}</div>
  `;
}

function renderDossier(p) {
  const rep = p.patterns.repeatAfterGoal;
  const bounce = p.patterns.droughtBounceBack;
  const venue = p.patterns.venueSplit;

  const repText =
    rep.opportunities > 0
      ? `${Math.round(rep.smoothedRate * 100)}% (${rep.hits}/${rep.opportunities} raw)`
      : 'Small sample';
  const bounceText =
    bounce.opportunities > 0
      ? `${Math.round(bounce.smoothedRate * 100)}% (${bounce.hits}/${bounce.opportunities} after ${bounce.threshold}+G drought)`
      : 'Small sample';
  const venueText =
    venue.homeRate !== null || venue.awayRate !== null
      ? `Home ${venue.homeRate !== null ? pct(venue.homeRate) : '—'} (${venue.homeGames}G) · Away ${
          venue.awayRate !== null ? pct(venue.awayRate) : '—'
        } (${venue.awayGames}G)`
      : 'No venue split';

  const signalsHtml = (p.signals || []).length
    ? p.signals
        .map(
          (s) => `
          <li class="dossier-signal-item">
            <span class="dossier-signal-tag">${esc(s.shortLabel)}</span>
            <span>${esc(s.detail)}</span>
          </li>
        `
        )
        .join('')
    : '<li class="dossier-signal-item"><span>Steady baseline scorer with no extreme conditional swings tonight.</span></li>';

  return `
    <div class="dossier-panel">
      <div class="dossier-metrics">
        <div>
          <div class="dossier-metric-label">Post-Goal Repeat</div>
          <div class="dossier-metric-val">${esc(repText)}</div>
          <div class="dossier-metric-note">${rep.active ? 'Active tonight (scored last game)' : 'Inactive (0G last game)'}</div>
        </div>
        <div>
          <div class="dossier-metric-label">Drought Bounce-Back</div>
          <div class="dossier-metric-val">${esc(bounceText)}</div>
          <div class="dossier-metric-note">${bounce.active ? `Active (${p.patterns.currentDrought}G drought)` : `Current drought: ${p.patterns.currentDrought}G`}</div>
        </div>
        <div>
          <div class="dossier-metric-label">Shots &amp; TOI Trend</div>
          <div class="dossier-metric-val">${p.stats.l5ShotsPerGame.toFixed(1)} SOG/G · ${esc(p.stats.l5Toi)}</div>
          <div class="dossier-metric-note">Season: ${p.stats.shotsPerGame.toFixed(1)} SOG/G (${p.patterns.shotSurgePct >= 0 ? '+' : ''}${p.patterns.shotSurgePct}%) · ${esc(p.stats.avgToi)}</div>
        </div>
        <div>
          <div class="dossier-metric-label">Venue &amp; Matchup</div>
          <div class="dossier-metric-val">${p.matchup ? `${p.matchup.homeAway} vs ${esc(p.matchup.opponent)} (${p.patterns.opponentGaa.toFixed(2)} GAA)` : 'Matchup TBD'}</div>
          <div class="dossier-metric-note">${esc(venueText)}</div>
        </div>
      </div>

      <ul class="dossier-signals">${signalsHtml}</ul>

      <div class="dossier-footer">
        <span>Base Goal-Game Rate: ${pct(p.baseGoalGameProb)} · Pattern Adjustment: ${signedPct(p.patternDelta)} · Consistency: ${p.stats.goalGames} scoring games in ${p.stats.gp} GP (${p.stats.multiGoalGames} multi-goal)</span>
        ${p.nhlUrl ? `<a class="dossier-link" href="${esc(p.nhlUrl)}" target="_blank" rel="noopener noreferrer">Official NHL Profile</a>` : ''}
      </div>
    </div>
  `;
}

function renderPlayerRow(p, listNum) {
  const isPicked = String(state.selectedTicket[listNum]?.id) === String(p.id);
  const isExpanded = state.expandedIds.has(`${listNum}:${p.id}`);
  const isOut = p.injury.severity === 'OUT';
  const oppStr = p.matchup
    ? `${p.matchup.homeAway === 'HOME' ? 'vs' : '@'} ${p.matchup.opponent} (${p.patterns.opponentGaa.toFixed(2)} GAA)`
    : 'Matchup TBD';
  const lineStr = [p.evLine, p.ppLine].filter(Boolean).join(' · ');
  const deltaClass =
    p.patternDelta > 0.015 ? 'delta-pos' : p.patternDelta < -0.015 ? 'delta-neg' : 'delta-flat';
  const sigTone = p.primarySignal?.tone || 'neutral';
  const pillClass = `signal-pill signal-${sigTone}`;

  return `
    <div class="player-row-wrap">
      <div class="player-row ${isPicked ? 'is-selected' : ''} ${isOut ? 'is-out' : ''}" data-expand-key="${listNum}:${esc(p.id)}" role="button" tabindex="0" aria-expanded="${isExpanded}">
        <div class="rank-cell">
          <span class="rank-num ${p.rank === 1 && !isOut ? 'rank-num-top' : ''}">#${p.rank}</span>
          ${p.rankGainVsGpg > 0 ? `<span class="rank-delta" title="Climbed ${p.rankGainVsGpg} spots vs raw G/GP">+${p.rankGainVsGpg}</span>` : ''}
        </div>

        <div class="player-main">
          <div class="player-name-line">
            <span class="player-name">${esc(p.name)}</span>
            <span class="team-tag">${esc(p.team || 'NHL')}</span>
            <span class="team-tag">${esc(p.position)}</span>
          </div>
          <div class="player-subline">${esc(oppStr)}${lineStr ? ` · ${esc(lineStr)}` : ''}${p.matchup?.startTimeUTC ? ` · ${esc(formatStartTime(p.matchup.startTimeUTC))}` : ''}</div>
        </div>

        <div class="win-prob-cell">
          <span class="win-prob-val ${p.rank === 1 && !isOut ? 'is-top' : ''}">${isOut ? 'OUT' : pct(p.winProbability)}</span>
          <span class="pattern-delta ${deltaClass}">${isOut ? 'Avoid' : `${signedPct(p.patternDelta)} edge`}</span>
        </div>

        <div class="stat-cell desktop-only-stat">
          <span class="stat-val">${pct(p.stats.goalGameRate)}</span>
          <span class="stat-sub">${p.stats.goalGames}/${p.stats.gp} G-GP</span>
        </div>

        <div class="stat-cell desktop-only-stat">
          <span class="stat-val">${p.stats.goalsPerGame.toFixed(2)}</span>
          <span class="stat-sub">${p.stats.goals}G</span>
        </div>

        <div class="stat-cell desktop-only-stat">
          <span class="stat-val">${p.stats.l5ShotsPerGame.toFixed(1)}</span>
          <span class="stat-sub">SOG L5</span>
        </div>

        <div class="pulse-col">
          ${renderPulseStrip(p.recentPulse)}
        </div>

        <div class="signal-col">
          <span class="${pillClass}" title="${esc(p.primarySignal?.detail || '')}">${esc(p.primarySignal?.label || 'Steady')}</span>
        </div>

        <div class="action-col">
          <button type="button" class="pick-btn ${isPicked ? 'picked' : ''}" data-pick-list="${listNum}" data-pick-id="${esc(p.id)}" ${isOut ? 'disabled' : ''}>
            ${isPicked ? 'Picked' : 'Pick'}
          </button>
        </div>

        <div class="mobile-stats-row">
          <span><strong>Goal-Game:</strong> ${pct(p.stats.goalGameRate)} (${p.stats.goalGames}/${p.stats.gp})</span>
          <span><strong>G/GP:</strong> ${p.stats.goalsPerGame.toFixed(2)}</span>
          <span><strong>L5 SOG:</strong> ${p.stats.l5ShotsPerGame.toFixed(1)}</span>
        </div>
      </div>
      ${isExpanded ? renderDossier(p) : ''}
    </div>
  `;
}

function renderBoard() {
  const b = state.board;
  if (!b) return;

  if (b.noGamesToday) {
    els.boardContainer.innerHTML = `
      <div class="empty-state">
        <h2>No NHL Games Scheduled Today</h2>
        <p>Tim Hortons Hockey Challenge pauses on off-days and preserves your current streak.${
          b.nextGameDate ? ` Next NHL slate begins ${esc(b.nextGameDate)}.` : ''
        }</p>
        <div class="empty-actions">
          <button type="button" class="btn-primary" id="empty-sample">Preview Pattern Engine</button>
          <button type="button" class="btn-ghost" id="empty-paste">Paste Custom Lists</button>
        </div>
      </div>
    `;
    document
      .getElementById('empty-sample')
      ?.addEventListener('click', () => fetchBoard({ sample: true }));
    document
      .getElementById('empty-paste')
      ?.addEventListener('click', () => els.pasteDialog.showModal());
    return;
  }

  const listNums = state.activeList === 'all' ? [1, 2, 3] : [Number(state.activeList)];
  const query = state.search.trim().toLowerCase();
  let totalVisible = 0;

  const sectionsHtml = listNums
    .map((num) => {
      const raw = b.lists?.[num] || [];
      const filtered = raw.filter((p) => {
        if (state.hideOut && p.injury.severity === 'OUT') return false;
        if (!query) return true;
        return (
          p.name.toLowerCase().includes(query) ||
          (p.team || '').toLowerCase().includes(query) ||
          (p.matchup?.opponent || '').toLowerCase().includes(query) ||
          (p.primarySignal?.label || '').toLowerCase().includes(query)
        );
      });
      const sorted = sortPlayers(filtered);
      totalVisible += sorted.length;

      if (sorted.length === 0) return '';

      return `
        <div class="list-section">
          <div class="list-section-head">
            <h2 class="list-section-title">Pick List #${num} · ${sorted.length} Eligible Players</h2>
            <span class="list-section-hint">Click any row to inspect full pattern math</span>
          </div>
          <div class="ledger-head" aria-hidden="true">
            <span>Rank</span>
            <span>Player &amp; Matchup</span>
            <span>Win %</span>
            <span>Goal-Game</span>
            <span>G/GP</span>
            <span>L5 SOG</span>
            <span>Last 10 Games</span>
            <span>Top Pattern Signal</span>
            <span>Ticket</span>
          </div>
          ${sorted.map((p) => renderPlayerRow(p, num)).join('')}
        </div>
      `;
    })
    .join('');

  if (totalVisible === 0) {
    els.boardContainer.innerHTML = `
      <div class="empty-state">
        <h2>No Matching Players</h2>
        <p>No players matched “${esc(state.search)}” with your current filters. Clear your search or turn off “Hide OUT” to see injured players.</p>
        <div class="empty-actions">
          <button type="button" class="btn-primary" id="btn-clear-filters">Reset Filters</button>
        </div>
      </div>
    `;
    document.getElementById('btn-clear-filters')?.addEventListener('click', () => {
      state.search = '';
      state.hideOut = false;
      els.searchInput.value = '';
      els.hideOutToggle.checked = false;
      renderBoard();
    });
    return;
  }

  els.boardContainer.innerHTML = sectionsHtml;

  // Bind pick buttons
  els.boardContainer.querySelectorAll('[data-pick-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const num = Number(btn.getAttribute('data-pick-list'));
      const id = btn.getAttribute('data-pick-id');
      const player = (state.board.lists?.[num] || []).find((p) => String(p.id) === String(id));
      if (player) {
        state.selectedTicket[num] = player;
        saveTicket();
        renderTicketStrip();
        renderBoard();
      }
    });
  });

  // Bind row expand/collapse
  els.boardContainer.querySelectorAll('[data-expand-key]').forEach((row) => {
    const toggle = () => {
      const key = row.getAttribute('data-expand-key');
      if (state.expandedIds.has(key)) state.expandedIds.delete(key);
      else state.expandedIds.add(key);
      renderBoard();
    };
    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  });
}

/* ---- Interactions ---- */
function setActiveList(val) {
  state.activeList = String(val);
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.getAttribute('data-list') === state.activeList;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  renderTicketStrip();
  renderBoard();
}

async function copyTicket() {
  const lines = [1, 2, 3].map((n) => {
    const p = state.selectedTicket[n];
    if (!p) return `Pick #${n}: (none)`;
    return `Pick #${n}: ${p.name} (${p.team}) — ${pct(p.winProbability)} [${p.primarySignal?.shortLabel || 'Pattern'}]`;
  });
  const text = `PuckPulse Tim's NHL Picks (${state.board?.date || 'Today'})\n${lines.join('\n')}`;
  try {
    await navigator.clipboard.writeText(text);
    els.copyLabel.textContent = 'Copied 3 Picks';
    document.getElementById('btn-mobile-copy').textContent = 'Copied';
    setTimeout(() => {
      els.copyLabel.textContent = 'Copy 3 Picks';
      document.getElementById('btn-mobile-copy').textContent = 'Copy 3 Picks';
    }, 1800);
  } catch {
    window.prompt('Copy your 3 picks:', text);
  }
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => setActiveList(btn.getAttribute('data-list')));
  });

  els.searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    renderBoard();
  });

  els.sortSelect.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderBoard();
  });

  els.hideOutToggle.addEventListener('change', (e) => {
    state.hideOut = e.target.checked;
    renderBoard();
  });

  document.getElementById('btn-copy-ticket').addEventListener('click', copyTicket);
  document.getElementById('btn-mobile-copy').addEventListener('click', copyTicket);

  document.getElementById('btn-reset-ticket').addEventListener('click', () => {
    if (!state.board) return;
    syncTicketFromBoard(state.board, true);
    renderTicketStrip();
    renderBoard();
  });

  document.getElementById('btn-refresh').addEventListener('click', () => fetchBoard());
  document.getElementById('btn-paste-lists').addEventListener('click', () => els.pasteDialog.showModal());
  document.getElementById('btn-banner-paste').addEventListener('click', () => els.pasteDialog.showModal());
  document.getElementById('btn-banner-live').addEventListener('click', () => fetchBoard());
  document.getElementById('btn-open-privacy').addEventListener('click', () => els.privacyDialog.showModal());
  document.getElementById('btn-load-sample').addEventListener('click', () => fetchBoard({ sample: true }));

  document.getElementById('btn-theme').addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.getAttribute('data-close-dialog'))?.close();
    });
  });

  els.pasteForm.addEventListener('submit', (e) => {
    e.preventDefault();
    submitCustomLists({
      list1: document.getElementById('input-list-1').value,
      list2: document.getElementById('input-list-2').value,
      list3: document.getElementById('input-list-3').value,
    });
  });
}

initTheme();
bindEvents();
fetchBoard();
