// AI contracts (spec §3.2, §6.2): JSON schemas for the two roles, a small strict validator, and the
// code that turns a model's anchored levels into a score. The model never supplies a score, XP,
// rank or database action: everything here re-checks what came back and drops what can't be
// supported. Pure, shared by the Vercel functions and the app.

export const RUBRIC_VERSION = 'rubric-v1';
export const REVIEW_POLICY_VERSION = 'review-v1';
export const CATEGORIES = ['build_ship', 'customer_sales', 'distribution', 'experiment_research', 'operations', 'learning', 'system_admin', 'unrelated'];
export const DIMENSIONS = [
  { key: 'goal', label: 'Goal relevance', weight: 25 },
  { key: 'bottleneck', label: 'Bottleneck relevance', weight: 25 },
  { key: 'impact', label: 'Expected impact', weight: 20 },
  { key: 'urgency', label: 'Urgency', weight: 15 },
  { key: 'evidence', label: 'Evidence strength', weight: 10 },
  { key: 'learning', label: 'Learning value', weight: 5 }
];
export const BANDS = [
  { max: 20, key: 'park', label: 'Distracting: park it' },
  { max: 40, key: 'marginal', label: 'Marginal' },
  { max: 60, key: 'support', label: 'Supporting' },
  { max: 80, key: 'important', label: 'Important' },
  { max: 95, key: 'high', label: 'High' },
  { max: 100, key: 'critical', label: 'Critical' }
];
export const PROPOSAL_TYPES = ['next_action', 'weekly_objective', 'workload', 'attention_stage', 'experiment', 'idea_review', 'resource'];

const level = { type: ['integer', 'null'], minimum: 0, maximum: 4 };
const str = (maxLength) => ({ type: 'string', maxLength });
const nstr = (maxLength) => ({ type: ['string', 'null'], maxLength });
const obj = (properties) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties), properties });
const arr = (items, maxItems) => ({ type: 'array', items, maxItems });

// Every key is required (nullable where optional) so the same schema works with strict structured-output modes.
export const TASK_SCHEMA = obj({
  category: { type: 'string', enum: CATEGORIES },
  action: str(160),
  completion_criterion: str(200),
  dimensions: obj(Object.fromEntries(DIMENSIONS.map((d) => [d.key, level]))),
  confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
  reason: str(350),
  evidence_refs: arr(str(40), 5),
  missing_information: arr(str(160), 2),
  estimated_minutes: { anyOf: [{ type: 'null' }, obj({ min: { type: 'integer', minimum: 1, maximum: 480 }, max: { type: 'integer', minimum: 1, maximum: 480 } })] },
  first_step: str(160),
  essential: { type: 'boolean' },
  essential_reason: nstr(200),
  suggested_disposition: { type: 'string', enum: ['ready', 'needs_context', 'park', 'blocked'] }
});

export const OUTCOME_SCHEMA = obj({
  classification: { type: 'string', enum: ['none', 'meaningful_output', 'external_evidence'] },
  quality: obj({ goal: level, completion: level, evidence: level, learning: level }),
  reason: str(350),
  evidence_refs: arr(str(40), 5),
  missing_information: arr(str(160), 2),
  confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
  next_action: nstr(160),
  duplicate_suspected: { type: 'boolean' }
});

export const REVIEW_SCHEMA = obj({
  summary: str(300),
  observations: arr(obj({ metric: str(80), value: { type: ['number', 'string', 'null'] }, coverage: nstr(80), note: str(200) }), 5),
  hypotheses: arr(obj({ text: str(240), evidence_refs: arr(str(80), 4), alternatives: arr(str(160), 3), confidence: { type: 'string', enum: ['low', 'medium', 'high'] } }), 3),
  counterargument: str(400),
  bottleneck: str(240),
  recommendations: arr(obj({ text: str(240), rationale: str(300), expected_effect: str(200) }), 3),
  experiment: { anyOf: [{ type: 'null' }, obj({ action: str(160), hypothesis: str(200), metric: str(120), days: { type: 'integer', minimum: 7, maximum: 14 } })] },
  proposals: arr(obj({ type: { type: 'string', enum: PROPOSAL_TYPES }, field: nstr(60), old_value: { type: ['number', 'string', 'null'] }, new_value: { type: ['number', 'string', 'null'] }, reason: str(240) }), 3),
  missing_information: arr(str(160), 3),
  uncertainty: str(240)
});

