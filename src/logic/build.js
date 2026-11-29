// Build mission rules (spec §3, §9). Pure functions: task selection, outcome de-duplication,
// idea cooling-off and goal months. AI scores are advisory inputs; nothing here needs them.
import { addDays } from './dates.js';

export const PHASES = ['explore', 'validate', 'prelaunch', 'live', 'scale', 'maintenance'];
export const TASK_STATES = ['draft', 'ready', 'blocked', 'active', 'done', 'parked'];
export const IDEA_COOLING_DAYS = 14;
export const GOAL_BASES = { business_profit: 'Business profit', business_revenue: 'Business revenue', take_home: 'Personal take-home', unspecified: 'Unspecified' };

/** A task's state, reading legacy rows (no state field) sensibly. */
export function taskState(t) {
  if (t.state) return t.state;
  return t.done_date ? 'done' : 'ready';
}

/** Advisory value: a current AI assessment if confident enough, else the legacy (I+U)/E score. */
export function advisoryScore(t) {
  const a = t.assessment;
  if (a && a.score != null && a.status === 'current' && a.confidence !== 'low') return { value: a.score, source: 'assessment' };
  if (t.impact && t.urgency && t.effort) return { value: ((Number(t.impact) + Number(t.urgency)) / Number(t.effort)) * 10, source: 'legacy' };
  return { value: null, source: null };
}

/**
 * Deterministic order for the queue (spec §3.3): the pinned/active next action first, then
 * essential tasks by deadline, then advisory score, then earliest deadline, smaller estimate,
 * stable id. Blocked, parked, done and draft tasks are left out.
 */
export function orderQueue(tasks, { ventureId, pinnedId = null } = {}) {
  const eligible = tasks.filter((t) => !t.deleted && (!ventureId || t.venture_id === ventureId) && ['ready', 'active'].includes(taskState(t)));
  const dl = (t) => t.deadline ?? '9999-12-31';
  const est = (t) => t.estimate_min ?? 9999;
  return eligible.sort((a, b) => {
    const pa = a.id === pinnedId || taskState(a) === 'active' ? 0 : 1;
    const pb = b.id === pinnedId || taskState(b) === 'active' ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ea = a.essential ? 0 : 1;
    const eb = b.essential ? 0 : 1;
    if (ea !== eb) return ea - eb;
    if (a.essential && b.essential && dl(a) !== dl(b)) return dl(a).localeCompare(dl(b));
    const sa = advisoryScore(a).value ?? -1;
    const sb = advisoryScore(b).value ?? -1;
    if (sa !== sb) return sb - sa;
    if (dl(a) !== dl(b)) return dl(a).localeCompare(dl(b));
    if (est(a) !== est(b)) return est(a) - est(b);
    return String(a.id).localeCompare(String(b.id));
  });
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Would this outcome duplicate one already recorded? (Same venture and same claim, or same session and type.) */
export function duplicateOutcome(outcomes, c) {
  return (
    outcomes.find(
      (o) =>
        !o.deleted &&
        o.venture_id === c.venture_id &&
        ((norm(o.summary) && norm(o.summary) === norm(c.summary)) || (c.session_id && o.session_id === c.session_id && o.type === c.type))
    ) ?? null
  );
}

export const ideaEligibleOn = (captured) => addDays(captured, IDEA_COOLING_DAYS);
export const ideaReady = (idea, date) => idea.status === 'parked' && date >= (idea.eligible_date ?? ideaEligibleOn(idea.captured));

/** Months from first to last inclusive, each with the recorded amount or null ("Not recorded", never £0). */
export function goalMonths(entries, from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const e = entries.find((x) => !x.deleted && x.period === key);
    out.push({ period: key, amount_minor: e ? e.amount_minor : null });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** Parse "£1,234.56" or "1234.5" into integer pence. */
export function toMinor(text) {
  const n = Number(String(text ?? '').replace(/[£,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
