/**
 * PuckPulse Client Application — Minimal White & Red 3-List Pick Board
 * Zero sign-up, zero clutter, instant pattern picks for Pick #1, #2, and #3.
 */

const STORAGE_TICKET = 'puckpulse_ticket_v2';

const state = {
  board: null,
  mobileTab: '1',
  hideOut: true,
  expandedIds: new Set(),
  selectedTicket: { 1: null, 2: null, 3: null },
  error: null,
};

const els = {
  slateDate: document.getElementById('slate-date'),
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
  hideOutToggle: document.getElementById('hide-out-toggle'),
  copyLabel: document.getElementById('copy-ticket-label'),
  mobileTicketText: document.getElementById('mobile-ticket-text'),
  pasteDialog: document.getElementById('paste-dialog'),
  pasteForm: document.getElementById('paste-form'),
  pasteError: document.getElementById('paste-error'),
  privacyDialog: document.getElementById('privacy-dialog'),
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

/* ---- API Fetching ---- */
async function fetchBoard({ sample = false } = {}) {
  state.error = null;
  renderSkeleton();
  try {
    const url = sample ? '/api/board?preview=sample' : '/api/board';
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `Server error (${res.status})`);
    state.board = data;
    syncTicketFromBoard(data);
    renderAll();
  } catch (err) {
    state.error = err?.message || 'Unable to reach live NHL data right now.';
    renderError();
  }
}

async function submitCustomLists(payload) {
  els.pasteError.classList.add('hidden');
  const btn = document.getElementById('btn-analyze-custom');
  btn.disabled = true;
  btn.textContent = 'Ranking Lists...';
  try {
    const res = await fetch('/api/custom-board', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'Could not rank custom lists.');
    state.board = data;
    syncTicketFromBoard(data, true);
    els.pasteDialog.close();
    renderAll();
  } catch (err) {
    els.pasteError.textContent = err?.message || 'Failed to rank custom lists.';
    els.pasteError.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Rank My Lists';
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
  els.injuryPanel.classList.add('hidden');
  els.boardContainer.innerHTML = `
    <div class="empty-state">
      <h2>Could Not Load Today’s Picks</h2>
      <p>${esc(state.error)} Retry live sync or paste today’s Tim Hortons player lists directly.</p>
      <div class="empty-actions">
        <button type="button" class="btn-primary" id="err-retry">Try Again</button>
        <button type="button" class="btn-outline" id="err-paste">Paste Lists</button>
        <button type="button" class="btn-outline" id="err-sample">Sample Preview</button>
      </div>
    </div>
  `;
  document.getElementById('err-retry')?.addEventListener('click', () => fetchBoard());
  document.getElementById('err-paste')?.addEventListener('click', () => els.pasteDialog.showModal());
  document.getElementById('err-sample')?.addEventListener('click', () => fetchBoard({ sample: true }));
}

function renderAll() {
  const b = state.board;
  if (!b) return;

  const gameCount = Array.isArray(b.games) ? b.games.length : 0;
  els.slateDate.textContent = `${b.date} · ${gameCount} ${gameCount === 1 ? 'Game' : 'Games'}`;

  if (b.source !== 'tims-live-feed' && b.source !== 'tims-published' && !b.noGamesToday) {
    els.sourceBanner.classList.remove('hidden');
    if (b.source === 'manual-override') {
      els.sourceBannerTitle.textContent = 'Custom Tims Lists:';
      els.sourceBannerDesc.textContent = 'Ranked with live NHL game logs and ESPN injuries.';
      els.btnBannerLive.classList.remove('hidden');
    } else if (b.source === 'sample-preview') {
      els.sourceBannerTitle.textContent = 'Sample Preview:';
      els.sourceBannerDesc.textContent = 'Showing sample game logs run live through PuckPulse.';
      els.btnBannerLive.classList.remove('hidden');
    } else {
      els.sourceBannerTitle.textContent = 'Tonight’s NHL Scoring Tiers:';
      els.sourceBannerDesc.textContent = 'Showing tonight’s active NHL scorers. Tap Paste Lists to match exact Tims app groups.';
      els.btnBannerLive.classList.add('hidden');
    }
  } else {
    els.sourceBanner.classList.add('hidden');
  }

  renderTicketStrip();
  renderInjuries();
  renderBoard();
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
      return `
        <button type="button" class="ticket-slot ${active ? 'ticket-slot-active' : ''}" data-jump="${num}">
          <div class="ticket-slot-meta">
            <span class="ticket-slot-label">Pick #${num}</span>
            <div class="ticket-slot-name">${esc(p.name)}</div>
            <div class="ticket-slot-sub">${esc(p.team)} ${esc(opp)} · ${esc(p.primarySignal?.shortLabel || 'Top pick')}</div>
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
      return p ? `#${n} ${p.name.split(' ').slice(-1)[0]}` : `#${n} —`;
    })
    .join(' · ');
}

