import { describe, expect, it } from 'vitest';
import { classifyDay, recoveryState, reducedTargets, targetsFor } from '../src/logic/capacity.js';
import { adjustPlan, buildPlan, isScheduled, missionStatus } from '../src/logic/plan.js';
import { activeSeconds, finishSession, manualSession, minutesByDate, pauseSession, resumeSession, startSession } from '../src/logic/sessions.js';

const shift = (date, start, end, extra = {}) => ({ id: `${date}-${start}`, date, start, end, hours: 6, status: 'booked', venue: 'Venue A', ...extra });

describe('classifying a day from shifts', () => {
  it('free when there is no shift, ignoring cancelled ones', () => {
    expect(classifyDay([], '2026-12-01').cls).toBe('free');
    expect(classifyDay([shift('2026-12-01', '09:00', '17:00', { status: 'cancelled' })], '2026-12-01').cls).toBe('free');
  });
  it('ordinary, late short and long shifts', () => {
    expect(classifyDay([shift('2026-12-01', '09:00', '15:00')], '2026-12-01').cls).toBe('ordinary');
    expect(classifyDay([shift('2026-12-01', '17:00', '23:00')], '2026-12-01').cls).toBe('late_short');
    expect(classifyDay([shift('2026-12-01', '08:00', '18:00')], '2026-12-01').cls).toBe('long');
    expect(classifyDay([shift('2026-12-01', '12:00', '16:00', { hours: 9.5 })], '2026-12-01').cls).toBe('long');
  });
  it('uses the real interval across midnight', () => {
    const d = classifyDay([shift('2026-12-01', '18:00', '03:30')], '2026-12-01');
    expect(d.cls).toBe('long');
    expect(d.backBy).toBe('04:15');
  });
  it('missing times are constrained, never an invented start', () => {
    const d = classifyDay([shift('2026-12-01', '', '', { hours: 13.5 })], '2026-12-01');
    expect(d.cls).toBe('constrained');
    expect(d.leaveBy).toBeUndefined();
  });
  it('double shifts, overlaps and late-to-early turnarounds are constrained', () => {
    expect(classifyDay([shift('2026-12-01', '09:00', '13:00'), shift('2026-12-01', '17:00', '22:00')], '2026-12-01').cls).toBe('constrained');
    const o = classifyDay([shift('2026-12-01', '09:00', '14:00'), shift('2026-12-01', '13:00', '17:00')], '2026-12-01');
    expect(o.flags).toContain('overlap');
    const t = classifyDay([shift('2026-11-30', '17:00', '23:30'), shift('2026-12-01', '08:00', '12:00')], '2026-12-01');
    expect(t.cls).toBe('constrained');
    expect(t.flags).toContain('short_turnaround');
  });
  it('leave-by uses the venue buffer, else the default', () => {
    const s = [shift('2026-12-01', '12:00', '16:00', { venue: 'Far' })];
    expect(classifyDay(s, '2026-12-01').leaveBy).toBe('11:15');
    expect(classifyDay(s, '2026-12-01', { buffers: { Far: 85 } }).leaveBy).toBe('10:35');
  });
});

describe('targets and recovery', () => {
  it('starts with the spec presets and schedules nothing on long or rest days', () => {
    expect(targetsFor('free')).toEqual({ build: 30, spanish: 10 });
    expect(targetsFor('ordinary')).toEqual({ build: 15, spanish: 10 });
    expect(targetsFor('late_short')).toEqual({ build: 20, spanish: 10 });
    expect(targetsFor('long')).toEqual({ build: null, spanish: null });
    expect(targetsFor('recovery')).toEqual({ build: 10, spanish: 5 });
    expect(reducedTargets('free')).toEqual({ build: 15, spanish: 10 });
  });
  const act = (...d) => new Set(d);
  it('offers Recovery after two or more empty days, but not for planned rest', () => {
    expect(recoveryState({ date: '2026-12-10', activity: act('2026-12-07') }).stage).toBe('recovery');
    const steady = act('2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08');
    expect(recoveryState({ date: '2026-12-10', activity: steady }).stage).toBe(null); // one empty day is not a gap
    const before = act('2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07');
    expect(recoveryState({ date: '2026-12-10', activity: before, restDays: act('2026-12-08', '2026-12-09') }).stage).toBe(null);
    expect(recoveryState({ date: '2026-12-10', activity: act() }).stage).toBe('recovery');
  });
  it('then steps up: two days with both missions, then three met days', () => {
    const activity = act('2026-12-01', '2026-12-04', '2026-12-05');
    expect(recoveryState({ date: '2026-12-06', activity, both: act('2026-12-04') }).stage).toBe('recovery');
    expect(recoveryState({ date: '2026-12-06', activity, both: act('2026-12-04', '2026-12-05') }).stage).toBe('reduced');
    const a2 = act('2026-12-01', '2026-12-04', '2026-12-05', '2026-12-06');
    expect(recoveryState({ date: '2026-12-07', activity: a2, both: a2, met: act('2026-12-04', '2026-12-05', '2026-12-06') }).stage).toBe(null);
  });
});

