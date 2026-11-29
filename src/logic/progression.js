// Artemis V2 progression (spec §4): XP rules v1, levels, weekly rank gates, seasons and
// achievements. Everything here is DERIVED from source facts (sessions, outcomes, plans,
// reviews…), never stored as a counter, so both devices compute the same totals and edits
// or undo correct them. Pure functions only. AI scores never enter these calculations.
import { addDays, daysBetween, weekStart } from './dates.js';
import { MISSION_TYPES, minutesByDate } from './sessions.js';

export const XP_RULES = 'xp-v1';
export const RANK_RULES = 'rank-v1';
export const SKILLS = {
  execution: 'Execution',
  spanish: 'Spanish',
  discipline: 'Discipline',
  fitness: 'Fitness',
  life: 'Life management',
  cognitive: 'Cognitive practice'
};
export const SUPPORTING = ['fitness', 'life', 'cognitive'];
const CAP = { buildMin: 180, spanishXp: 60, outcomes: 2, evidence: 1, met: 2, supporting: 30 };

/** Level thresholds: L1 0, L2 100, L3 225, L4 375, L5 550, L6 750 … (spec §4.1). */
export const levelThreshold = (L) => 100 * (L - 1) + (25 * (L - 1) * (L - 2)) / 2;
export function levelFor(xp) {
  let L = 1;
  while (levelThreshold(L + 1) <= xp) L += 1;
  const from = levelThreshold(L);
  const to = levelThreshold(L + 1);
  return { level: L, xp, from, to, into: xp - from, span: to - from };
}

const byTimeThenId = (a, b) => (a.t ?? '').localeCompare(b.t ?? '') || String(a.id).localeCompare(String(b.id));

/**
 * XP events per date. facts: { activation, plans[], focus[], study[], outcomes[], reviews[],
 * workouts[], admin[], cognitive[] }. Only dates on/after activation count (legacy rows earn nothing).
 * Returns { byDate: { [date]: { execution, spanish, discipline, fitness, life, cognitive, total, items[] } }, totals }.
 */
