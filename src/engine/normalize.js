/**
 * Normalization, date, and formatting helpers shared across providers and engine.
 */

const SUFFIX_RE = /\b(jr|sr|ii|iii|iv)\b/g;

/**
 * Normalize a player's full name for accent-insensitive, punctuation-insensitive matching.
 */
export function normalizeName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(SUFFIX_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Build a compact initial + last-name key (e.g. "Connor McDavid" -> "c mcdavid").
 * Handles abbreviated feeds like "C. McDavid" cleanly.
 */
export function shortNameKey(raw) {
  const norm = normalizeName(raw);
  if (!norm) return '';
  const parts = norm.split(' ');
  if (parts.length === 1) return parts[0];
  const firstInitial = parts[0][0] || '';
  const last = parts.slice(1).join(' ');
  return `${firstInitial} ${last}`.trim();
}

/**
 * Extract only the last name token for secondary disambiguation when team matches.
 */
export function lastNameKey(raw) {
  const norm = normalizeName(raw);
  if (!norm) return '';
  const parts = norm.split(' ');
  return parts[parts.length - 1] || '';
}

/**
 * Parse NHL TOI string ("19:45") or numeric seconds into integer seconds.
 */
export function parseToiToSeconds(toi) {
  if (typeof toi === 'number' && Number.isFinite(toi)) {
    return Math.max(0, Math.round(toi));
  }
  if (typeof toi !== 'string' || !toi.includes(':')) return 0;
  const [mStr, sStr] = toi.trim().split(':');
  const mins = Number.parseInt(mStr, 10);
  const secs = Number.parseInt(sStr, 10);
  if (!Number.isFinite(mins) || !Number.isFinite(secs)) return 0;
  return Math.max(0, mins * 60 + secs);
}

/**
 * Format integer seconds into "MM:SS".
 */
export function formatSecondsToToi(totalSeconds) {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Return YYYY-MM-DD in Eastern Time, respecting Tim's 3:00 AM ET game-day rollover.
 */
export function getHockeyDayET(now = new Date()) {
  const shifted = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Compute calendar day difference (dateB - dateA) for ISO YYYY-MM-DD strings.
 */
export function daysBetweenDates(dateA, dateB) {
  if (!dateA || !dateB) return null;
  const a = Date.parse(`${String(dateA).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(dateB).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Normalize NHL 3-letter team abbreviations across ESPN/community/NHL feeds.
 */
const TEAM_ALIAS = {
  LA: 'LAK',
  NJ: 'NJD',
  SJ: 'SJS',
  TB: 'TBL',
  WAS: 'WSH',
  MON: 'MTL',
  CLB: 'CBJ',
  NAS: 'NSH',
  VEG: 'VGK',
  UTA: 'UTA',
  UTAH: 'UTA',
  ARI: 'UTA',
  PHX: 'UTA',
};

export function normalizeTeamAbbrev(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const up = raw.trim().toUpperCase();
  return TEAM_ALIAS[up] || up;
}

/**
 * Clamp a number between min and max.
 */
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
