// Durable focus (Build) and study (Spanish) sessions. Each has one UUID from the moment it
// starts, is saved on every state change, and survives reloads, app updates and sync.
import { db, getRow, live, save } from '../db.js';
import { cancelSession, finishSession, manualSession, pauseSession, resumeSession, startSession } from '../logic/sessions.js';
import { markWorkStarted, setActiveVenture } from './missions.js';

const TABLE = { build: 'focus_sessions', spanish: 'study_sessions' };
const tableOf = (s) => (s.kind === 'build' ? 'focus_sessions' : 'study_sessions');

/** The open (active or paused) session of a kind, newest first, on any device that has synced. */
export async function openSession(kind, database = db) {
  const rows = (await live(TABLE[kind], database)).filter((s) => s.status === 'active' || s.status === 'paused');
  return rows.sort((a, b) => (b.started_at ?? '').localeCompare(a.started_at ?? ''))[0] ?? null;
}

export async function getSession(kind, id, database = db) {
  const row = await getRow(TABLE[kind], id, database);
  return row && !row.deleted ? row : null;
}

export async function begin(kind, fields = {}, database = db) {
  const s = startSession({ id: crypto.randomUUID(), kind, device: deviceLabel(), ...fields });
  await save(TABLE[kind], s, database);
  await markWorkStarted(s.date, database);
  return s;
}

export const pause = (s, database = db) => save(tableOf(s), pauseSession(s), database);
export const resume = (s, database = db) => save(tableOf(s), resumeSession(s), database);
export const cancel = (s, database = db) => save(tableOf(s), cancelSession(s), database);

/** Finish, then carry the next action forward so the next session has an entry point. */
export async function finish(s, { confirmedMinutes = null, activity_type, result, next_action, ...extra } = {}, database = db) {
  const done = finishSession(s, { confirmedMinutes, activity_type: activity_type ?? s.activity_type ?? null, result: result || null, next_action: next_action || null, ...extra });
  await save(tableOf(s), done, database);
  if (s.kind === 'build' && next_action) await setActiveVenture({ next_action, next_action_at: done.ended_at }, database);
  return done;
}

/** Work done away from the timer (offline, another device, an external class). */
export async function logManual(kind, { date, minutes, ...fields }, database = db) {
  const s = manualSession({ id: crypto.randomUUID(), kind, date, minutes, ...fields });
  await save(TABLE[kind], s, database);
  await markWorkStarted(date, database);
  return s;
}

export async function listSessions(kind, database = db) {
  return live(TABLE[kind], database);
}

function deviceLabel() {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : 'Computer';
}