export function computeXp(facts) {
  const from = facts.activation;
  const inEra = (d) => from && d && d >= from;
  const focus = (facts.focus ?? []).filter((s) => s.status === 'finished' && inEra(s.date));
  const study = (facts.study ?? []).filter((s) => s.status === 'finished' && inEra(s.date) && (s.deck ?? 'es') === 'es');
  const buildMin = minutesByDate(focus.filter((s) => !s.activity_type || MISSION_TYPES.has(s.activity_type)));
  const spanishMin = minutesByDate(study);
  const byDate = {};
  const day = (d) => (byDate[d] ??= { execution: 0, spanish: 0, discipline: 0, fitness: 0, life: 0, cognitive: 0, total: 0, items: [] });
  const add = (d, skill, xp, what, id) => {
    if (!xp) return;
    const x = day(d);
    x[skill] += xp;
    x.total += xp;
    x.items.push({ skill, xp, what, id });
  };

  for (const [d, m] of Object.entries(buildMin)) if (inEra(d)) add(d, 'execution', Math.min(m, CAP.buildMin), `${Math.min(m, CAP.buildMin)} Build min`, `build:${d}`);
  for (const [d, m] of Object.entries(spanishMin)) if (inEra(d)) add(d, 'spanish', Math.min(m * 2, CAP.spanishXp), `${m} Spanish min`, `spanish:${d}`);

  // Outcomes: evidence 60 (1/day), outputs 40, at most 2 awards a day, duplicates never count.
  const outs = (facts.outcomes ?? [])
    .filter((o) => !o.deleted && o.status !== 'rejected' && !o.duplicate_of && inEra(o.date))
    .map((o) => ({ ...o, t: o.created_at ?? o.updated_at }))
    .sort(byTimeThenId);
  const outDay = {};
  for (const o of outs) {
    const c = (outDay[o.date] ??= { n: 0, ev: 0 });
    if (c.n >= CAP.outcomes) continue;
    const evidence = o.type === 'evidence' && c.ev < CAP.evidence;
    add(o.date, 'execution', evidence ? 60 : 40, evidence ? 'External evidence' : 'Meaningful output', o.id);
    c.n += 1;
    if (evidence) c.ev += 1;
  }

  // Discipline: scheduled target met (10 each, max 2/day; no optional or rest bonus).
  const planList = facts.plans instanceof Map ? [...facts.plans.values()] : facts.plans ?? [];
  for (const p of planList) {
    if (!inEra(p.date) || p.tentative) continue;
    let n = 0;
    for (const [m, mins] of [['build', buildMin[p.date] ?? 0], ['spanish', spanishMin[p.date] ?? 0]]) {
      const t = p.rank_targets?.[m];
      if (t != null && t > 0 && mins >= t && n < CAP.met) {
        add(p.date, 'discipline', 10, `${m === 'build' ? 'Build' : 'Spanish'} target met`, `met:${p.date}:${m}`);
        n += 1;
      }
    }
  }
  // Resistance: pre-declared, ≥10 active minutes (or a shorter session with a recorded outcome); 1/day.
  const resist = {};
  for (const s of focus.filter((x) => x.resistance).map((x) => ({ ...x, t: x.started_at })).sort(byTimeThenId)) {
    const linked = (facts.outcomes ?? []).some((o) => !o.deleted && o.session_id === s.id);
    if (resist[s.date] || ((s.active_seconds ?? 0) < 600 && !linked)) continue;
    resist[s.date] = true;
    add(s.date, 'discipline', 15, 'Against resistance', s.id);
  }
  // Weekly review: once per ISO week, when actually completed (not for generating a report).
  const weeks = new Set();
  for (const r of (facts.reviews ?? []).filter((r) => r.completed_at && inEra(addDays(r.week, 6))).sort((a, b) => a.completed_at.localeCompare(b.completed_at))) {
    if (weeks.has(r.week)) continue;
    weeks.add(r.week);
    add(inEra(r.completed_date) ? r.completed_date : addDays(r.week, 6), 'discipline', 20, 'Weekly review', `review:${r.week}`);
  }

  // Supporting skills share a 30/day cap, allocated in time order then id.
  const support = [
    ...(facts.workouts ?? []).filter((w) => w.finished && inEra(w.date)).map((w) => ({ d: w.date, skill: 'fitness', xp: 20, what: 'Workout', id: w.id, t: w.finished_at ?? w.updated_at })),
    ...(facts.admin ?? []).filter((a) => inEra(a.date)).map((a) => ({ d: a.date, skill: 'life', xp: 10, what: 'Life admin', id: a.id, t: a.at ?? a.updated_at })),
    ...(facts.cognitive ?? []).filter((c) => inEra(c.date)).map((c) => ({ d: c.date, skill: 'cognitive', xp: 5, what: c.what ?? 'Cognitive practice', id: c.id, t: c.t }))
  ].sort((a, b) => a.d.localeCompare(b.d) || byTimeThenId(a, b));
  const used = {};
  const once = new Set();
  for (const e of support) {
    const k = `${e.d}:${e.skill}`;
    if (once.has(k)) continue; // each supporting award is 1/day
    const left = CAP.supporting - (used[e.d] ?? 0);
    if (left <= 0) continue;
    const xp = Math.min(e.xp, left);
    once.add(k);
    used[e.d] = (used[e.d] ?? 0) + xp;
    add(e.d, e.skill, xp, e.what, e.id);
  }

  const totals = { execution: 0, spanish: 0, discipline: 0, fitness: 0, life: 0, cognitive: 0, total: 0 };
  for (const x of Object.values(byDate)) for (const k of Object.keys(totals)) totals[k] += x[k];
  return { byDate, totals, buildMin, spanishMin };
}

// ---------------------------------------------------------------- weeks and rank