// ---------------------------------------------------------------- validator

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
const typeOk = (v, t) => {
  const actual = typeOf(v);
  return (Array.isArray(t) ? t : [t]).some((x) => x === actual || (x === 'number' && actual === 'integer'));
};

/** Strict JSON-schema subset. Returns a list of errors (empty = valid). */
export function validate(schema, value, path = '$') {
  if (schema.anyOf) {
    const ok = schema.anyOf.some((s) => validate(s, value, path).length === 0);
    return ok ? [] : [`${path}: matches no allowed shape`];
  }
  const errs = [];
  if (schema.type && !typeOk(value, schema.type)) return [`${path}: expected ${schema.type}`];
  if (value === null) return errs;
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${path}: not an allowed value`);
  if (typeof value === 'string' && schema.maxLength != null && value.length > schema.maxLength) errs.push(`${path}: too long`);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) errs.push(`${path}: not finite`);
    if (schema.minimum != null && value < schema.minimum) errs.push(`${path}: below minimum`);
    if (schema.maximum != null && value > schema.maximum) errs.push(`${path}: above maximum`);
  }
  if (Array.isArray(value)) {
    if (schema.maxItems != null && value.length > schema.maxItems) errs.push(`${path}: too many items`);
    value.forEach((v, i) => errs.push(...validate(schema.items, v, `${path}[${i}]`)));
  }
  if (typeOf(value) === 'object') {
    for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${path}.${k}: missing`);
    for (const k of Object.keys(value)) {
      if (!schema.properties?.[k]) {
        if (schema.additionalProperties === false) errs.push(`${path}.${k}: not allowed`);
      } else errs.push(...validate(schema.properties[k], value[k], `${path}.${k}`));
    }
  }
  return errs;
}

// ---------------------------------------------------------------- scoring (spec §3.2)

/**
 * Score = Σ weight × level / 4 over known dimensions. Needs context when known weight < 75 or goal
 * or bottleneck is unknown. Displayed rounded to 5; ranking uses the unrounded value.
 */
export function scoreTask(a) {
  const dims = a?.dimensions ?? {};
  let known = 0;
  let points = 0;
  const missing = [];
  for (const d of DIMENSIONS) {
    const v = dims[d.key];
    if (v == null) missing.push(d.label);
    else {
      known += d.weight;
      points += (d.weight * v) / 4;
    }
  }
  const essential = Boolean(a?.essential);
  if (known < 75 || dims.goal == null || dims.bottleneck == null) {
    return { state: 'needs_context', score: null, display: null, band: null, known, missing, essential, question: a?.missing_information?.[0] ?? null };
  }
  const band = BANDS.find((b) => points <= b.max) ?? BANDS[BANDS.length - 1];
  return {
    state: 'scored',
    score: points,
    observed: known < 100 ? (points / known) * 100 : points, // internal display only
    display: Math.round(points / 5) * 5,
    band: band.key,
    bandLabel: band.label,
    provisional: known < 100,
    known,
    missing,
    essential,
    // Low confidence can't auto-place high in the queue (unless the owner confirms an urgent blocker).
    autoPlace: a.confidence !== 'low' || (essential && dims.urgency === 4)
  };
}

// ---------------------------------------------------------------- checking model output

const keep = (refs, allowed) => (refs ?? []).filter((r) => allowed.has(r));

/** Validate and tidy a task assessment against what was actually sent. Throws a safe error when invalid. */
export function checkTaskAssessment(raw, input = {}) {
  const errs = validate(TASK_SCHEMA, raw);
  if (errs.length) throw Object.assign(new Error('The assessment didn’t match the expected format'), { code: 'invalid_response', details: errs.slice(0, 5) });
  const a = structuredClone(raw);
  const allowed = new Set((input.evidence ?? []).map((e) => e.id));
  const dropped = (a.evidence_refs ?? []).filter((r) => !allowed.has(r));
  a.evidence_refs = keep(a.evidence_refs, allowed);
  if (a.estimated_minutes && a.estimated_minutes.min > a.estimated_minutes.max) a.estimated_minutes = { min: a.estimated_minutes.max, max: a.estimated_minutes.min };
  // Evidence strength above "some signals" needs a real reference to supplied evidence.
  if ((a.dimensions.evidence ?? 0) >= 3 && !a.evidence_refs.length) a.dimensions.evidence = 2;
  // Unrelated work can't be essential or ready-high.
  if (a.category === 'unrelated') a.essential = false;
  return { assessment: a, computed: scoreTask(a), dropped_refs: dropped };
}

