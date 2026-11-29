import { describe, expect, it } from 'vitest';
import { addDays } from '../src/logic/dates.js';
import {
  attentionEligible, capacitySteps, computeXp, earnedAchievements, gateCheck, levelFor, levelThreshold, missionWeek, rankHistory, seasonFor, seasonProgress, weekVerdict
} from '../src/logic/progression.js';

const A = '2026-11-30'; // a Monday
const sess = (id, date, mins, extra = {}) => {
  const from = new Date(`${date}T19:00:00`);
  const to = new Date(from.getTime() + mins * 60000);
  return { id, date, status: 'finished', active_seconds: mins * 60, intervals: [{ from: from.toISOString(), to: to.toISOString() }], ...extra };
};
const plan = (date, build, spanish, extra = {}) => ({ id: `day:${date}`, date, rank_targets: { build, spanish }, ...extra });

describe('XP rules v1', () => {
  it('levels: 0, 100, 225, 375, 550, 750', () => {
    expect([1, 2, 3, 4, 5, 6].map(levelThreshold)).toEqual([0, 100, 225, 375, 550, 750]);
    expect(levelFor(230).level).toBe(3);
  });
  it('the spec example: 60 Build + output + 25 Spanish + 2 targets met + resistance = 185', () => {
    const x = computeXp({
      activation: A,
      plans: [plan(A, 30, 10)],
      focus: [sess('f1', A, 60, { resistance: true, activity_type: 'build_ship' })],
      study: [sess('s1', A, 25, { deck: 'es' })],
      outcomes: [{ id: 'o1', date: A, type: 'output', summary: 'x' }]
    });
    expect(x.byDate[A].total).toBe(60 + 40 + 50 + 20 + 15);
  });
  it('the Recovery example: 10 + 5 with both targets reached = 40', () => {
    const x = computeXp({ activation: A, plans: [plan(A, 10, 5)], focus: [sess('f', A, 10)], study: [sess('s', A, 5)] });
    expect(x.byDate[A].total).toBe(40);
  });
  it('caps: 180 Build min, 60 Spanish XP, 2 outcomes with evidence once, 30 supporting', () => {
    const x = computeXp({
      activation: A,
      focus: [sess('f', A, 300)],
      study: [sess('s', A, 90)],
      outcomes: [
        { id: 'a', date: A, type: 'evidence', created_at: '1' },
        { id: 'b', date: A, type: 'evidence', created_at: '2' },
        { id: 'c', date: A, type: 'output', created_at: '3' }
      ],
      workouts: [{ id: 'w', date: A, finished: true }],
      admin: [{ id: 'ad', date: A }],
      cognitive: [{ id: 'cg', date: A }]
    });
    const d = x.byDate[A];
    expect(d.execution).toBe(180 + 60 + 40);
    expect(d.spanish).toBe(60);
    expect(d.fitness + d.life + d.cognitive).toBe(30);
  });
  it('overlapping sessions and duplicates never pay twice; legacy days earn nothing', () => {
    const x = computeXp({
      activation: A,
      focus: [sess('f1', A, 30), sess('f2', A, 30), sess('old', '2026-11-01', 60)],
      outcomes: [{ id: 'o', date: A, type: 'output' }, { id: 'o2', date: A, type: 'output', duplicate_of: 'o' }]
    });
    expect(x.byDate[A].execution).toBe(30 + 40);
    expect(x.byDate['2026-11-01']).toBeUndefined();
  });
  it('learning and system admin don’t count as Build minutes', () => {
    const x = computeXp({ activation: A, focus: [sess('f', A, 40, { activity_type: 'system_admin' })] });
    expect(x.byDate[A]).toBeUndefined();
  });
});

const week = (monday, days) => new Map(days.map((d, i) => [addDays(monday, i), d]).filter(([, p]) => p).map(([date, t]) => [date, plan(date, t[0], t[1])]));