export const TIERS = ['Iron', 'Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Master', 'Grandmaster', 'Challenger'];
// Promotion gates (spec §4.2 table). attain = both missions' met/scheduled each qualifying week.
export const GATES = {
  Bronze: { weeks: 2, attain: 0.6, outputs: 0, evidence: 0, steps: 0 },
  Silver: { weeks: 4, attain: 0.7, outputs: 0, evidence: 0, steps: 0 },
  Gold: { weeks: 4, attain: 0.8, outputs: 2, evidence: 0, steps: 1 },
  Platinum: { weeks: 6, attain: 0.8, outputs: 4, evidence: 2, steps: 2 },
  Diamond: { weeks: 8, attain: 0.85, outputs: 6, evidence: 3, steps: 3 },
  Master: { weeks: 10, attain: 0.85, outputs: 8, evidence: 4, steps: 3 },
  Grandmaster: { weeks: 12, attain: 0.9, outputs: 10, evidence: 6, steps: 4 },
  Challenger: { weeks: 16, attain: 0.9, outputs: 12, evidence: 8, steps: 4 }
};
export const MIN_SCHEDULED = 3;
export const MIN_COVERAGE = 0.8;

/**
 * One ISO week (Monday–Sunday) for one mission. Days with a plan that schedules the mission count
 * as scheduled; exemptions are out. known = met, partial, or explicitly not met (close-out); a
 * scheduled day with no record is unknown, never a fabricated zero or a perfect score.
 */
export function missionWeek(mission, monday, { plans, minutes, explicit = {}, until = null }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter((d) => !until || d <= until);
  let scheduled = 0;
  let met = 0;
  let partial = 0;
  let notMet = 0;
  let rest = 0;
  let unplanned = 0;
  for (const d of days) {
    const p = plans.get(d);
    if (!p) {
      unplanned += 1;
      continue;
    }
    const t = p.rank_targets?.[mission];
    if (t == null || t <= 0) {
      rest += 1;
      continue;
    }
    scheduled += 1;
    const m = minutes[d] ?? 0;
    if (m >= t) met += 1;
    else if (m > 0) partial += 1;
    else if (explicit[d]?.[mission] === 'not_met') notMet += 1;
  }
  const known = met + partial + notMet;
  return {
    mission, monday, scheduled, known, met, partial, notMet, unknown: scheduled - known, rest, unplanned,
    coverage: scheduled ? known / scheduled : null,
    adherence: known ? met / known : null, // for display
    attainment: scheduled ? met / scheduled : null // for promotion: unknown can't boost it
  };
}

/** How a completed week counts towards rank: 'qualifying', 'poor' (breaks a run), 'neutral' or 'unknown' (pause). */
export function weekVerdict(b, s, threshold) {
  if (b.unplanned > 0 || s.unplanned > 0) return { kind: 'unknown', why: 'Some days had no plan, so the week is incomplete' };
  if (b.scheduled < MIN_SCHEDULED || s.scheduled < MIN_SCHEDULED) return { kind: 'neutral', why: `Fewer than ${MIN_SCHEDULED} scheduled days for a mission (constrained week)` };
  if (b.coverage < MIN_COVERAGE || s.coverage < MIN_COVERAGE) return { kind: 'unknown', why: 'Under 80% of scheduled days have a record' };
  if (b.attainment >= threshold && s.attainment >= threshold) return { kind: 'qualifying' };
  return { kind: 'poor', why: 'Below the attainment needed on at least one mission' };
}

/** Count distinct outcomes inside a set of weeks. */
function outcomesIn(outcomes, mondays) {
  const set = new Set(mondays);
  const inWeeks = outcomes.filter((o) => !o.deleted && !o.duplicate_of && o.status !== 'rejected' && set.has(weekStart(o.date)));
  return { outputs: inWeeks.length, evidence: inWeeks.filter((o) => o.type === 'evidence').length };
}

/**
 * Can the owner be promoted to `tier` as of the week ending on lastMonday+6? Looks back over at most
 * twice the needed weeks; unknown and neutral weeks pause the run, a poor week breaks it.
 */
