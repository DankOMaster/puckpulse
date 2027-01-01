/**
 * PuckPulse Client Application — Minimal White & Red 3-List Pick Board
 * Automatic daily picks, zero sign-up, zero clutter.
 */

import { AD_CONFIG } from './ads-config.js';

const STORAGE_TICKET = 'puckpulse_ticket_v2';
const LIVE_POLL_MS = 120_000; // Check live NHL goal scorers every 2 minutes

const state = {
  board: null,
  liveGoals: null,
  lastGoalsFetchAt: 0,
  pollTimer: null,
  mobileTab: '1',
  hideOut: true,
  expandedIds: new Set(),
  selectedTicket: { 1: null, 2: null, 3: null },
  error: null,
};

const els = {
  slateDate: document.getElementById('slate-date'),
  ticketSlots: document.getElementById('ticket-slots'),
  boardStatusBar: document.getElementById('board-status-bar'),
  injuryPanel: document.getElementById('injury-panel'),
  injurySummaryTitle: document.getElementById('injury-summary-title'),
  injuryCountBadge: document.getElementById('injury-count-badge'),
  injuryList: document.getElementById('injury-list'),
  boardContainer: document.getElementById('board-container'),
  hideOutToggle: document.getElementById('hide-out-toggle'),
  mobileTicketText: document.getElementById('mobile-ticket-text'),
  privacyDialog: document.getElementById('privacy-dialog'),
};