describe('plans', () => {
  const day = { cls: 'free', reason: 'No shift', shifts: [] };
  it('a long-shift day schedules nothing; rest is never a failure', () => {
    const p = buildPlan({ date: '2026-12-01', day: { cls: 'long', reason: 'Long', shifts: [] } });
    expect(isScheduled(p, 'build')).toBe(false);
    expect(missionStatus(p, 'build', 0, { dayOver: true })).toBe('optional');
  });
  it('lowering before work starts moves the rank target; after, it does not', () => {
    const p = buildPlan({ date: '2026-12-01', day });
    const before = adjustPlan(p, { targets: { build: 15 }, reason: 'busy' }, { workStarted: false }).plan;
    expect(before.rank_targets.build).toBe(15);
    const after = adjustPlan(p, { targets: { build: 15 }, reason: 'busy' }, { workStarted: true }).plan;
    expect(after.effective_targets.build).toBe(15);
    expect(after.rank_targets.build).toBe(30);
    expect(missionStatus(after, 'build', 15)).toBe('partial');
  });
  it('an explicit exemption is visible and makes the day neutral', () => {
    const p = buildPlan({ date: '2026-12-01', day });
    const { plan, adjustment } = adjustPlan(p, { exemption: 'rest', mode: 'rest', reason: 'ill' }, { workStarted: true });
    expect(plan.exemption.kind).toBe('rest');
    expect(isScheduled(plan, 'build')).toBe(false);
    expect(adjustment.after_work_started).toBe(true);
  });
});

describe('sessions', () => {
  const at = (s) => new Date(`2026-12-01T${s}:00`);
  it('counts active time from timestamps, through pauses', () => {
    let s = startSession({ id: 's', kind: 'build', now: at('20:00') });
    s = pauseSession(s, at('20:10'));
    s = resumeSession(s, at('20:30'));
    expect(activeSeconds(s, at('20:45'))).toBe(25 * 60);
    const done = finishSession(s, { now: at('20:50') });
    expect(done.active_seconds).toBe(30 * 60);
  });
  it('a confirmed figure can lower measured time, never raise it', () => {
    const s = startSession({ id: 's', kind: 'build', now: at('09:00') });
    expect(finishSession(s, { now: at('13:00'), confirmedMinutes: 40 }).active_seconds).toBe(2400);
    expect(finishSession(s, { now: at('09:20'), confirmedMinutes: 90 }).active_seconds).toBe(1200);
  });
  it('splits at local midnight and never double-counts overlaps', () => {
    const a = finishSession(startSession({ id: 'a', kind: 'build', now: new Date('2026-12-01T23:40:00') }), { now: new Date('2026-12-02T00:20:00') });
    const b = finishSession(startSession({ id: 'b', kind: 'build', now: new Date('2026-12-02T00:00:00') }), { now: new Date('2026-12-02T00:10:00') });
    expect(minutesByDate([a, b])).toEqual({ '2026-12-01': 20, '2026-12-02': 20 });
    const m = manualSession({ id: 'm', kind: 'build', date: '2026-12-03', minutes: 15 });
    expect(minutesByDate([m])).toEqual({ '2026-12-03': 15 });
  });
});

import { recoveryState as rs2 } from '../src/logic/capacity.js';
describe('recovery gap counts planned days only', () => {
  it('a rest weekend plus one missed Monday is not a gap', () => {
    const activity = new Set(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
    const restDays = new Set(['2026-12-05', '2026-12-06', '2026-12-12', '2026-12-13']);
    expect(rs2({ date: '2026-12-15', activity, restDays }).stage).not.toBe('recovery');
    expect(rs2({ date: '2026-12-16', activity, restDays }).stage).toBe('recovery');
  });
});

import { classifyDay as cd2 } from '../src/logic/capacity.js';
describe('venue buffers', () => {
  it('match whatever capitalisation the shift used', () => {
    const shifts = [{ id: 's', date: '2026-12-15', start: '17:00', end: '22:00', hours: 5, venue: 'bp pulse live' }];
    expect(cd2(shifts, '2026-12-15', { buffers: { 'BP Pulse Live': 65 } }).leaveBy).toBe('15:55');
  });
});