export function gateCheck(tier, lastMonday, ctx) {
  const g = GATES[tier];
  const qualifying = [];
  let broke = false;
  for (let i = 0; i < g.weeks * 2 && qualifying.length < g.weeks; i++) {
    const monday = addDays(lastMonday, -7 * i);
    if (ctx.activation && addDays(monday, 6) < ctx.activation) break;
    const b = missionWeek('build', monday, { ...ctx, minutes: ctx.buildMin });
    const s = missionWeek('spanish', monday, { ...ctx, minutes: ctx.spanishMin });
    const v = weekVerdict(b, s, g.attain);
    if (v.kind === 'qualifying') qualifying.push(monday);
    else if (v.kind === 'poor') {
      broke = true;
      break;
    }
  }
  const o = outcomesIn(ctx.outcomes ?? [], qualifying);
  const criteria = [
    { key: 'weeks', need: g.weeks, have: qualifying.length, label: `${g.weeks} qualifying week${g.weeks === 1 ? '' : 's'} at ${Math.round(g.attain * 100)}% on both missions` },
    ...(g.outputs ? [{ key: 'outputs', need: g.outputs, have: o.outputs, label: `${g.outputs} distinct Build outputs in those weeks` }] : []),
    ...(g.evidence ? [{ key: 'evidence', need: g.evidence, have: o.evidence, label: `${g.evidence} of them external evidence` }] : []),
    ...(g.steps ? [{ key: 'steps', need: g.steps, have: ctx.steps ?? 0, label: `${g.steps} sustained workload step${g.steps === 1 ? '' : 's'}` }] : [])
  ];
  return { tier, met: criteria.every((c) => c.have >= c.need), criteria, qualifying, broke };
}

/**
 * Replay completed weeks from activation to decide rank: at most one promotion a week, no
 * automatic demotion, best rank kept. Returns { current, best, history[], next }.
 */
export function rankHistory(ctx, todayDate) {
  const history = [];
  let current = 'Iron';
  let best = 'Iron';
  if (!ctx.activation) return { current, best, history, next: null };
  const first = weekStart(ctx.activation);
  const lastComplete = addDays(weekStart(todayDate), -7);
  for (let m = first; m <= lastComplete; m = addDays(m, 7)) {
    const nt = nextTier(current);
    const check = nt ? gateCheck(nt, m, ctx) : null;
    const b = missionWeek('build', m, { ...ctx, minutes: ctx.buildMin });
    const s = missionWeek('spanish', m, { ...ctx, minutes: ctx.spanishMin });
    const promoted = Boolean(check?.met);
    if (promoted) current = nt;
    if (TIERS.indexOf(current) > TIERS.indexOf(best)) best = current;
    history.push({ id: `rank:${m}:${RANK_RULES}`, week_start: m, build: b, spanish: s, rank: current, promoted, check });
  }
  const nt = nextTier(current);
  return { current, best, history, next: nt ? gateCheck(nt, lastComplete, ctx) : null, inactive: history.length > 0 && history.slice(-2).every((h) => h.build.known === 0 && h.spanish.known === 0) };
}
export const nextTier = (t) => TIERS[TIERS.indexOf(t) + 1] ?? null;

/**
 * Sustained capacity steps: an approved increase of the free or shift-day Build target of ≥15 min
 * above the previous sustained preset, followed by ≥2 eligible weeks at ≥80% Build attainment with
 * no reported harmful fatigue. The highest sustained preset is tracked; dips and re-raises don't double count.
 */
