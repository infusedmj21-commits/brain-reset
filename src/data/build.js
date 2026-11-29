// Build mission storage: the primary venture and its context, weekly objective, task queue,
// outcomes, parked ideas and the private income goal. Everything syncs; nothing is a constant.
import { db, getRow, live, remove, save } from '../db.js';
import { ideaEligibleOn } from '../logic/build.js';
import { today, weekStart } from '../logic/dates.js';
import { getActiveVenture, setActiveVenture } from './missions.js';

export { getActiveVenture, setActiveVenture };

export const listVentures = (database = db) => live('ventures', database);

export async function primaryVenture(database = db) {
  const { venture_id } = await getActiveVenture(database);
  if (!venture_id) return null;
  const v = await getRow('ventures', venture_id, database);
  return v && !v.deleted ? v : null;
}

/** Make a venture the primary one. Others stay as they are (nothing is deleted). */
export async function setPrimary(ventureId, { reason = null } = {}, database = db) {
  const v = await getRow('ventures', ventureId, database);
  if (v && v.status !== 'active') await save('ventures', { ...v, status: 'active' }, database);
  await setActiveVenture({ venture_id: ventureId, chosen_at: new Date().toISOString(), switch_reason: reason, next_action: null, task_id: null }, database);
}

export async function createVenture(name, database = db) {
  const id = `venture:${crypto.randomUUID()}`;
  await save('ventures', { id, name, status: 'active', notes: '', context: { phase: 'explore', rev: 1 } }, database);
  return id;
}

/** Versioned venture context: each edit bumps rev, so assessments know when they're stale. */
export async function updateContext(ventureId, patch, database = db) {
  const v = await getRow('ventures', ventureId, database);
  const ctx = { ...(v.context ?? {}), ...patch, rev: (v.context?.rev ?? 0) + 1, updated_at: new Date().toISOString() };
  return save('ventures', { ...v, context: ctx }, database);
}

// ---- Weekly objective (owner-approved; AI may only suggest) ----
const objectiveId = (monday) => `objective:${monday}`;
export async function getObjective(date = today(), database = db) {
  const r = await getRow('checkins', objectiveId(weekStart(date)), database);
  return r && !r.deleted ? r.values : null;
}
export async function setObjective(values, date = today(), database = db) {
  const monday = weekStart(date);
  return save('checkins', { id: objectiveId(monday), kind: 'weekly_objective', date: monday, values: { ...values, approved_at: new Date().toISOString() } }, database);
}

// ---- Tasks ----
export const listTasks = (database = db) => live('tasks', database);
export async function addTask(ventureId, fields, database = db) {
  return save('tasks', { id: crypto.randomUUID(), venture_id: ventureId, done_date: null, state: 'ready', created: today(), ...fields }, database);
}
export async function setTaskState(task, state, database = db) {
  return save('tasks', { ...task, state, done_date: state === 'done' ? today() : null }, database);
}
/** Start a task: it becomes the next action and the pinned entry point. */
export async function pinTask(task, database = db) {
  await save('tasks', { ...task, state: 'active' }, database);
  await setActiveVenture({ next_action: task.title, task_id: task.id, next_action_at: new Date().toISOString() }, database);
}

// ---- Outcomes (owner-confirmed; code de-duplicates) ----
export const listOutcomes = (database = db) => live('venture_outcomes', database);
export async function addOutcome(fields, database = db) {
  return save('venture_outcomes', { id: crypto.randomUUID(), date: today(), status: 'confirmed', ...fields }, database);
}
export const removeOutcome = (id, database = db) => remove('venture_outcomes', id, database);

// ---- Parked ideas (14-day cooling-off) ----
export const listIdeas = (database = db) => live('parked_ideas', database);
export async function parkIdea(summary, why, database = db) {
  const captured = today();
  return save('parked_ideas', { id: crypto.randomUUID(), summary, why: why || null, captured, eligible_date: ideaEligibleOn(captured), status: 'parked' }, database);
}
export async function decideIdea(idea, decision, note = null, database = db) {
  return save('parked_ideas', { ...idea, status: decision, decision, decision_note: note, reviewed_at: new Date().toISOString() }, database);
}

// ---- Private income goal and monthly actuals (manual, never bank-derived) ----
const GOAL = 'setting:income_goal';
export async function getGoal(database = db) {
  const r = await getRow('checkins', GOAL, database);
  return r && !r.deleted ? r.values : null;
}
export async function setGoal(values, database = db) {
  const current = (await getGoal(database)) ?? {};
  // Changing the basis starts a new series so different measures are never mixed.
  const series = current.basis && current.basis !== values.basis ? `s${Date.now()}` : current.series ?? 's1';
  return save('checkins', { id: GOAL, kind: 'setting', date: '', values: { ...current, ...values, series, currency: 'GBP' } }, database);
}
export async function goalEntries(database = db) {
  const goal = await getGoal(database);
  const rows = (await live('checkins', database)).filter((r) => r.kind === 'goal_actual');
  return rows.map((r) => r.values).filter((v) => !goal || v.series === goal.series);
}
export async function setGoalActual(period, amountMinor, database = db) {
  const goal = await getGoal(database);
  return save('checkins', { id: `goal:${goal.series}:${period}`, kind: 'goal_actual', date: `${period}-01`, values: { series: goal.series, period, basis: goal.basis, amount_minor: amountMinor, currency: 'GBP' } }, database);
}