/* ---- Display Ad Slot Loader (Google AdSense or Direct Sponsor) ---- */
function initAds() {
  if (!AD_CONFIG || !AD_CONFIG.enabled) return;

  const containers = {
    top: document.querySelector('[data-ad-position="top-banner"]'),
    bottom: document.querySelector('[data-ad-position="bottom-banner"]'),
  };

  if (AD_CONFIG.provider === 'adsense') {
    const clientId = String(AD_CONFIG.adsense?.clientId || '').trim();
    if (!/^ca-pub-\d{10,20}$/.test(clientId)) return;

    const activePairs = [
      ['top', String(AD_CONFIG.adsense?.slots?.top || '').trim()],
      ['bottom', String(AD_CONFIG.adsense?.slots?.bottom || '').trim()],
    ].filter(([key, slotId]) => containers[key] && /^\d{6,15}$/.test(slotId));

    if (activePairs.length === 0) return;

    // Load AdSense script once
    if (!document.querySelector('script[data-puckpulse-adsense]')) {
      const script = document.createElement('script');
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.dataset.puckpulseAdsense = '1';
      script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(clientId)}`;
      script.onerror = () => {
        for (const [key] of activePairs) {
          containers[key]?.classList.remove('is-active');
        }
      };
      document.head.appendChild(script);
    }

    for (const [key, slotId] of activePairs) {
      const el = containers[key];
      el.classList.add('is-active');
      const ins = document.createElement('ins');
      ins.className = 'adsbygoogle';
      ins.setAttribute('data-ad-client', clientId);
      ins.setAttribute('data-ad-slot', slotId);
      ins.setAttribute('data-ad-format', 'horizontal');
      ins.setAttribute('data-full-width-responsive', 'true');
      el.appendChild(ins);
      try {
        (window.adsbygoogle = window.adsbygoogle || []).push({});
      } catch {
        el.classList.remove('is-active');
      }
    }
    return;
  }

  if (AD_CONFIG.provider === 'sponsor') {
    for (const key of ['top', 'bottom']) {
      const el = containers[key];
      const item = AD_CONFIG.sponsors?.[key];
      if (!el || !item?.href || !item?.title) continue;
      if (!/^https:\/\//i.test(item.href)) continue;
      el.classList.add('is-active');
      el.innerHTML = `
        <span class="ad-label">${esc(item.label || 'Sponsored')}</span>
        <a class="ad-sponsor-link" href="${esc(item.href)}" target="_blank" rel="noopener noreferrer sponsored">
          <span class="ad-sponsor-copy">
            <strong>${esc(item.title)}</strong>
            ${item.description ? `<span>${esc(item.description)}</span>` : ''}
          </span>
          <span class="ad-sponsor-cta">${esc(item.cta || 'Learn More')}</span>
        </a>
      `;
    }
  }
}

function formatUpdatedClock(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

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

function normalizeLookupName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function shortLookupKey(name) {
  const parts = normalizeLookupName(name).split(' ').filter(Boolean);
  if (parts.length < 2) return parts[0] || '';
  return `${parts[0][0]} ${parts[parts.length - 1]}`;
}

const TIMS_LIST_SOURCES = new Set(['tims-published', 'tims-live-feed', 'manual-override']);

function isTimHortonsBoard(board) {
  return Boolean(board && TIMS_LIST_SOURCES.has(board.source));
}

function isPlayerOnBoardLists(player) {
  const lists = state.board?.lists;
  if (!lists || !player) return false;
  for (const num of [1, 2, 3]) {
    if ((lists[num] || []).some((item) => String(item.id) === String(player.id))) {
      return true;
    }
  }
  return false;
}

function getPlayerGoalsToday(player) {
  const lg = state.liveGoals;
  if (!lg || !player || !state.board) return 0;
  // Only show checkmarks & green boxes for players on today's Tim Hortons lists
  if (!isTimHortonsBoard(state.board)) return 0;
  if (lg.date && state.board.date && lg.date !== state.board.date) return 0;
  if (!isPlayerOnBoardLists(player)) return 0;

  // When exact NHL playerId is known, match strictly by playerId (zero cross-team name collisions)
  if (player.playerId) {
    return Number(lg.scorersById?.[String(player.playerId)]) || 0;
  }

  // Name fallback ONLY for entries lacking an NHL playerId
  const byName = lg.scorersByName || {};
  const team = String(player.team || '').toUpperCase();
  const norm = normalizeLookupName(player.name);
  const shortKey = shortLookupKey(player.name);
  if (team) {
    if (norm && byName[`${team}:${norm}`]) return Number(byName[`${team}:${norm}`]) || 0;
    if (shortKey && byName[`${team}:${shortKey}`]) return Number(byName[`${team}:${shortKey}`]) || 0;
    return 0;
  }
  if (norm && byName[norm]) return Number(byName[norm]) || 0;
  return 0;
}

function renderScoredCheck(goals) {
  if (!goals || goals < 1) return '';
  const label = goals > 1 ? `Scored ${goals} goals today` : 'Scored a goal today';
  return `<span class="scored-check" title="${label}" aria-label="${label}"><svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 8.5 6.5 12 13 4.5"/></svg>${goals > 1 ? `<span>${goals}G</span>` : ''}</span>`;
}

function formatStartTime(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

/* ---- Local Ticket Persistence ---- */
function loadSavedTicket(date) {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_TICKET) || 'null');
    if (raw && raw.date === date && raw.picks) return raw.picks;
  } catch {
    // ignore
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
    // ignore
  }
}

function syncTicketFromBoard(board, forceTop = false) {
  const saved = !forceTop ? loadSavedTicket(board.date) : null;
  for (const num of [1, 2, 3]) {
    const list = board.lists?.[num] || [];
    const savedId = saved?.[num];
    const matched = savedId ? list.find((p) => String(p.id) === String(savedId)) : null;
    state.selectedTicket[num] = matched || board.recommendedTicket?.[num] || list[0] || null;
  }
  saveTicket();
}

/* ---- API Fetching & Periodic Live Goal Checks ---- */
function stopLiveGoalPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function startLiveGoalPolling() {
  stopLiveGoalPolling();
  if (!state.board || state.board.noGamesToday || !isTimHortonsBoard(state.board)) return;
  if (state.liveGoals?.allFinal) return;
  state.pollTimer = setInterval(() => {
    if (!document.hidden && !state.liveGoals?.allFinal) {
      fetchLiveGoals();
    }
  }, LIVE_POLL_MS);
}

