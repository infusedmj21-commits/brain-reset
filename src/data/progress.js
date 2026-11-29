// Gathers the source facts progression is derived from, and records the few things that are
// stored as facts in their own right: weekly reviews, close-outs, life-admin ticks, capacity
// approvals, attention weeks, experiments, and the dates achievements were first earned.
import { db, getRow, live, save } from '../db.js';
import { addDays, today as todayISO, weekStart } from '../logic/dates.js';
import { ACHIEVEMENTS, RANK_RULES, XP_RULES, capacitySteps, computeXp, earnedAchievements, rankHistory, seasonFor } from '../logic/progression.js';
import { activityPicture, getMissionSettings } from './missions.js';

const kind = (rows, k) => rows.filter((r) => r.kind === k);

export async function loadFacts(date = todayISO(), database = db) {
  const [settings, plansArr, focus, study, outcomes, checkins, workouts, rounds, palace, unprompted, attention, experiments, picture] = await Promise.all([
    getMissionSettings(database),
    live('mission_plans', database),
    live('focus_sessions', database),
    live('study_sessions', database),
    live('venture_outcomes', database),
    live('checkins', database),
    live('workouts', database),
    live('sprint_rounds', database),
    live('palace_sessions', database),
    live('unprompted_sessions', database),
    live('attention_weeks', database),
    live('experiments', database),
    activityPicture(database)
  ]);
  const activation = settings.activation;
  const plans = new Map(plansArr.map((p) => [p.date, p]));
  const reviews = kind(checkins, 'review_v2').map((r) => ({ ...r.values, week: r.values?.week ?? r.date }));
  const explicit = {};
  for (const c of kind(checkins, 'closeout')) explicit[c.date] = c.values?.status ?? {};
  const cognitive = [
    ...rounds.map((r) => ({ id: r.id, date: r.date, t: r.finished_at ?? r.updated_at, what: 'Arithmetic sprint' })),
    ...palace.filter((p) => p.finished_at || p.score != null).map((p) => ({ id: p.id, date: p.date, t: p.finished_at ?? p.updated_at, what: 'Palace' })),
    ...unprompted.filter((u) => u.finished_at || u.status === 'done').map((u) => ({ id: u.id, date: u.date, t: u.finished_at ?? u.updated_at, what: 'Unprompted' }))
  ];
  const facts = {
    activation,
    today: date,
    settings,
    plans,
    plansArr,
    focus,
    study,
    outcomes,
    reviews,
    explicit,
    workouts: workouts.map((w) => ({ ...w, finished: Boolean(w.finished_at) })),
    admin: kind(checkins, 'life_admin').map((a) => ({ id: a.id, date: a.date, at: a.values?.at })),
    cognitive,
    approvals: kind(checkins, 'capacity_step').map((c) => c.values),
    attention,
    experiments,
    achievementRows: kind(checkins, 'achievement'),
    picture
  };
  const xp = computeXp(facts);
  facts.buildMin = xp.buildMin;
  facts.spanishMin = xp.spanishMin;
  facts.steps = capacitySteps(facts.approvals, facts);
  facts.xp = xp;
  facts.comeback = hadComeback(facts);
  return facts;
}

/** First activity after 7+ days without any (planned rest days excluded), on or after activation. */
function hadComeback(f) {
  if (!f.activation) return false;
  const dates = [...f.picture.activity].sort();
  for (const d of dates.filter((x) => x >= f.activation)) {
    let quiet = 0;
    for (let x = addDays(d, -1); quiet < 7 && !f.picture.activity.has(x); x = addDays(x, -1)) {
      if (!f.picture.restDays.has(x)) quiet += 1;
      if (x < addDays(d, -400)) break;
    }
    // A real return: there was activity before the quiet stretch (the very first session isn't a comeback).
    if (quiet >= 7 && dates.some((x) => x < d && x < addDays(d, -7))) return true;
  }
  return false;
}

