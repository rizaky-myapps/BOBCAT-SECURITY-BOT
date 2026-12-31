const { config } = require('../config');
const { formatDateTime, parseDateTime } = require('../utils/date');

/*
 * Heures saisies dans les modals de la patrouille (« 19h05 », « 19:05 », « 19h », « 1905 »).
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const pad = (n) => String(n).padStart(2, '0');

/** « 19h05 » → { hours: 19, minutes: 5 } ; null si l'heure n'est pas valide. */
function parseClock(raw) {
  const value = String(raw ?? '').trim();
  const match = /^(\d{1,2})\s*(?:[hH:]\s*(\d{2})?)?$/.exec(value) ?? /^(\d{2})(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2] ?? 0);
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

/** Heure d'une date au format « 19h05 » (fuseau du .env). */
const formatClock = (date) => formatDateTime(date, config.timezone).split(' ')[1].replace(':', 'h');

/** Date à cette heure, le même jour (fuseau du .env) que `reference`. */
function sameDay(clock, reference) {
  const [day] = formatDateTime(reference, config.timezone).split(' ');
  return parseDateTime(`${day} ${pad(clock.hours)}:${pad(clock.minutes)}`, config.timezone);
}

/** Date la plus proche de `reference` à cette heure (à 12h près : 23h50 saisi à 0h10 → la veille). */
function clockNear(clock, reference = new Date()) {
  const date = sameDay(clock, reference);
  if (date - reference > 12 * HOUR) return new Date(date.getTime() - DAY);
  if (reference - date > 12 * HOUR) return new Date(date.getTime() + DAY);
  return date;
}

/** Première date à cette heure à partir de `start` (départ après minuit : le lendemain). */
function clockAfter(clock, start) {
  const date = sameDay(clock, start);
  return date < start ? new Date(date.getTime() + DAY) : date;
}

/** Durée lisible : « 2 min », « 45 min », « 1h05 ». */
function formatDuration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} minute${minutes > 1 ? 's' : ''}`;
  return `${Math.floor(minutes / 60)}h${pad(minutes % 60)}`;
}

module.exports = { HOUR, clockAfter, clockNear, formatClock, formatDuration, parseClock };