async function fetchLiveGoals() {
  const targetDate = state.board?.date;
  if (!targetDate || state.board.noGamesToday || !isTimHortonsBoard(state.board)) return;
  try {
    state.lastGoalsFetchAt = Date.now();
    const res = await fetch(
      `/api/live-goals?date=${encodeURIComponent(targetDate)}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return;
    const data = await res.json();
    // Guard against stale response if user refreshed or date changed mid-flight
    if (!state.board || state.board.date !== targetDate) return;
    if (data?.date && data.date !== targetDate) return;
    state.liveGoals = data;
    if (data?.allFinal) stopLiveGoalPolling();
    renderStatusBar();
    renderTicketStrip();
    renderBoard();
  } catch {
    // Keep current board state silently if live score check temporarily fails
  }
}

async function fetchBoard() {
  state.error = null;
  stopLiveGoalPolling();
  renderSkeleton();
  try {
    const res = await fetch('/api/board', { headers: { Accept: 'application/json' } });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Server error (${res.status})`);
    state.board = data;
    state.liveGoals = null;
    syncTicketFromBoard(data);
    renderAll();
    if (!data.noGamesToday && isTimHortonsBoard(data)) {
      fetchLiveGoals();
      startLiveGoalPolling();
    }
  } catch (err) {
    state.error = err?.message || 'Unable to reach live NHL data right now.';
    renderError();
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
    <div class="pick-column skeleton-col"></div>
    <div class="pick-column skeleton-col"></div>
    <div class="pick-column skeleton-col"></div>
  `;
}

function renderError() {
  els.slateDate.textContent = 'Offline';
  els.ticketSlots.innerHTML = '';
  els.boardStatusBar?.classList.add('hidden');
  els.injuryPanel.classList.add('hidden');
  els.boardContainer.innerHTML = `
    <div class="empty-state">
      <h2>Could Not Load Today’s Picks</h2>
      <p>${esc(state.error)}</p>
      <div class="empty-actions">
        <button type="button" class="btn-primary" id="err-retry">Try Again</button>
      </div>
    </div>
  `;
  document.getElementById('err-retry')?.addEventListener('click', () => fetchBoard());
}

function renderAll() {
  const b = state.board;
  if (!b) return;

  const gameCount = Array.isArray(b.games) ? b.games.length : 0;
  els.slateDate.textContent = b.noGamesToday
    ? `${b.date} · Off-Day`
    : `${b.date} · ${gameCount} ${gameCount === 1 ? 'Game' : 'Games'}`;

  const toolbar = document.querySelector('.board-toolbar');
  const mobileBar = document.getElementById('mobile-ticket-bar');

  els.ticketSlots.classList.toggle('hidden', Boolean(b.noGamesToday));
  toolbar?.classList.toggle('hidden', Boolean(b.noGamesToday));
  mobileBar?.classList.toggle('hidden', Boolean(b.noGamesToday));

  if (!b.noGamesToday) {
    renderTicketStrip();
  }
  renderStatusBar();
  renderInjuries();
  renderBoard();
}

function renderStatusBar() {
  const bar = els.boardStatusBar;
  const b = state.board;
  if (!bar || !b || b.noGamesToday) {
    bar?.classList.add('hidden');
    return;
  }

  const updatedAt = formatUpdatedClock(b.publishedAt || b.generatedAt);
  const isOfficialTims = isTimHortonsBoard(b);

  if (!isOfficialTims) {
    bar.className = 'board-status-bar is-fallback';
    bar.innerHTML = `
      <span class="status-main">
        <strong>Projected NHL Scoring Tiers</strong> — Today’s official Tim Hortons lists aren’t posted yet. Check back closer to puck drop for the exact 3 app lists.
      </span>
      ${updatedAt ? `<span class="status-meta">Updated ${esc(updatedAt)}</span>` : ''}
    `;
    return;
  }

  let liveBadge = '';
  const lg = state.liveGoals;
  if (lg && lg.liveGames > 0) {
    liveBadge = `<span class="status-live"><span class="live-dot" aria-hidden="true"></span>Live goals tracking (${lg.liveGames} live)</span>`;
  } else if (lg && lg.allFinal) {
    liveBadge = `<span class="status-final">Final NHL goals checked</span>`;
  } else if (lg && lg.upcomingGames > 0) {
    liveBadge = `<span class="status-meta">Live goal checks start at puck drop</span>`;
  }

  bar.className = 'board-status-bar';
  bar.innerHTML = `
    <span class="status-main">
      <strong>Today’s Tim Hortons Lists</strong>${updatedAt ? ` · Updated ${esc(updatedAt)}` : ''}
    </span>
    ${liveBadge}
  `;
}

function renderTicketStrip() {
  els.ticketSlots.innerHTML = [1, 2, 3]
    .map((num) => {
      const p = state.selectedTicket[num];
      const active = state.mobileTab === String(num);
      if (!p) {
        return `
          <button type="button" class="ticket-slot ${active ? 'ticket-slot-active' : ''}" data-jump="${num}">
            <div class="ticket-slot-meta">
              <span class="ticket-slot-label">Pick #${num}</span>
              <div class="ticket-slot-name">No eligible player</div>
            </div>
          </button>
        `;
      }
      const opp = p.matchup
        ? `${p.matchup.homeAway === 'HOME' ? 'vs' : '@'} ${p.matchup.opponent}`
        : '';
      const goalsToday = getPlayerGoalsToday(p);
      const isScored = goalsToday >= 1;
      return `
        <button type="button" class="ticket-slot ${active ? 'ticket-slot-active' : ''} ${isScored ? 'is-scored' : ''}" data-jump="${num}">
          <div class="ticket-slot-meta">
            <span class="ticket-slot-label">Pick #${num}</span>
            <div class="ticket-slot-name-row">
              <div class="ticket-slot-name">${esc(p.name)}</div>
              ${renderScoredCheck(goalsToday)}
            </div>
            <div class="ticket-slot-sub">${esc(p.team)} ${esc(opp)} · ${isScored ? (goalsToday > 1 ? `Scored ${goalsToday}G tonight` : 'Scored tonight') : esc(p.primarySignal?.shortLabel || 'Top pick')}</div>
          </div>
          <span class="ticket-slot-pct">${pct(p.winProbability)}</span>
        </button>
      `;
    })
    .join('');

  els.ticketSlots.querySelectorAll('[data-jump]').forEach((btn) => {
    btn.addEventListener('click', () => setMobileTab(btn.getAttribute('data-jump')));
  });

  els.mobileTicketText.textContent = [1, 2, 3]
    .map((n) => {
      const p = state.selectedTicket[n];
      if (!p) return `#${n} —`;
      const hit = getPlayerGoalsToday(p) >= 1 ? ' ✓' : '';
      return `#${n} ${p.name.split(' ').slice(-1)[0]}${hit}`;
    })
    .join(' · ');
}