export function capacitySteps(approvals, ctx) {
  let sustained = { free: 30, ordinary: 15 }; // step 0 baseline
  let steps = 0;
  for (const a of [...approvals].sort((x, y) => x.date.localeCompare(y.date))) {
    if (!['free', 'ordinary'].includes(a.cls) || a.to - sustained[a.cls] < 15 || a.fatigue) continue;
    let good = 0;
    for (let m = weekStart(addDays(a.date, 7)); m <= weekStart(ctx.today) && good < 2; m = addDays(m, 7)) {
      const b = missionWeek('build', m, { ...ctx, minutes: ctx.buildMin });
      if (b.unplanned === 0 && b.scheduled >= MIN_SCHEDULED && b.coverage >= MIN_COVERAGE && b.attainment >= 0.8) good += 1;
    }
    if (good >= 2) {
      sustained = { ...sustained, [a.cls]: a.to };
      steps += 1;
    }
  }
  return steps;
}

// ---------------------------------------------------------------- seasons and achievements

export const SEASON_DAYS = 28;
export const SEASON_WEEKS = ['Establish rhythm', 'Execute, ship, test', 'Persist when novelty fades', 'Consolidate, review, recover'];
export const SEASON_THEMES = ['Showing up', 'Shipping', 'Evidence', 'Momentum', 'Depth', 'Craft'];

export function seasonFor(activation, date) {
  if (!activation) return null;
  const n = Math.floor(daysBetween(activation, date) / SEASON_DAYS);
  const start = addDays(activation, n * SEASON_DAYS);
  const dayIn = daysBetween(start, date);
  return { index: n + 1, id: `season:${activation}:${n + 1}`, start, end: addDays(start, SEASON_DAYS - 1), day: dayIn + 1, week: Math.floor(dayIn / 7) + 1, weekName: SEASON_WEEKS[Math.floor(dayIn / 7)], theme: SEASON_THEMES[n % SEASON_THEMES.length] };
}

/** Season progress as fractions (never one blended percentage). */
export function seasonProgress(season, ctx, targets = { bothDays: 15, outputs: 4, spanishWeeks: 4 }) {
  const days = Array.from({ length: SEASON_DAYS }, (_, i) => addDays(season.start, i)).filter((d) => d <= ctx.today);
  const both = days.filter((d) => {
    const p = ctx.plans.get(d);
    if (!p) return false;
    const okB = !(p.rank_targets?.build > 0) || (ctx.buildMin[d] ?? 0) >= p.rank_targets.build;
    const okS = !(p.rank_targets?.spanish > 0) || (ctx.spanishMin[d] ?? 0) >= p.rank_targets.spanish;
    return (p.rank_targets?.build > 0 || p.rank_targets?.spanish > 0) && okB && okS;
  }).length;
  const outs = (ctx.outcomes ?? []).filter((o) => !o.deleted && !o.duplicate_of && o.date >= season.start && o.date <= season.end).length;
  const weeksWithSpanish = [0, 1, 2, 3].filter((w) => days.slice(w * 7, w * 7 + 7).some((d) => (ctx.spanishMin[d] ?? 0) > 0)).length;
  return [
    { key: 'both', label: 'Both-mission days', have: both, need: targets.bothDays },
    { key: 'outputs', label: 'Outputs and tests', have: outs, need: targets.outputs },
    { key: 'spanish', label: 'Weeks with Spanish', have: weeksWithSpanish, need: targets.spanishWeeks }
  ];
}

export const ACHIEVEMENTS = [
  { id: 'first-move', title: 'First Move', desc: 'A Build session of 10 minutes or more' },
  { id: 'first-words', title: 'First Words', desc: '5 minutes of Spanish' },
  { id: 'first-ship', title: 'First Ship', desc: 'A genuine release recorded as an outcome' },
  { id: 'against-resistance', title: 'Against Resistance', desc: '5 sessions on something you’d been putting off' },
  { id: 'evidence-over-ego', title: 'Evidence Over Ego', desc: '5 external evidence events, good or bad' },
  { id: 'the-comeback', title: 'The Comeback', desc: 'Back after a gap of 7 days or more' },
  { id: 'first-100-hours', title: 'First 100 Hours', desc: '100 hours of eligible Build time' },
  { id: 'showing-up', title: 'Showing Up', desc: '15 both-mission days in one season' },
  { id: 'steady-voice', title: 'Steady Voice', desc: '12 speaking or listening days in one season' }
];