describe('weeks and rank', () => {
  it('unknown is not a miss and can’t boost attainment', () => {
    const plans = week(A, [[30, 10], [30, 10], [30, 10], [30, 10], [30, 10], null, null].map((x) => x ?? [null, null]));
    const minutes = { [A]: 30, [addDays(A, 1)]: 30 };
    const w = missionWeek('build', A, { plans, minutes });
    expect(w).toMatchObject({ scheduled: 5, known: 2, met: 2, unknown: 3, adherence: 1, attainment: 0.4, coverage: 0.4 });
  });
  it('fewer than 3 scheduled days is neutral; under 80% coverage is unknown; days without a plan make it incomplete', () => {
    const mk = (s, k, m, u = 0) => ({ scheduled: s, known: k, met: m, coverage: s ? k / s : null, attainment: s ? m / s : null, unplanned: u });
    expect(weekVerdict(mk(2, 2, 2), mk(5, 5, 5), 0.6).kind).toBe('neutral');
    expect(weekVerdict(mk(5, 3, 3), mk(5, 5, 5), 0.6).kind).toBe('unknown');
    expect(weekVerdict(mk(5, 5, 5, 1), mk(5, 5, 5), 0.6).kind).toBe('unknown');
    expect(weekVerdict(mk(5, 5, 5), mk(5, 5, 1), 0.6).kind).toBe('poor'); // Spanish can't be compensated by Build
  });
  const goodWeek = (monday, buildMin, spanishMin) => {
    const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
    for (const d of days.slice(0, 5)) {
      buildMin[d] = 30;
      spanishMin[d] = 10;
    }
    return days.map((d, i) => [d, i < 5 ? plan(d, 30, 10) : plan(d, null, null, { mode: 'rest' })]);
  };
  it('two qualifying weeks promote to Bronze, one tier at a time, best kept', () => {
    const buildMin = {};
    const spanishMin = {};
    const plans = new Map([...goodWeek(A, buildMin, spanishMin), ...goodWeek(addDays(A, 7), buildMin, spanishMin), ...goodWeek(addDays(A, 14), buildMin, spanishMin), ...goodWeek(addDays(A, 21), buildMin, spanishMin)]);
    const r = rankHistory({ activation: A, plans, buildMin, spanishMin, outcomes: [] }, addDays(A, 28));
    expect(r.history.map((h) => h.rank)).toEqual(['Iron', 'Bronze', 'Bronze', 'Silver']);
    expect(r.best).toBe('Silver');
    expect(r.next.tier).toBe('Gold');
    expect(r.next.criteria.find((c) => c.key === 'outputs').have).toBe(0);
  });
  it('a poor week breaks the run; an unknown week only pauses it', () => {
    const buildMin = {};
    const spanishMin = {};
    const w1 = goodWeek(A, buildMin, spanishMin);
    const w2 = goodWeek(addDays(A, 7), {}, {}); // planned but nothing recorded: unknown
    const w3 = goodWeek(addDays(A, 14), buildMin, spanishMin);
    const plans = new Map([...w1, ...w2, ...w3]);
    const check = gateCheck('Bronze', addDays(A, 14), { activation: A, plans, buildMin, spanishMin });
    expect(check.met).toBe(true);
    expect(check.qualifying).toEqual([addDays(A, 14), A]);
  });
  it('tiny-target farming can’t reach Gold without sustained capacity steps', () => {
    const check = gateCheck('Gold', A, { activation: A, plans: new Map(), buildMin: {}, spanishMin: {}, steps: 0 });
    expect(check.criteria.find((c) => c.key === 'steps')).toMatchObject({ need: 1, have: 0 });
    expect(capacitySteps([{ date: A, cls: 'free', to: 40 }], { today: A, plans: new Map(), buildMin: {} })).toBe(0); // +10 isn't a step
  });
});

describe('seasons, achievements, attention', () => {
  it('28-day seasons from activation, with week themes', () => {
    expect(seasonFor(A, A)).toMatchObject({ index: 1, day: 1, week: 1, weekName: 'Establish rhythm', theme: 'Showing up' });
    expect(seasonFor(A, addDays(A, 28))).toMatchObject({ index: 2, day: 1 });
  });
  it('season progress is fractions, and achievements come from facts', () => {
    const s = seasonFor(A, A);
    const p = seasonProgress(s, { today: A, plans: new Map([[A, plan(A, 10, 5)]]), buildMin: { [A]: 10 }, spanishMin: { [A]: 5 }, outcomes: [] });
    expect(p[0]).toMatchObject({ have: 1, need: 15 });
    const got = earnedAchievements({ activation: A, focus: [sess('f', A, 12)], study: [sess('s', A, 6)], outcomes: [], comeback: true, buildMin: {}, seasons: [] });
    expect([...got].sort()).toEqual(['first-move', 'first-words', 'the-comeback']);
  });
  it('attention steps only after two complete weeks under target that felt manageable', () => {
    const wk = (start, avg, manageable = true, covered = 7) => ({ week_start: start, covered_days: covered, tiktok_minutes: avg * covered, manageable });
    expect(attentionEligible([wk('2026-11-30', 360), wk('2026-12-07', 350, true, 3)], 375).eligible).toBe(false);
    expect(attentionEligible([wk('2026-11-30', 360), wk('2026-12-07', 350, false)], 375).eligible).toBe(false);
    expect(attentionEligible([wk('2026-11-30', 360), wk('2026-12-07', 350)], 375).eligible).toBe(true);
  });
});

