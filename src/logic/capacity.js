// Daily capacity (spec §2.1). Classifies a day from real shifts, then looks up the day's
// mission targets. Pure: no database, no DOM. Owner figures live in settings, not here.
import { addDays } from './dates.js';

export const RULES_VERSION = 'v2.1';

export const DAY_CLASSES = {
  free: { label: 'Free day', scheduled: true },
  ordinary: { label: 'Shift day', scheduled: true },
  late_short: { label: 'Late shift', scheduled: true },
  long: { label: 'Long shift', scheduled: false },
  constrained: { label: 'Constrained', scheduled: false },
  recovery: { label: 'Recovery', scheduled: true },
  rest: { label: 'Rest day', scheduled: false }
};

// Days 1–7 and the "eligible suggestion" offered after proof (spec §2.1 table). Minutes.
export const START_TARGETS = {
  free: { build: 30, spanish: 10 },
  ordinary: { build: 15, spanish: 10 },
  late_short: { build: 20, spanish: 10 }
};
export const ELIGIBLE_TARGETS = {
  free: { build: 45, spanish: 15 },
  ordinary: { build: 20, spanish: 10 },
  late_short: { build: 30, spanish: 15 }
};
export const RECOVERY_TARGETS = { build: 10, spanish: 5 };
// Optional tiny actions: never scheduled, never a fake success.
export const TINY = {
  free: { build: 10, spanish: 5 },
  ordinary: { build: 10, spanish: 5 },
  late_short: { build: 10, spanish: 5 },
  long: { build: 5, spanish: 5 },
  constrained: { build: 5, spanish: 5 },
  recovery: { build: 5, spanish: 5 },
  rest: null
};
// Automated proposals stop here (spec §2.2); the owner can go further by hand.
export const PROPOSAL_CAPS = { free: 180, ordinary: 90, late_short: 90, spanish: 30 };

export const MISSION_DEFAULTS = {
  activation: null, // set on first V2 open
  targets: START_TARGETS,
  level: 'start', // 'start' until the owner accepts the eligible preset
  defaultBuffer: 45, // one-way travel + preparation minutes when a venue has no setting
  buffers: {}, // { [venue]: minutes }
  lateStart: '15:00', // a short shift starting at or after this leaves the day before it free
  longHours: 9,
  earlyStart: '10:00',
  lateFinish: '22:00'
};