function renderInjuries() {
  // Show injury alerts ONLY for players present on today's Tim Hortons 3 lists
  if (!isTimHortonsBoard(state.board)) {
    els.injuryPanel.classList.add('hidden');
    return;
  }
  const listIds = new Set();
  for (const num of [1, 2, 3]) {
    for (const p of state.board?.lists?.[num] || []) {
      listIds.add(`${num}:${String(p.id)}`);
    }
  }
  const seen = new Set();
  const warnings = (state.board?.warnings || []).filter((w) => {
    const key = `${w.listNumber}:${String(w.playerId)}`;
    if (!listIds.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (warnings.length === 0) {
    els.injuryPanel.classList.add('hidden');
    return;
  }
  const outCount = warnings.filter((w) => w.severity === 'OUT').length;
  const dtdCount = warnings.length - outCount;
  els.injurySummaryTitle.textContent = `Injury Alerts (${outCount} Out, ${dtdCount} Day-to-Day)`;
  els.injuryCountBadge.textContent = String(warnings.length);
  els.injuryList.innerHTML = warnings
    .map(
      (w) => `
      <li class="injury-item">
        <span><strong>${esc(w.name)}</strong> (${esc(w.team)} · Pick #${w.listNumber}) — <strong>${esc(w.status)}</strong></span>
        <span class="injury-detail">${esc(w.detail || w.source)}</span>
      </li>
    `
    )
    .join('');
  els.injuryPanel.classList.remove('hidden');
}

function renderPulseDots(pulse) {
  if (!Array.isArray(pulse) || pulse.length === 0) return '';
  const last10 = pulse.slice(-10);
  return `
    <span class="pulse-dots" aria-label="Scored in ${last10.filter((g) => g.scored).length} of last ${last10.length} games">
      ${last10
        .map(
          (g) =>
            `<span class="pulse-dot ${g.scored ? 'scored' : ''}" title="${esc(
              `${g.date} ${g.homeAway === 'HOME' ? 'vs' : '@'} ${g.opponent}: ${g.goals}G, ${g.shots} SOG`
            )}"></span>`
        )
        .join('')}
    </span>
  `;
}

function renderWhyDrawer(p) {
  const bullets = [];
  if (p.injury.severity !== 'HEALTHY') {
    bullets.push(`Injury status: ${p.injury.status}${p.injury.detail ? ` — ${p.injury.detail}` : ''}`);
  }
  bullets.push(
    `Scored in ${p.stats.goalGames} of ${p.stats.gp} games (${pct(p.stats.goalGameRate)}), averaging ${p.stats.l5ShotsPerGame.toFixed(1)} shots over the last ${p.stats.l5Games || 5} games.`
  );
  for (const s of (p.signals || []).slice(0, 2)) {
    bullets.push(s.detail);
  }
  const safeNhlUrl =
    typeof p.nhlUrl === 'string' && p.nhlUrl.startsWith('https://www.nhl.com/player/')
      ? p.nhlUrl
      : null;
  return `
    <div class="why-drawer">
      <ul class="why-list">
        ${bullets.map((line) => `<li>${esc(line)}</li>`).join('')}
      </ul>
      <div class="why-foot">
        <span>G/GP: ${p.stats.goalsPerGame.toFixed(2)}${p.stats.shotsPer60 ? ` · ${p.stats.shotsPer60.toFixed(1)} SOG/60` : ''}${p.stats.ewmaToi ? ` · TOI ${esc(p.stats.ewmaToi)}` : ''}</span>
        ${safeNhlUrl ? `<a href="${esc(safeNhlUrl)}" target="_blank" rel="noopener noreferrer">NHL Stats</a>` : ''}
      </div>
    </div>
  `;
}

function renderPlayerItem(p, listNum) {
  const isPicked = String(state.selectedTicket[listNum]?.id) === String(p.id);
  const isExpanded = state.expandedIds.has(`${listNum}:${p.id}`);
  const isOut = p.injury.severity === 'OUT';
  const goalsToday = getPlayerGoalsToday(p);
  const isScored = goalsToday >= 1;
  const opp = p.matchup
    ? `${p.team} ${p.matchup.homeAway === 'HOME' ? 'vs' : '@'} ${p.matchup.opponent}${
        p.matchup.startTimeUTC ? ` · ${formatStartTime(p.matchup.startTimeUTC)}` : ''
      }`
    : p.team;

  const reasonClass =
    p.primarySignal?.tone === 'positive'
      ? 'reason-tag is-hot'
      : p.primarySignal?.tone === 'danger'
        ? 'reason-tag is-out'
        : p.primarySignal?.tone === 'caution'
          ? 'reason-tag is-caution'
          : 'reason-tag';

  return `
    <li class="player-item">
      <div class="player-row ${isPicked ? 'is-picked' : ''} ${isScored ? 'is-scored' : ''} ${isOut ? 'is-out' : ''}" data-row-list="${listNum}" data-row-id="${esc(p.id)}">
        <span class="rank-num ${p.rank === 1 && !isOut ? 'is-top' : ''}">#${p.rank}</span>

        <div class="player-info">
          <div class="player-name-row">
            <span class="player-name">${esc(p.name)}</span>
            ${renderScoredCheck(goalsToday)}
          </div>
          <div class="player-matchup">${esc(opp)}</div>
          <div class="player-meta-line">
            ${renderPulseDots(p.recentPulse)}
            <span class="${reasonClass}">${esc(p.primarySignal?.shortLabel || 'Consistent')}</span>
          </div>
        </div>

        <div class="player-right">
          <span class="win-pct ${p.rank === 1 && !isOut ? 'is-top' : ''}">${isOut ? 'OUT' : pct(p.winProbability)}</span>
          <div class="row-controls">
            <button type="button" class="why-btn" data-why-key="${listNum}:${esc(p.id)}" aria-expanded="${isExpanded}">
              ${isExpanded ? 'Hide' : 'Why?'}
            </button>
            <button type="button" class="pick-chip ${isPicked ? 'picked' : ''}" data-pick-list="${listNum}" data-pick-id="${esc(p.id)}" ${isOut ? 'disabled' : ''}>
              ${isPicked ? 'Picked' : 'Pick'}
            </button>
          </div>
        </div>
      </div>
      ${isExpanded ? renderWhyDrawer(p) : ''}
    </li>
  `;
}

function renderBoard() {
  const b = state.board;
  if (!b) return;

  if (b.noGamesToday) {
    els.boardContainer.innerHTML = `
      <div class="empty-state">
        <h2>No NHL Games Today</h2>
        <p>Tim Hortons Hockey Challenge pauses on off-days and keeps your streak safe.${
          b.nextGameDate ? ` Next games start ${esc(b.nextGameDate)}.` : ''
        }</p>
      </div>
    `;
    return;
  }

  els.boardContainer.innerHTML = [1, 2, 3]
    .map((num) => {
      const players = (b.lists?.[num] || []).filter(
        (p) => !(state.hideOut && p.injury.severity === 'OUT')
      );
      const hiddenOnMobile = state.mobileTab !== String(num) ? 'mobile-hidden' : '';

      return `
        <section class="pick-column ${hiddenOnMobile}" aria-label="Pick List #${num}">
          <div class="pick-col-head">
            <h2 class="pick-col-title">Pick #${num}</h2>
            <span class="pick-col-count">${players.length} players</span>
          </div>
          <ol class="player-list">
            ${
              players.length > 0
                ? players.map((p) => renderPlayerItem(p, num)).join('')
                : '<li class="why-drawer">No healthy players in this list. Uncheck “Hide injured” to view all.</li>'
            }
          </ol>
        </section>
      `;
    })
    .join('');

  els.boardContainer.querySelectorAll('[data-pick-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      selectPlayer(Number(btn.getAttribute('data-pick-list')), btn.getAttribute('data-pick-id'));
    });
  });

  els.boardContainer.querySelectorAll('[data-why-key]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const key = btn.getAttribute('data-why-key');
      if (state.expandedIds.has(key)) state.expandedIds.delete(key);
      else state.expandedIds.add(key);
      renderBoard();
    });
  });

  els.boardContainer.querySelectorAll('[data-row-id]').forEach((row) => {
    row.addEventListener('click', () => {
      const num = Number(row.getAttribute('data-row-list'));
      const id = row.getAttribute('data-row-id');
      const player = (state.board.lists?.[num] || []).find((p) => String(p.id) === String(id));
      if (player && player.injury.severity !== 'OUT') {
        selectPlayer(num, id);
      }
    });
  });
}

function selectPlayer(listNum, playerId) {
  const player = (state.board?.lists?.[listNum] || []).find(
    (p) => String(p.id) === String(playerId)
  );
  if (!player) return;
  state.selectedTicket[listNum] = player;
  saveTicket();
  renderTicketStrip();
  renderBoard();
}

function setMobileTab(numStr) {
  state.mobileTab = String(numStr);
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.getAttribute('data-list') === state.mobileTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  renderTicketStrip();
  renderBoard();
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMobileTab(btn.getAttribute('data-list')));
  });

  els.hideOutToggle.addEventListener('change', (e) => {
    state.hideOut = e.target.checked;
    renderBoard();
  });

  document.getElementById('btn-refresh').addEventListener('click', () => fetchBoard());
  document.getElementById('btn-open-privacy').addEventListener('click', () => els.privacyDialog.showModal());

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.getAttribute('data-close-dialog'))?.close();
    });
  });

  document.addEventListener('visibilitychange', () => {
    if (
      !document.hidden &&
      state.board &&
      !state.board.noGamesToday &&
      isTimHortonsBoard(state.board) &&
      !state.liveGoals?.allFinal &&
      Date.now() - state.lastGoalsFetchAt >= 60_000
    ) {
      fetchLiveGoals();
    }
  });
}

bindEvents();
initAds();
fetchBoard();