function renderInjuries() {
  const warnings = state.board?.warnings || [];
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
  return `
    <div class="why-drawer">
      <ul class="why-list">
        ${bullets.map((line) => `<li>${esc(line)}</li>`).join('')}
      </ul>
      <div class="why-foot">
        <span>Season G/GP: ${p.stats.goalsPerGame.toFixed(2)} · Model: ${pct(p.winProbability)}</span>
        ${p.nhlUrl ? `<a href="${esc(p.nhlUrl)}" target="_blank" rel="noopener noreferrer">NHL Stats</a>` : ''}
      </div>
    </div>
  `;
}

function renderPlayerItem(p, listNum) {
  const isPicked = String(state.selectedTicket[listNum]?.id) === String(p.id);
  const isExpanded = state.expandedIds.has(`${listNum}:${p.id}`);
  const isOut = p.injury.severity === 'OUT';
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
      <div class="player-row ${isPicked ? 'is-picked' : ''} ${isOut ? 'is-out' : ''}" data-pick-row="${listNum}:${esc(p.id)}">
        <span class="rank-num ${p.rank === 1 && !isOut ? 'is-top' : ''}">#${p.rank}</span>

        <div class="player-info">
          <div class="player-name-row">
            <span class="player-name">${esc(p.name)}</span>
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
        <div class="empty-actions">
          <button type="button" class="btn-primary" id="empty-sample">Preview Sample Slate</button>
          <button type="button" class="btn-outline" id="empty-paste">Paste Custom Lists</button>
        </div>
      </div>
    `;
    document.getElementById('empty-sample')?.addEventListener('click', () => fetchBoard({ sample: true }));
    document.getElementById('empty-paste')?.addEventListener('click', () => els.pasteDialog.showModal());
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

  // Bind explicit Pick buttons
  els.boardContainer.querySelectorAll('[data-pick-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      selectPlayer(Number(btn.getAttribute('data-pick-list')), btn.getAttribute('data-pick-id'));
    });
  });

  // Bind "Why?" expandable drawers
  els.boardContainer.querySelectorAll('[data-why-key]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const key = btn.getAttribute('data-why-key');
      if (state.expandedIds.has(key)) state.expandedIds.delete(key);
      else state.expandedIds.add(key);
      renderBoard();
    });
  });

  // Tapping anywhere on a healthy row selects that player quickly
  els.boardContainer.querySelectorAll('[data-pick-row]').forEach((row) => {
    row.addEventListener('click', () => {
      const [numStr, id] = row.getAttribute('data-pick-row').split(':');
      const num = Number(numStr);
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

async function copyTicket() {
  const lines = [1, 2, 3].map((n) => {
    const p = state.selectedTicket[n];
    return p ? `Pick #${n}: ${p.name} (${p.team}) — ${pct(p.winProbability)}` : `Pick #${n}: —`;
  });
  const text = `PuckPulse Picks (${state.board?.date || 'Today'})\n${lines.join('\n')}`;
  try {
    await navigator.clipboard.writeText(text);
    els.copyLabel.textContent = 'Copied!';
    document.getElementById('btn-mobile-copy').textContent = 'Copied!';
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
    btn.addEventListener('click', () => setMobileTab(btn.getAttribute('data-list')));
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

bindEvents();
fetchBoard();
