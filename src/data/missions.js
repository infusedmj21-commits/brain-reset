// Artemis V2 missions: settings, frozen daily plans, plan adjustments, activity history,
// motivation self-reports and the Build next action. All through save()/live() so it syncs.
import { db, getRow, live, save } from '../db.js';
import { MISSION_DEFAULTS, classifyDay, recoveryState } from '../logic/capacity.js';
import { addDays, today as todayISO, weekStart } from '../logic/dates.js';
import { adjustPlan, buildPlan, isScheduled, missionStatus } from '../logic/plan.js';
import { MISSION_TYPES, minutesByDate } from '../logic/sessions.js';

const SETTINGS = 'setting:missions';
const VENTURE = 'setting:active_venture';

export async function getMissionSettings(database = db) {
  const row = await getRow('checkins', SETTINGS, database);
  const v = row && !row.deleted ? row.values ?? {} : {};
  return { ...MISSION_DEFAULTS, ...v, targets: { ...MISSION_DEFAULTS.targets, ...(v.targets ?? {}) }, buffers: { ...(v.buffers ?? {}) } };
}
export async function setMissionSettings(patch, database = db) {
  const current = await getMissionSettings(database);
  return save('checkins', { id: SETTINGS, kind: 'setting', date: '', values: { ...current, ...patch } }, database);
}
/** V2 starts counting on the first day it's opened (idempotent). */
export async function ensureActivation(date = todayISO(), database = db) {
  const s = await getMissionSettings(database);
  if (!s.activation) await setMissionSettings({ activation: date }, database);
  return s.activation ?? date;
}

// ---- Build next action (the entry point for the next session) ----
export async function getActiveVenture(database = db) {
  const row = await getRow('checkins', VENTURE, database);
  return row && !row.deleted ? row.values ?? {} : {};
}
export async function setActiveVenture(patch, database = db) {
  const current = await getActiveVenture(database);
  return save('checkins', { id: VENTURE, kind: 'setting', date: '', values: { ...current, ...patch } }, database);
}

// ---- Sessions and minutes ----
export async function sessionsOf(table, database = db) {
  return (await live(table, database)).filter((s) => s.status === 'finished');
}
/** Minutes per date that count towards each mission. */
export async function missionMinutes(database = db) {
  const [focus, study] = await Promise.all([sessionsOf('focus_sessions', database), sessionsOf('study_sessions', database)]);
  const build = minutesByDate(focus.filter((s) => !s.activity_type || MISSION_TYPES.has(s.activity_type)));
  const spanish = minutesByDate(study.filter((s) => (s.deck ?? 'es') === 'es'));
  return { build, spanish, focus, study };
}

/** Dates with meaningful primary activity, for gaps and Recovery. Legacy Spanish ticks and reviews count. */
export async function activityPicture(database = db) {
  const [{ build, spanish }, reviews, habits, plans] = await Promise.all([
    missionMinutes(database),
    live('fc_reviews', database),
    live('habit_logs', database),
    live('mission_plans', database)
  ]);
  const spanishDays = new Set([
    ...Object.keys(spanish).filter((d) => spanish[d] > 0),
    ...reviews.filter((r) => r.deck === 'es').map((r) => r.date),
    ...habits.filter((h) => h.done && h.habit === 'spanish').map((h) => h.date)
  ]);
  const buildDays = new Set(Object.keys(build).filter((d) => build[d] > 0));
  const activity = new Set([...spanishDays, ...buildDays]);
  const byDate = new Map(plans.map((p) => [p.date, p]));
  const both = new Set();
  const met = new Set();
  const restDays = new Set();
  for (const p of plans) {
    if (p.mode === 'rest') restDays.add(p.date);
    const needB = isScheduled(p, 'build');
    const needS = isScheduled(p, 'spanish');
    if ((!needB || buildDays.has(p.date)) && (!needS || spanishDays.has(p.date)) && (needB || needS)) both.add(p.date);
    const sb = missionStatus(p, 'build', build[p.date] ?? 0, { dayOver: true });
    const ss = missionStatus(p, 'spanish', spanish[p.date] ?? 0, { dayOver: true });
    if (['met', 'rest', 'optional', 'optional_done'].includes(sb) && ['met', 'rest', 'optional', 'optional_done'].includes(ss) && (needB || needS)) met.add(p.date);
  }
  return { activity, both, met, restDays, build, spanish, plans: byDate };
}

// ---- Plans ----
export async function getPlan(date, database = db) {
  const p = await getRow('mission_plans', `day:${date}`, database);
  return p && !p.deleted ? p : null;
}

/**
 * Today's plan: created once from the roster and settings, then frozen.
 * Returns { plan, day, recovery, settings }.
 */
export async function ensurePlan(date = todayISO(), database = db) {
  await ensureActivation(date, database);
  const [settings, shifts, existing, picture] = await Promise.all([getMissionSettings(database), live('shifts', database), getPlan(date, database), activityPicture(database)]);
  const day = classifyDay(shifts, date, settings);
  const recovery = recoveryState({ date, activity: picture.activity, both: picture.both, met: picture.met, restDays: picture.restDays });
  let plan = existing;
  // A tentative plan (laid out earlier in the week) is rebuilt fresh on its own day, before any work.
  if (!plan || (plan.tentative && !plan.work_started)) {
    plan = buildPlan({ date, day, settings, recovery: recovery.stage });
    await save('mission_plans', existing ? { ...existing, ...plan, tentative: false } : plan, database);
  }
  await layOutWeek(date, shifts, settings, database);
  return { plan, day, recovery, settings, picture };
}

/**
 * Tentative plans for the rest of this ISO week (spec §4.2: "generate tentative weekly schedule
 * prospectively so absence does not magically remove days"). Never touches past days.
 */
async function layOutWeek(date, shifts, settings, database) {
  const monday = weekStart(date);
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    if (d <= date) continue;
    if (await getPlan(d, database)) continue;
    await save('mission_plans', { ...buildPlan({ date: d, day: classifyDay(shifts, d, settings), settings }), tentative: true }, database);
  }
}

/** Change today's plan, keeping an append-only record of the change. */
export async function changePlan(date, change, database = db) {
  const [plan, settings] = await Promise.all([getPlan(date, database), getMissionSettings(database)]);
  if (!plan) throw new Error('No plan for that day yet.');
  const { plan: next, adjustment } = adjustPlan(plan, change, { settings });
  await save('mission_plans', next, database);
  await save('plan_adjustments', { id: crypto.randomUUID(), ...adjustment }, database);
  return next;
}

export async function markWorkStarted(date, database = db) {
  const plan = await getPlan(date, database);
  if (plan && !plan.work_started) await save('mission_plans', { ...plan, work_started: true }, database);
}

// ---- Optional self-report (never a diagnosis) ----
export const MOTIVATION = ['Very low', 'Low', 'Okay', 'High', 'Very high'];
export async function getMotivation(date, database = db) {
  const r = await getRow('checkins', `motivation:${date}`, database);
  return r && !r.deleted ? r.values?.rating ?? null : null;
}
export async function setMotivation(date, rating, database = db) {
  return save('checkins', { id: `motivation:${date}`, kind: 'motivation', date, values: { rating, at: new Date().toISOString() } }, database);
}

export const yesterday = (date) => addDays(date, -1);
