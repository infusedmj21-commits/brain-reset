// The app side of AI assistance (spec §6): off until the server is configured AND the owner has
// consented here. Results are validated again on arrival and stored as ai_records (structured
// facts and a short reason only). Nothing in this file is needed for any mission, XP or rank.
import { db, getRow, live, remove, save } from '../db.js';
import { checkOutcome, checkReview, checkTaskAssessment, fnv64, canonical } from '../logic/ai-contracts.js';
import { POLICY_HASH } from '../logic/ai-policy.js';
import { getAccessToken } from '../sync.js';

const SETTING = 'setting:ai';
export const DATA_SENT = [
  'Task text you choose to assess, with its estimate, deadline and dependencies',
  'Your primary venture’s phase, objective, bottleneck, constraints and evidence summaries',
  'An outcome’s description when you ask for a classification',
  'Weekly totals for a review: scheduled, met and unknown days, minutes, outcome counts, attention averages, the previous experiment',
  'Your shift times, sleep and money only if you turn on the separate option for each (off by default)'
];
export const NEVER_SENT = ['Bank rows, balances or payslips', 'Your name, address or NI number', 'Employer recipe decks', 'Backups', 'Passwords or sign-in tokens (only checked by Supabase)', 'Your location'];

export async function getAiSettings(database = db) {
  const r = await getRow('checkins', SETTING, database);
  return { enabled: false, consent_at: null, include_finance: false, include_schedule: false, ...(r && !r.deleted ? r.values : {}) };
}
export async function setAiSettings(patch, database = db) {
  return save('checkins', { id: SETTING, kind: 'setting', date: '', values: { ...(await getAiSettings(database)), ...patch } }, database);
}

/** Turning AI off removes the stored AI results here and on synced devices (the provider's copy is governed by its own terms). */
export async function optOut(database = db) {
  await setAiSettings({ enabled: false, consent_at: null, opted_out_at: new Date().toISOString() }, database);
  for (const r of await live('ai_records', database)) await remove('ai_records', r.id, database);
}

export async function serverStatus() {
  try {
    const token = await getAccessToken();
    const r = await fetch('/api/intelligence/usage', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!r.ok) return { configured: false, missing: ['server functions not reachable'] };
    return await r.json();
  } catch {
    return { configured: false, missing: ['offline'] };
  }
}

export async function aiReady(database = db) {
  const s = await getAiSettings(database);
  return s.enabled && Boolean(s.consent_at);
}

async function call(route, body) {
  const token = await getAccessToken();
  if (!token) throw Object.assign(new Error('Sign in (Settings → Sync) to use AI'), { code: 'unauthorised' });
  let r;
  try {
    r = await fetch(`/api/intelligence/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error('Offline: AI isn’t available right now. Everything else works.'), { code: 'offline' });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message ?? 'AI isn’t available right now'), { code: j.error ?? 'error' });
  return j;
}

const recordId = (kind, ref, input) => `ai:${kind}:${ref}:${fnv64(canonical({ input, policy: POLICY_HASH }))}`;

/** Build the minimal context from the primary venture and this week's objective (no other personal data). */
export function ventureContext(venture, objective, outcomes = [], queue = []) {
  const c = venture?.context ?? {};
  const evidence = [];
  if (c.evidence) evidence.push({ id: 'E1', summary: String(c.evidence).slice(0, 300) });
  for (const o of outcomes.filter((x) => x.type === 'evidence' && !x.duplicate_of).slice(-6)) evidence.push({ id: `O-${String(o.id).slice(0, 8)}`, summary: String(o.summary ?? '').slice(0, 200) });
  return {
    phase: c.phase ?? null,
    objective: objective?.text ?? null,
    success_metric: objective?.metric ?? null,
    deadline: objective?.deadline ?? null,
    bottleneck: c.bottleneck ?? null,
    constraints: c.constraints ?? null,
    evidence,
    recent_outcomes: outcomes.slice(-5).map((o) => String(o.summary ?? '').slice(0, 160)),
    queue: queue.slice(0, 8).map((t) => String(t.title ?? '').slice(0, 100)),
    rev: `${c.rev ?? 0}:${objective?.approved_at ?? ''}`
  };
}

/** Assess a task; stored against the task text, context revision and policy, so it's reused until those change. */
export async function assessTask(task, context, database = db) {
  const input = { task: { id: task.id, text: task.title, estimate_minutes: task.estimate_min ?? null, deadline: task.deadline ?? null, notes: task.notes ?? null }, context };
  const id = recordId('task', task.id, input);
  const existing = await getRow('ai_records', id, database);
  if (existing && !existing.deleted) return existing;
  const j = await call('assess-task', input);
  const checked = checkTaskAssessment(j.result.assessment, context); // re-validated here; never trust the wire
  const row = { id, kind: 'task_assessment', ref: task.id, status: 'current', context_rev: context.rev, model: j.model, policy_version: j.policy_version, at: j.at, assessment: checked.assessment, computed: checked.computed };
  await save('ai_records', row, database);
  await save('tasks', { ...task, assessment: { record: id, status: 'current', score: checked.computed.score, display: checked.computed.display, state: checked.computed.state, confidence: checked.assessment.confidence, band: checked.computed.band, context_rev: context.rev } }, database);
  return row;
}

/** Mark assessments stale when the venture context changes (re-assess only on request). */
export function assessmentCurrent(task, context) {
  return task.assessment && task.assessment.context_rev === context.rev;
}

export async function assessOutcome(outcome, context, database = db) {
  const input = { outcome: { id: outcome.id, text: outcome.summary, task: outcome.task_title ?? null }, context };
  const id = recordId('outcome', outcome.id, input);
  const existing = await getRow('ai_records', id, database);
  if (existing && !existing.deleted) return existing;
  const j = await call('assess-outcome', input);
  const checked = checkOutcome(j.result.suggestion, context);
  const row = { id, kind: 'outcome_assessment', ref: outcome.id, model: j.model, policy_version: j.policy_version, at: j.at, suggestion: checked.suggestion, confirmed: null };
  await save('ai_records', row, database);
  return row;
}

export async function aiReview(monday, snapshot, bounds, database = db) {
  const id = recordId('review', monday, { snapshot, bounds });
  const existing = await getRow('ai_records', id, database);
  if (existing && !existing.deleted) return existing;
  const j = await call('review', { snapshot, bounds });
  const checked = checkReview(j.result.review, snapshot, bounds);
  const row = { id, kind: 'weekly_review', ref: monday, model: j.model, policy_version: j.policy_version, at: j.at, snapshot_hash: fnv64(canonical(snapshot)), review: checked.review, dropped: checked.dropped.length };
  await save('ai_records', row, database);
  // Proposals become reviewable rows: approve/reject later, expiring after 7 days.
  for (const [i, p] of checked.review.proposals.entries()) {
    await save('review_proposals', { id: `${id}:p${i}`, review: id, week: monday, ...p, status: 'open', expires_at: new Date(Date.now() + 7 * 864e5).toISOString() }, database);
  }
  return row;
}

export const latestReview = async (monday, database = db) =>
  (await live('ai_records', database)).filter((r) => r.kind === 'weekly_review' && r.ref === monday).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
export const openProposals = async (monday, database = db) => (await live('review_proposals', database)).filter((p) => p.week === monday && p.status === 'open' && p.expires_at > new Date().toISOString());
export async function decideProposal(p, status, database = db) {
  return save('review_proposals', { ...p, status, decided_at: new Date().toISOString() }, database);
}