const mins = (t) => {
  if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
const fmt = (m) => {
  const x = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
};

/** A shift's real interval in minutes from its date's midnight (crosses midnight if end <= start). */
export function shiftInterval(s) {
  const a = mins(s.start);
  const b = mins(s.end);
  if (a == null || b == null) return null;
  return { from: a, to: b <= a ? b + 1440 : b };
}

const live = (shifts, date) => shifts.filter((s) => !s.deleted && s.status !== 'cancelled' && s.date === date);

/**
 * What kind of day this is, from shifts alone. Missing times never get an invented start.
 * Returns { cls, reason, shifts, leaveBy, backBy, flags[] }.
 */
export function classifyDay(shifts, date, settings = {}) {
  const st = { ...MISSION_DEFAULTS, ...settings };
  const today = live(shifts, date).sort((x, y) => (x.start ?? '').localeCompare(y.start ?? ''));
  const flags = [];
  if (!today.length) return { cls: 'free', reason: 'No shift today', shifts: [], flags };

  const timed = today.map((s) => ({ s, iv: shiftInterval(s) }));
  if (timed.some((t) => !t.iv)) {
    return { cls: 'constrained', reason: 'Shift times missing, so the day can’t be planned around them', shifts: today, flags: ['missing_times'] };
  }
  for (let i = 1; i < timed.length; i++) if (timed[i].iv.from < timed[i - 1].iv.to) flags.push('overlap');
  const norm = (x) => String(x ?? '').trim().toLowerCase();
  const byVenue = Object.fromEntries(Object.entries(st.buffers ?? {}).map(([k, v]) => [norm(k), v]));
  const buffer = (s) => Number(byVenue[norm(s.venue)] ?? st.defaultBuffer);
  const first = timed[0];
  const last = timed[timed.length - 1];
  const leaveBy = fmt(first.iv.from - buffer(first.s));
  const backBy = fmt(last.iv.to + buffer(last.s));
  const base = { shifts: today, leaveBy, backBy, flags };

  // Late finish yesterday, early start today: too short a turnaround to plan work into.
  const prev = live(shifts, addDays(date, -1)).map(shiftInterval).filter(Boolean);
  const lateYesterday = prev.some((iv) => iv.to >= mins(st.lateFinish));
  if (lateYesterday && first.iv.from < mins(st.earlyStart)) {
    return { ...base, cls: 'constrained', reason: 'Late finish yesterday, early start today', flags: [...flags, 'short_turnaround'] };
  }
  if (timed.length > 1 || flags.includes('overlap')) {
    return { ...base, cls: 'constrained', reason: timed.length > 1 ? 'Two shifts today' : 'Shifts overlap', flags: flags.includes('overlap') ? flags : [...flags, 'double'] };
  }
  const elapsed = (first.iv.to - first.iv.from) / 60;
  if (elapsed >= st.longHours || Number(first.s.hours) >= st.longHours) {
    return { ...base, cls: 'long', reason: `Long shift (${elapsed.toFixed(elapsed % 1 ? 1 : 0)}h)`, protect: true };
  }
  if (first.iv.from >= mins(st.lateStart)) return { ...base, cls: 'late_short', reason: `Shift from ${first.s.start}` };
  return { ...base, cls: 'ordinary', reason: `Shift ${first.s.start}–${first.s.end}` };
}

/** Targets for a class under the owner's current settings. null = not scheduled. */
export function targetsFor(cls, settings = {}) {
  if (cls === 'recovery') return { ...RECOVERY_TARGETS };
  if (!DAY_CLASSES[cls]?.scheduled) return { build: null, spanish: null };
  const t = settings.targets?.[cls] ?? START_TARGETS[cls];
  return { build: t.build, spanish: t.spanish };
}

/**
 * Recovery (spec §2.3). gapDays counts completed days before today with no meaningful Build
 * or Spanish activity, stopping at the last active day. Rest-planned days don't count.
 * Then a gentle ladder: Recovery → reduced → normal.
 * activity: Set of dates with meaningful primary activity. both: Set of dates where both
 * scheduled missions had meaningful action. met: Set of dates where the plan was met.
 * restDays: Set of planned-rest dates.
 */
export function recoveryState({ date, activity, both = new Set(), met = new Set(), restDays = new Set(), lookback = 60 }) {
  // The gap is counted in planned (non-rest) days: a rest weekend plus one missed day isn't a gap of 3.
  let gap = 0;
  let span = 0;
  let d = addDays(date, -1);
  for (let i = 0; i < lookback && !activity.has(d); i++, d = addDays(d, -1)) {
    span += 1;
    if (!restDays.has(d)) gap += 1;
  }
  if (gap >= 2) return { stage: 'recovery', gap, reason: `${span >= lookback ? 'A while' : `${span} days`} since your last session` };
  // Since the most recent gap of 2+ days: how many return days so far?
  const since = [];
  let quiet = 0;
  for (let i = 1, x = addDays(date, -1); i <= lookback; i++, x = addDays(x, -1)) {
    if (activity.has(x)) {
      since.push(x);
      quiet = 0;
    } else if (!restDays.has(x)) {
      quiet += 1;
      if (quiet >= 2) break;
    }
  }
  // No recent gap, or the return is already a week old: back to normal planning.
  if (!since.length || quiet < 2 || since.length >= 7) return { stage: null, gap };
  const bothDays = since.filter((x) => both.has(x)).length;
  const metDays = since.filter((x) => met.has(x)).length;
  if (bothDays < 2) return { stage: 'recovery', gap: 0, reason: 'Coming back: keep it small for a couple of days' };
  if (metDays < 3) return { stage: 'reduced', gap: 0, reason: 'Two days back in a row: a lighter plan is on offer' };
  return { stage: null, gap: 0 };
}

/** Reduced plan between Recovery and normal: the class targets, capped. */
export function reducedTargets(cls, settings) {
  const t = targetsFor(cls, settings);
  if (t.build == null) return t;
  return { build: Math.min(t.build, 15), spanish: Math.min(t.spanish, 10) };
}
