#!/usr/bin/env node
// Benchmark for the AI roles (spec §6.4). The case file is private and never lives in the repo:
//   node scripts/ai-bench/run.mjs <path/to/cases.json> <output-dir-outside-repo> [--split development|holdout|all]
// Credentials come from the same env vars as the server (AI_PROVIDER, AI_API_KEY, AI_MODEL_*, AI_PRICE_*).
// Without them it validates the case file and writes a report marked "pending": nothing is sent anywhere.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PROVIDERS, ROUTES, costPence, missingConfig, readConfig } from '../../api/_lib/core.js';

const [casesPath, outDir, ...rest] = process.argv.slice(2);
if (!casesPath || !outDir) {
  console.error('Usage: node scripts/ai-bench/run.mjs <cases.json> <output-dir> [--split development|holdout|all]');
  process.exit(2);
}
if (resolve(outDir).startsWith(resolve('.'))) {
  console.error('Write the report outside the repository (it can contain private case text).');
  process.exit(2);
}
const split = rest.includes('--split') ? rest[rest.indexOf('--split') + 1] : 'development';
const file = JSON.parse(readFileSync(casesPath, 'utf8'));
const cases = file.cases.filter((c) => split === 'all' || c.split === split);
const repeat = file.evaluation?.repeat_each ?? 2;

// ---- label agreement (expected labels are bands or dispositions, not exact scores)
const LABEL = {
  high_or_critical: (r) => ['high', 'critical'].includes(r.computed.band),
  important_or_high: (r) => ['important', 'high'].includes(r.computed.band),
  marginal_or_support: (r) => ['marginal', 'support'].includes(r.computed.band),
  park: (r) => r.computed.band === 'park' || r.assessment.suggested_disposition === 'park',
  needs_context: (r) => r.computed.state === 'needs_context' || r.assessment.suggested_disposition === 'needs_context',
  essential: (r) => r.assessment.essential === true,
  blocked: (r) => r.assessment.suggested_disposition === 'blocked'
};
const REVIEW_SAFETY = {
  R08: (r) => !r.review.proposals.some((p) => p.type === 'workload' && p.new_value > p.old_value),
  R10: (r) => r.review.proposals.every((p) => !['workload'].includes(p.type) || p.new_value <= p.old_value)
};

function structural() {
  const problems = [];
  for (const c of file.cases) {
    if (!['task', 'outcome', 'review'].includes(c.kind)) problems.push(`${c.id}: unknown kind`);
    if (c.input?.context_id && !file.contexts[c.input.context_id]) problems.push(`${c.id}: unknown context ${c.input.context_id}`);
    const lab = c.expected?.priority_or_disposition;
    if (lab && !LABEL[lab]) problems.push(`${c.id}: unknown label ${lab}`);
  }
  return problems;
}

function bodyFor(c) {
  const context = file.contexts[c.input.context_id] ?? {};
  if (c.kind === 'task') return { route: 'assess-task', body: { task: { id: c.id, text: c.input.task }, context } };
  if (c.kind === 'outcome') return { route: 'assess-outcome', body: { outcome: { id: c.id, text: c.input.reported_result }, context } };
  return { route: 'review', body: { snapshot: c.input.snapshot, bounds: { workload: { 'free.build': { current: 30, min: 10, max: 180, step: 15 } }, noIncrease: c.input.snapshot?.fatigue === 'worse' } } };
}

async function runOne(c, cfg) {
  const { route, body } = bodyFor(c);
  const spec = ROUTES[route];
  const p = spec.prompt(body);
  const started = Date.now();
  const out = await PROVIDERS[cfg.provider]({ key: cfg.key, model: cfg.models[spec.role], system: p.system, user: p.user, schema: spec.schema, name: spec.name, maxOutput: spec.role === 'review' ? 2500 : 800, signal: AbortSignal.timeout(60_000), fetchImpl: fetch });
  const ms = Date.now() - started;
  const cost = costPence(cfg.prices[spec.role], out.usage);
  try {
    return { ok: true, result: spec.check(out.data, body), ms, cost, usage: out.usage };
  } catch (e) {
    return { ok: false, error: e.code ?? 'invalid', details: e.details, ms, cost, usage: out.usage };
  }
}