export function checkOutcome(raw, input = {}) {
  const errs = validate(OUTCOME_SCHEMA, raw);
  if (errs.length) throw Object.assign(new Error('The outcome check didn’t match the expected format'), { code: 'invalid_response', details: errs.slice(0, 5) });
  const o = structuredClone(raw);
  const allowed = new Set((input.evidence ?? []).map((e) => e.id));
  o.evidence_refs = keep(o.evidence_refs, allowed);
  // A suggestion only: the owner confirms the classification, and code (not the model) awards anything.
  return { suggestion: o, needs_confirmation: true };
}

/** Look up a dotted path in the snapshot ("build.met"). */
export function atPath(snapshot, path) {
  return String(path)
    .split('.')
    .reduce((x, k) => (x != null && typeof x === 'object' && k in x ? x[k] : undefined), snapshot);
}

/**
 * Validate a review and ground it in the snapshot: observations must name a snapshot key and state
 * its value correctly (numbers within rounding); hypotheses keep only refs that exist; proposals
 * must be on the allowlist and inside the bounds code supplies. Unsupported claims are dropped.
 */
export function checkReview(raw, snapshot = {}, bounds = {}) {
  const errs = validate(REVIEW_SCHEMA, raw);
  if (errs.length) throw Object.assign(new Error('The review didn’t match the expected format'), { code: 'invalid_response', details: errs.slice(0, 5) });
  const r = structuredClone(raw);
  const dropped = [];
  r.observations = r.observations.filter((o) => {
    const actual = atPath(snapshot, o.metric);
    const ok = actual !== undefined && (typeof actual === 'number' && typeof o.value === 'number' ? Math.abs(actual - o.value) <= Math.max(0.01, Math.abs(actual) * 0.01) : String(actual) === String(o.value));
    if (!ok) dropped.push({ kind: 'observation', metric: o.metric });
    return ok;
  });
  for (const h of r.hypotheses) h.evidence_refs = h.evidence_refs.filter((ref) => atPath(snapshot, ref) !== undefined);
  r.proposals = r.proposals.filter((p) => {
    const ok = proposalAllowed(p, bounds);
    if (!ok) dropped.push({ kind: 'proposal', type: p.type, field: p.field });
    return ok;
  });
  return { review: r, dropped };
}

/** Allowlisted, bounded proposals only (spec §5.3). Workload changes must stay within the §2 caps and step sizes. */
export function proposalAllowed(p, bounds = {}) {
  if (!PROPOSAL_TYPES.includes(p.type)) return false;
  if (p.type === 'workload') {
    const b = bounds.workload?.[p.field];
    if (!b || typeof p.new_value !== 'number' || typeof p.old_value !== 'number') return false;
    if (b.current != null && p.old_value !== b.current) return false; // stale
    if (p.new_value > b.max || p.new_value < b.min) return false;
    if (p.new_value - p.old_value > b.step) return false;
    if (bounds.noIncrease && p.new_value > p.old_value) return false;
  }
  if (p.type === 'attention_stage' && typeof p.new_value === 'number' && typeof p.old_value === 'number' && p.new_value < p.old_value && !bounds.attentionEligible) return false;
  return true;
}

// ---------------------------------------------------------------- stable inputs

/** Canonical JSON (sorted keys) so the same input always gives the same cache key. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/** FNV-1a 64-bit hex of a string: a stable id for cache keys and records, not a security hash. */
export function fnv64(s) {
  let h = 0xcbf29ce484222325n;
  for (const ch of new TextEncoder().encode(s)) {
    h ^= BigInt(ch);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}