/** Which achievements the facts support right now (stored once, with the date first seen). */
export function earnedAchievements(ctx) {
  const era = (d) => ctx.activation && d >= ctx.activation;
  const focus = (ctx.focus ?? []).filter((s) => s.status === 'finished' && era(s.date) && (!s.activity_type || MISSION_TYPES.has(s.activity_type)));
  const study = (ctx.study ?? []).filter((s) => s.status === 'finished' && era(s.date));
  const outs = (ctx.outcomes ?? []).filter((o) => !o.deleted && !o.duplicate_of && era(o.date));
  const got = new Set();
  if (focus.some((s) => (s.active_seconds ?? 0) >= 600)) got.add('first-move');
  if (study.some((s) => (s.active_seconds ?? 0) >= 300)) got.add('first-words');
  if (outs.some((o) => o.release)) got.add('first-ship');
  if (new Set(focus.filter((s) => s.resistance && (s.active_seconds ?? 0) >= 600).map((s) => s.id)).size >= 5) got.add('against-resistance');
  if (outs.filter((o) => o.type === 'evidence').length >= 5) got.add('evidence-over-ego');
  if (ctx.comeback) got.add('the-comeback');
  if (Object.values(ctx.buildMin ?? {}).reduce((t, m) => t + m, 0) >= 6000) got.add('first-100-hours');
  for (const season of ctx.seasons ?? []) {
    const p = seasonProgress(season, ctx);
    if (p[0].have >= 15) got.add('showing-up');
    const oral = new Set(study.filter((s) => s.date >= season.start && s.date <= season.end && ((s.oral_seconds ?? 0) > 0 || ['speaking', 'listening'].includes(s.practice))).map((s) => s.date));
    if (oral.size >= 12) got.add('steady-voice');
  }
  return got;
}

// ---------------------------------------------------------------- attention campaign

// Weekly-average daily targets for recreational feeds, in minutes (spec §2.3). A default ladder:
// the owner picks the starting stage; nothing moves without explicit acceptance.
export const ATTENTION_STAGES = [375, 345, 315, 285, 255, 225, 195, 165, 135, 105, 75, 45, 30];

/** Daily average for a logged week, only meaningful when the week is fully covered. */
export function attentionAverage(w) {
  if (!w.covered_days) return null;
  return (Number(w.tiktok_minutes ?? 0) + Number(w.other_minutes ?? 0)) / w.covered_days;
}

/** Eligible to propose the next stage: the last two COMPLETE measured weeks at or under target, reported manageable. */
export function attentionEligible(weeks, target) {
  const complete = weeks.filter((w) => w.covered_days >= 7).sort((a, b) => b.week_start.localeCompare(a.week_start)).slice(0, 2);
  if (complete.length < 2) return { eligible: false, why: 'Needs two complete measured weeks' };
  if (!complete.every((w) => attentionAverage(w) <= target)) return { eligible: false, why: 'Not yet under the target for two full weeks' };
  if (!complete.every((w) => w.manageable)) return { eligible: false, why: 'Only once you say the current target feels manageable' };
  return { eligible: true };
}

// ---------------------------------------------------------------- workload proposals (spec §2.1)

/**
 * The one-time offer after the light first week: ≥5 scheduled days with meaningful action in the
 * first 7 days and no reported worsening fatigue. Needs the owner's confirmation; never automatic.
 */
export function eligibleOffer({ settings, date, plans, activity, fatigue = false }) {
  if (!settings.activation || settings.level !== 'start' || settings.offer_declined) return null;
  if (date < addDays(settings.activation, 7) || fatigue) return null;
  let n = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(settings.activation, i);
    const p = plans.get(d);
    if (p && (p.rank_targets?.build > 0 || p.rank_targets?.spanish > 0) && activity.has(d)) n += 1;
  }
  return n >= 5 ? { days: n } : null;
}

