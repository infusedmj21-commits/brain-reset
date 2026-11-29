// Daily mission plans (spec §2.2). A plan is frozen when the day starts: later roster or
// settings changes never rewrite it. Edits go through adjustPlan, which keeps rank honest:
// once work has started, lowering a target doesn't change the target rank counts, unless an
// explicit rest/constrained exemption is recorded.
import { DAY_CLASSES, RULES_VERSION, TINY, reducedTargets, targetsFor } from './capacity.js';

export const MODES = ['free', 'ordinary', 'late_short', 'long', 'constrained', 'recovery', 'rest'];

/** Build the day's plan. mode defaults to the classified day; recovery stage can change it. */
export function buildPlan({ date, day, settings = {}, mode, recovery = null, motivation = null }) {
  const m = mode ?? day.cls;
  let targets;
  if (m === 'reduced') targets = reducedTargets(day.cls, settings);
  else targets = targetsFor(m, settings);
  const realMode = m === 'reduced' ? day.cls : m;
  return {
    id: `day:${date}`,
    date,
    rule_version: RULES_VERSION,
    day_class: day.cls,
    mode: realMode,
    reduced: m === 'reduced',
    reason: day.reason,
    recovery_offered: recovery,
    initial_targets: targets,
    effective_targets: { ...targets },
    rank_targets: { ...targets }, // what rank counts for this day
    exemption: null,
    optional: TINY[realMode] ?? null,
    roster: (day.shifts ?? []).map((s) => ({ id: s.id, start: s.start ?? null, end: s.end ?? null })),
    work_started: false,
    motivation
  };
}

const scheduled = (t) => t != null && t > 0;
export const isScheduled = (plan, mission) => scheduled(plan?.rank_targets?.[mission]);

/**
 * Change a plan. change: { mode?, targets?: {build, spanish}, reason, exemption?: 'rest'|'constrained' }.
 * Returns { plan, adjustment }. Exemptions must be explicitly confirmed by the caller (UI asks).
 */
export function adjustPlan(plan, change, { now = new Date(), workStarted = plan.work_started, settings = {} } = {}) {
  const next = { ...plan, effective_targets: { ...plan.effective_targets }, rank_targets: { ...plan.rank_targets } };
  if (change.mode) {
    next.mode = change.mode;
    const t = change.mode === 'reduced' ? reducedTargets(plan.day_class, settings) : targetsFor(change.mode, settings);
    next.effective_targets = { ...t };
    next.optional = TINY[change.mode] ?? null;
  }
  if (change.targets) next.effective_targets = { ...next.effective_targets, ...change.targets };
  if (change.exemption) {
    next.exemption = { kind: change.exemption, reason: change.reason ?? '', at: now.toISOString() };
    next.rank_targets = { build: null, spanish: null };
  } else if (!workStarted) {
    // Before any work: a legitimate replan, rank follows the new plan.
    next.rank_targets = { ...next.effective_targets };
  } else {
    // After work began: rank keeps the original commitment unless the change raises it.
    for (const k of ['build', 'spanish']) {
      const before = plan.rank_targets[k];
      const after = next.effective_targets[k];
      if (before == null || (after != null && after > before)) next.rank_targets[k] = after;
    }
  }
  const adjustment = {
    date: plan.date,
    at: now.toISOString(),
    from: { mode: plan.mode, effective: plan.effective_targets, rank: plan.rank_targets },
    to: { mode: next.mode, effective: next.effective_targets, rank: next.rank_targets },
    reason: change.reason ?? null,
    exemption: change.exemption ?? null,
    after_work_started: Boolean(workStarted)
  };
  return { plan: next, adjustment };
}

/** How the day stands for one mission: 'met', 'partial', 'not_met', 'optional' or 'rest'. */
export function missionStatus(plan, mission, minutes, { dayOver = false } = {}) {
  if (plan?.mode === 'rest' || (plan?.exemption && !isScheduled(plan, mission))) return 'rest';
  const target = plan?.rank_targets?.[mission];
  if (!scheduled(target)) return minutes > 0 ? 'optional_done' : 'optional';
  if (minutes >= target) return 'met';
  if (minutes > 0) return 'partial';
  return dayOver ? 'not_met' : 'open';
}

export const modeLabel = (mode, reduced) => (reduced ? 'Lighter plan' : DAY_CLASSES[mode]?.label ?? mode);
