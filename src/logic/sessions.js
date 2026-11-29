// Focus and study sessions (spec §9.3, §12.3). Time comes from timestamps, never from timer
// ticks, so a phone sleeping in a pocket can't inflate or lose minutes. Pure functions.
import { toISODate } from './dates.js';

export const PRESETS = [10, 15, 25, 30, 50, 60];
// A running stretch longer than this since the last resume needs the owner to confirm it.
export const CONFIRM_AFTER_MIN = 120;

export const ACTIVITY_TYPES = {
  build_ship: 'Build / ship',
  customer_sales: 'Customer / sales',
  distribution: 'Distribution',
  experiment_research: 'Experiment / research',
  operations: 'Operations',
  learning: 'Learning',
  system_admin: 'System administration'
};
// Spec §9.2: learning and system admin stay visible but aren't Build mission work by default.
export const MISSION_TYPES = new Set(['build_ship', 'customer_sales', 'distribution', 'experiment_research', 'operations']);

const t = (iso) => new Date(iso).getTime();

/** Seconds of active time so far: closed intervals plus the open one, if running. */
export function activeSeconds(session, now = new Date()) {
  let ms = 0;
  for (const iv of session.intervals ?? []) if (iv.to) ms += t(iv.to) - t(iv.from);
  if (session.status === 'active' && session.last_resumed_at) ms += now.getTime() - t(session.last_resumed_at);
  return Math.max(0, Math.round(ms / 1000));
}

/** The open stretch's length in minutes (for the "were you really working?" check). */
export function openStretchMinutes(session, now = new Date()) {
  if (session.status !== 'active' || !session.last_resumed_at) return 0;
  return (now.getTime() - t(session.last_resumed_at)) / 60000;
}

export function startSession({ id, kind, now = new Date(), ...fields }) {
  const at = now.toISOString();
  return { id, kind, ...fields, date: toISODate(now), status: 'active', started_at: at, last_resumed_at: at, intervals: [], ended_at: null, active_seconds: 0 };
}

export function pauseSession(s, now = new Date()) {
  if (s.status !== 'active') return s;
  return { ...s, status: 'paused', intervals: [...(s.intervals ?? []), { from: s.last_resumed_at, to: now.toISOString() }], last_resumed_at: null };
}

export function resumeSession(s, now = new Date()) {
  if (s.status !== 'paused') return s;
  return { ...s, status: 'active', last_resumed_at: now.toISOString() };
}

/**
 * Finish. confirmedMinutes (optional) is the owner's own figure, e.g. after a long interruption;
 * it can only lower the measured time, never invent extra. The stored intervals are trimmed to it
 * so splitting across midnight stays consistent.
 */
export function finishSession(s, { now = new Date(), confirmedMinutes = null, ...fields } = {}) {
  const closed = s.status === 'active' ? pauseSession(s, now) : s;
  const measured = activeSeconds(closed, now);
  const confirmed = confirmedMinutes == null ? measured : Math.min(measured, Math.max(0, Math.round(confirmedMinutes * 60)));
  return { ...closed, ...fields, status: 'finished', ended_at: now.toISOString(), measured_seconds: measured, active_seconds: confirmed, intervals: trimIntervals(closed.intervals, confirmed) };
}

export function cancelSession(s, now = new Date()) {
  return { ...s, status: 'cancelled', ended_at: now.toISOString(), last_resumed_at: null, active_seconds: 0 };
}

/** A manual entry: no timer. If only a duration is known, it has no interval and is marked manual. */
export function manualSession({ id, kind, date, minutes, from = null, to = null, ...fields }) {
  const intervals = from && to ? [{ from, to }] : [];
  return { id, kind, ...fields, date, status: 'finished', manual: true, started_at: from, ended_at: to, intervals, active_seconds: Math.round(minutes * 60), measured_seconds: null };
}

function trimIntervals(intervals = [], keepSeconds) {
  let left = keepSeconds * 1000;
  const out = [];
  for (const iv of intervals) {
    if (left <= 0) break;
    const len = t(iv.to) - t(iv.from);
    if (len <= left) out.push(iv);
    else out.push({ from: iv.from, to: new Date(t(iv.from) + left).toISOString() });
    left -= Math.min(len, left);
  }
  return out;
}

/**
 * Minutes per local date for a set of finished sessions, with overlaps removed: two sessions
 * (or a timer and a manual entry) can't both claim the same minutes. Manual entries without
 * times are added to their own date, flagged so the owner can be asked about overlap.
 * Returns { [date]: { seconds, manualSeconds } }.
 */
export function secondsByDate(sessions) {
  const ivs = [];
  const out = {};
  const add = (d, k, v) => {
    out[d] ??= { seconds: 0, manualSeconds: 0 };
    out[d][k] += v;
  };
  for (const s of sessions) {
    if (s.deleted || s.status !== 'finished') continue;
    if (s.intervals?.length) for (const iv of s.intervals) ivs.push([t(iv.from), t(iv.to)]);
    else if (s.active_seconds) add(s.date, 'manualSeconds', s.active_seconds);
  }
  ivs.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const iv of ivs) {
    const lastIv = merged[merged.length - 1];
    if (lastIv && iv[0] <= lastIv[1]) lastIv[1] = Math.max(lastIv[1], iv[1]);
    else merged.push([...iv]);
  }
  // Split at local midnight.
  for (const [a, b] of merged) {
    let start = a;
    while (start < b) {
      const d = new Date(start);
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
      const end = Math.min(b, next);
      add(toISODate(d), 'seconds', Math.round((end - start) / 1000));
      start = end;
    }
  }
  return out;
}

/** Whole minutes per date (spec §4.1: floor of the day's aggregate). */
export function minutesByDate(sessions) {
  const by = secondsByDate(sessions);
  return Object.fromEntries(Object.entries(by).map(([d, v]) => [d, Math.floor((v.seconds + v.manualSeconds) / 60)]));
}