/**
 * Weekly-review workload proposal from the last two completed ISO weeks (deterministic; the
 * owner can accept, keep, or go smaller). weeks = [{build, spanish}] newest first, as missionWeek().
 * Increases need: both weeks ≥80% attainment and coverage, ≥3 scheduled days, ≥2 weeks since the
 * last increase, and the owner confirming roster and sleep allow it (never inferred from missing logs).
 * Build +15 on free and ordinary days, Spanish +5, capped; long/constrained are never raised.
 */
export function workloadProposal({ weeks, targets, caps, lastIncrease, date }) {
  if (weeks.length < 2) return { kind: 'maintain', why: 'Needs two completed weeks' };
  const ok = (w) => w.unplanned === 0 && w.scheduled >= MIN_SCHEDULED && w.coverage >= MIN_COVERAGE;
  const strong = (m) => weeks.every((w) => ok(w[m]) && w[m].attainment >= 0.8);
  const weak = (m) => weeks.every((w) => ok(w[m]) && w[m].attainment < 0.6);
  if (['build', 'spanish'].some((m) => weeks.some((w) => !ok(w[m])))) return { kind: 'maintain', why: 'Not enough recorded days to judge; keep the current targets' };
  const options = [];
  const tooSoon = lastIncrease && daysBetween(lastIncrease, date) < 14;
  if (strong('build') && !tooSoon) {
    const free = Math.min(targets.free.build + 15, caps.free);
    const ordinary = Math.min(targets.ordinary.build + 15, caps.ordinary);
    if (free > targets.free.build || ordinary > targets.ordinary.build) options.push({ kind: 'increase', mission: 'build', change: { free, ordinary }, label: `Build ${targets.free.build}→${free} min on free days, ${targets.ordinary.build}→${ordinary} on shift days` });
  }
  if (strong('spanish') && !tooSoon) {
    const sp = Math.min(Math.max(targets.free.spanish, targets.ordinary.spanish) + 5, caps.spanish);
    if (sp > targets.free.spanish) options.push({ kind: 'increase', mission: 'spanish', change: { spanish: sp }, label: `Spanish ${targets.free.spanish}→${sp} min on free and shift days` });
  }
  for (const m of ['build', 'spanish']) {
    if (!weak(m)) continue;
    const floor = m === 'build' ? 10 : 5;
    const step = m === 'build' ? 10 : 5;
    const lower = Math.max(floor, targets.free[m] - step);
    const lowerO = Math.max(floor, targets.ordinary[m] - step);
    options.push({ kind: 'decrease', mission: m, change: m === 'build' ? { free: lower, ordinary: lowerO } : { spanish: Math.max(lower, lowerO) }, label: `${m === 'build' ? 'Build' : 'Spanish'} down to ${lower} min on free days, ${lowerO} on shift days`, ask: 'Was it hard to start, or hard to keep going once started?' });
  }
  if (!options.length) return { kind: 'maintain', why: tooSoon ? 'Less than two weeks since the last increase' : 'Hold steady: attainment is between the thresholds' };
  return { kind: 'options', options, why: options.some((o) => o.kind === 'increase') ? 'Two strong weeks in a row. One change at a time works best.' : 'Under 60% for two weeks: a smaller target that actually happens beats a big one that doesn’t.' };
}

/** Apply an accepted proposal to the settings targets (free, ordinary and late-short days only). */
export function applyProposal(targets, option, caps = { late_short: 90 }) {
  const t = JSON.parse(JSON.stringify(targets));
  const up = option.kind === 'increase';
  if (option.mission === 'build') {
    t.free.build = option.change.free;
    t.ordinary.build = option.change.ordinary;
    t.late_short.build = up ? Math.min(t.late_short.build + 15, caps.late_short) : Math.max(10, t.late_short.build - 10);
  } else {
    for (const c of ['free', 'ordinary', 'late_short']) t[c].spanish = up ? Math.max(t[c].spanish, option.change.spanish) : Math.min(t[c].spanish, option.change.spanish);
  }
  return t;
}