/** Everything Progress and Today need, with new achievements and rank weeks persisted. */
export async function progressPicture(date = todayISO(), database = db) {
  const f = await loadFacts(date, database);
  const rank = rankHistory(f, date);
  const season = seasonFor(f.activation, date);
  const seasons = [];
  if (f.activation) for (let s = seasonFor(f.activation, f.activation); s && s.start <= date; s = seasonFor(f.activation, addDays(s.end, 1))) seasons.push(s);
  const earned = earnedAchievements({ ...f, seasons });
  const stored = new Map(f.achievementRows.map((r) => [r.id.replace('achievement:', ''), r]));
  const fresh = [];
  for (const id of earned) {
    if (!stored.has(id)) {
      const row = { id: `achievement:${id}`, kind: 'achievement', date, values: { unlocked_at: new Date().toISOString(), criterion_version: XP_RULES } };
      await save('checkins', row, database);
      stored.set(id, row);
      fresh.push(id);
    }
  }
  // Rank weeks are recorded once each; a later correction updates the record and marks it corrected.
  const existing = new Map((await live('rank_reviews', database)).map((r) => [r.id, r]));
  for (const h of rank.history) {
    const prev = existing.get(h.id);
    const snapshot = { week_start: h.week_start, rank: h.rank, promoted: h.promoted, rules: RANK_RULES, build: h.build, spanish: h.spanish, criteria: h.check?.criteria ?? null };
    if (!prev) await save('rank_reviews', { id: h.id, ...snapshot }, database);
    else if (prev.rank !== h.rank) await save('rank_reviews', { ...prev, ...snapshot, corrected: true, corrected_at: new Date().toISOString(), previous_rank: prev.rank }, database);
  }
  const achievements = ACHIEVEMENTS.map((a) => ({ ...a, unlocked: stored.get(a.id)?.values?.unlocked_at ?? null }));
  return { facts: f, rank, season, seasons, achievements, fresh };
}

// ---- Facts the owner records ----
export async function getReview(monday, database = db) {
  const r = await getRow('checkins', `review_v2:${monday}`, database);
  return r && !r.deleted ? r.values : null;
}
export async function saveReview(monday, values, { complete = false } = {}, database = db) {
  const prev = (await getReview(monday, database)) ?? {};
  const now = new Date();
  const v = { ...prev, ...values, week: monday };
  if (complete && !prev.completed_at) Object.assign(v, { completed_at: now.toISOString(), completed_date: todayISO(now) });
  return save('checkins', { id: `review_v2:${monday}`, kind: 'review_v2', date: monday, values: v }, database);
}

/** Close-out for a day: what moved, and explicit "didn't happen" marks (known, not unknown). */
export async function getCloseout(date, database = db) {
  const r = await getRow('checkins', `closeout:${date}`, database);
  return r && !r.deleted ? r.values : null;
}
export async function saveCloseout(date, values, database = db) {
  const prev = (await getCloseout(date, database)) ?? {};
  return save('checkins', { id: `closeout:${date}`, kind: 'closeout', date, values: { ...prev, ...values, status: { ...(prev.status ?? {}), ...(values.status ?? {}) } } }, database);
}

export async function markLifeAdmin(date = todayISO(), what = 'Life admin', database = db) {
  return save('checkins', { id: `admin:${date}`, kind: 'life_admin', date, values: { what, at: new Date().toISOString() } }, database);
}

/** Record an owner-approved workload change (the source of capacity steps). */
export async function recordApproval({ cls, from, to, fatigue = false }, database = db) {
  const date = todayISO();
  return save('checkins', { id: `capstep:${date}:${cls}`, kind: 'capacity_step', date, values: { date, cls, from, to, fatigue } }, database);
}

export const listAttention = (database = db) => live('attention_weeks', database);
export async function saveAttentionWeek(values, database = db) {
  return save('attention_weeks', { id: `attention:${values.week_start}`, ...values }, database);
}
export async function getAttentionSetting(database = db) {
  const r = await getRow('checkins', 'setting:attention', database);
  return r && !r.deleted ? r.values : { stage: 0, holds: 0 };
}
export async function setAttentionSetting(values, database = db) {
  return save('checkins', { id: 'setting:attention', kind: 'setting', date: '', values: { ...(await getAttentionSetting(database)), ...values } }, database);
}

export const listExperiments = (database = db) => live('experiments', database);
export async function saveExperiment(values, database = db) {
  return save('experiments', { id: values.id ?? crypto.randomUUID(), ...values }, database);
}

export const currentMonday = (date = todayISO()) => weekStart(date);
export const lastMonday = (date = todayISO()) => addDays(weekStart(date), -7);