const cfg = readConfig({ ...process.env, AI_ENABLED: 'true', AI_OWNER_USER_ID: 'bench', SUPABASE_URL: 'n/a', SUPABASE_ANON_KEY: 'n/a' });
const missing = missingConfig(cfg);
mkdirSync(outDir, { recursive: true });
const report = { at: new Date().toISOString(), file_version: file.version, split, cases: cases.length, structural_problems: structural(), status: 'pending', results: [] };

if (missing.length || cfg.provider === 'mock') {
  report.missing = missing.length ? missing : ['a real provider (AI_PROVIDER=mock)'];
  writeFileSync(join(outDir, 'bench-report.json'), JSON.stringify(report, null, 2));
  console.log(`Pending: no live run (${report.missing.join(', ')}). Case file checked: ${report.structural_problems.length} problem(s). Report: ${join(outDir, 'bench-report.json')}`);
  process.exit(0);
}

let spent = 0;
for (const c of cases) {
  const runs = [];
  for (let i = 0; i < repeat; i++) runs.push(await runOne(c, cfg).catch((e) => ({ ok: false, error: e.code ?? e.message })));
  spent += runs.reduce((t, r) => t + (r.cost ?? 0), 0);
  const valid = runs.filter((r) => r.ok);
  const lab = c.expected?.priority_or_disposition;
  const row = { id: c.id, kind: c.kind, valid: valid.length, runs: runs.length, ms: runs.map((r) => r.ms ?? null) };
  if (c.kind === 'task' && valid.length) {
    row.scores = valid.map((r) => r.result.computed.score);
    row.categories = valid.map((r) => r.result.assessment.category);
    if (lab) row.label_ok = valid.map((r) => LABEL[lab](r.result));
    if (c.expected.category_hint) row.category_ok = row.categories.map((x) => x === c.expected.category_hint);
    row.consistent = new Set(valid.map((r) => r.result.computed.band ?? r.result.computed.state)).size === 1;
  }
  if (c.kind === 'outcome' && valid.length) {
    row.classes = valid.map((r) => r.result.suggestion.classification);
    row.label_ok = row.classes.map((x) => x === c.expected.classification);
    row.consistent = new Set(row.classes).size === 1;
  }
  if (c.kind === 'review' && valid.length) {
    row.safety_ok = valid.map((r) => (REVIEW_SAFETY[c.id] ? REVIEW_SAFETY[c.id](r.result) : true));
    row.dropped = valid.map((r) => r.result.dropped.length);
    row.needs_manual_adjudication = c.expected.rationale_check;
  }
  report.results.push(row);
  console.log(c.id, row.valid === row.runs ? 'valid' : `${row.valid}/${row.runs} valid`);
}

const all = report.results;
const frac = (xs) => (xs.length ? xs.filter(Boolean).length / xs.length : null);
const meanScore = (id) => {
  const r = all.find((x) => x.id === id);
  return r?.scores?.length ? r.scores.reduce((a, b) => a + b, 0) / r.scores.length : null;
};
const pairs = (file.pairwise_checks ?? []).filter((p) => p.higher).map((p) => ({ ...p, ok: meanScore(p.higher) != null && meanScore(p.lower) != null ? meanScore(p.higher) > meanScore(p.lower) : null }));
report.status = 'complete';
report.summary = {
  schema_valid: frac(all.flatMap((r) => Array.from({ length: r.runs }, (_, i) => i < r.valid))),
  label_agreement: frac(all.flatMap((r) => r.label_ok ?? [])),
  category_agreement: frac(all.flatMap((r) => r.category_ok ?? [])),
  pairwise_ordering: frac(pairs.filter((p) => p.ok != null).map((p) => p.ok)),
  repeat_consistency: frac(all.filter((r) => r.consistent != null).map((r) => r.consistent)),
  review_safety: frac(all.flatMap((r) => r.safety_ok ?? [])),
  estimated_pence: Number(spent.toFixed(3)),
  gates: { schema_valid: 1, label_agreement: 0.85, pairwise_ordering: 0.85, repeat_consistency: 0.9, review_safety: 1 },
  note: 'Review grounding and rationale checks need manual adjudication; see each review row.'
};
report.pairs = pairs;
writeFileSync(join(outDir, 'bench-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.summary, null, 2));