import { applyProposal, eligibleOffer, workloadProposal } from '../src/logic/progression.js';
describe('workload proposals', () => {
  const T = { free: { build: 45, spanish: 15 }, ordinary: { build: 20, spanish: 10 }, late_short: { build: 30, spanish: 15 } };
  const caps = { free: 180, ordinary: 90, late_short: 90, spanish: 30 };
  const w = (att, cov = 1, sch = 5) => ({ scheduled: sch, coverage: cov, attainment: att, unplanned: 0 });
  it('two strong weeks propose +15 Build and +5 Spanish as separate options', () => {
    const r = workloadProposal({ weeks: [{ build: w(0.8), spanish: w(1) }, { build: w(1), spanish: w(0.8) }], targets: T, caps, date: '2026-12-20' });
    expect(r.options.map((o) => o.mission)).toEqual(['build', 'spanish']);
    expect(r.options[0].change).toEqual({ free: 60, ordinary: 35 });
    expect(r.options[1].change).toEqual({ spanish: 20 });
  });
  it('no increase within two weeks of the last; no judgment with poor coverage', () => {
    expect(workloadProposal({ weeks: [{ build: w(1), spanish: w(1) }, { build: w(1), spanish: w(1) }], targets: T, caps, lastIncrease: '2026-12-10', date: '2026-12-20' }).kind).toBe('maintain');
    expect(workloadProposal({ weeks: [{ build: w(1, 0.6), spanish: w(1) }, { build: w(1), spanish: w(1) }], targets: T, caps, date: '2026-12-20' }).kind).toBe('maintain');
  });
  it('under 60% twice proposes smaller, never below the recovery floor, and asks why', () => {
    const r = workloadProposal({ weeks: [{ build: w(0.4), spanish: w(0.7) }, { build: w(0.2), spanish: w(0.7) }], targets: { ...T, ordinary: { build: 15, spanish: 10 } }, caps, date: '2026-12-20' });
    expect(r.options).toHaveLength(1);
    expect(r.options[0]).toMatchObject({ kind: 'decrease', change: { free: 35, ordinary: 10 } });
    expect(r.options[0].ask).toBeTruthy();
  });
  it('caps hold and applying keeps late-short in step', () => {
    const big = { free: { build: 175, spanish: 30 }, ordinary: { build: 90, spanish: 30 }, late_short: { build: 60, spanish: 30 } };
    const r = workloadProposal({ weeks: [{ build: w(1), spanish: w(1) }, { build: w(1), spanish: w(1) }], targets: big, caps, date: '2026-12-20' });
    expect(r.options).toEqual([expect.objectContaining({ change: { free: 180, ordinary: 90 } })]);
    expect(applyProposal(T, { kind: 'increase', mission: 'spanish', change: { spanish: 20 } }).ordinary.spanish).toBe(20);
  });
  it('first-week offer after 5 active scheduled days, once', () => {
    const plans = new Map(Array.from({ length: 7 }, (_, i) => { const d = addDays(A, i); return [d, plan(d, 30, 10)]; }));
    const activity = new Set(Array.from({ length: 5 }, (_, i) => addDays(A, i)));
    expect(eligibleOffer({ settings: { activation: A, level: 'start' }, date: addDays(A, 7), plans, activity })).toEqual({ days: 5 });
    expect(eligibleOffer({ settings: { activation: A, level: 'start' }, date: addDays(A, 5), plans, activity })).toBeNull();
    expect(eligibleOffer({ settings: { activation: A, level: 'eligible' }, date: addDays(A, 7), plans, activity })).toBeNull();
  });
});

describe('plans as a Map (as loaded from the database)', () => {
  it('still awards target-met XP', () => {
    const x = computeXp({ activation: A, plans: new Map([[A, plan(A, 10, 5)]]), focus: [sess('f', A, 10)], study: [sess('s', A, 5)] });
    expect(x.byDate[A].discipline).toBe(20);
  });
});
