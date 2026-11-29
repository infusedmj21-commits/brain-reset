// Server side of Artemis intelligence (spec §6.3). One request flow shared by every endpoint:
// size cap → enabled check → verify the Supabase session → owner check → build the minimal prompt →
// idempotency key → reserve against the durable ledger (fail closed) → call the provider (bounded
// timeout, one retry for transient failures, each attempt charged) → validate and recompute in
// code → settle the ledger → reply. The provider key is read from server env only.
//
// Files under api/_lib are not routes (Vercel skips underscore paths).
import { OUTCOME_SCHEMA, REVIEW_SCHEMA, TASK_SCHEMA, canonical, checkOutcome, checkReview, checkTaskAssessment, fnv64 } from '../../src/logic/ai-contracts.js';
import { POLICY_HASH, POLICY_VERSION, outcomePrompt, reviewPrompt, taskPrompt } from '../../src/logic/ai-policy.js';

export const MAX_BODY = 24_000; // bytes of JSON
export const LIMITS = { operations: 30, review: 2, followup: 5 }; // per day (spec §6.3)
const TOKENS = { operations: { input: 8000, output: 800 }, review: { input: 20000, output: 2500 } };
const TIMEOUT_MS = { operations: 20_000, review: 60_000 };

export const ROUTES = {
  'assess-task': { role: 'operations', schema: TASK_SCHEMA, name: 'task_assessment', prompt: taskPrompt, check: (raw, body) => checkTaskAssessment(raw, body.context), ttlHours: 24 * 30 },
  'assess-outcome': { role: 'operations', schema: OUTCOME_SCHEMA, name: 'outcome_assessment', prompt: outcomePrompt, check: (raw, body) => checkOutcome(raw, body.context), ttlHours: 24 * 30 },
  review: { role: 'review', schema: REVIEW_SCHEMA, name: 'weekly_review', prompt: reviewPrompt, check: (raw, body) => checkReview(raw, body.snapshot, body.bounds), ttlHours: 24 * 14 }
};

/** Server configuration from env. Nothing here has a default that would spend money. */
export function readConfig(env) {
  const num = (k) => (env[k] == null || env[k] === '' ? null : Number(env[k]));
  return {
    enabled: env.AI_ENABLED === 'true',
    provider: env.AI_PROVIDER ?? null, // 'anthropic' | 'openai' | 'mock'
    key: env.AI_API_KEY ?? null,
    models: { operations: env.AI_MODEL_OPERATIONS ?? null, review: env.AI_MODEL_REVIEW ?? env.AI_MODEL_OPERATIONS ?? null },
    // Prices in pence per million tokens, copied from the provider's current price page at activation.
    prices: {
      operations: { input: num('AI_PRICE_OPS_INPUT_PPM'), output: num('AI_PRICE_OPS_OUTPUT_PPM') },
      review: { input: num('AI_PRICE_REVIEW_INPUT_PPM') ?? num('AI_PRICE_OPS_INPUT_PPM'), output: num('AI_PRICE_REVIEW_OUTPUT_PPM') ?? num('AI_PRICE_OPS_OUTPUT_PPM') }
    },
    budgetPence: num('AI_MONTHLY_BUDGET_PENCE') ?? 500,
    owner: env.AI_OWNER_USER_ID ?? null,
    supabaseUrl: env.SUPABASE_URL ?? env.VITE_SUPABASE_URL ?? null,
    supabaseAnon: env.SUPABASE_ANON_KEY ?? env.VITE_SUPABASE_ANON_KEY ?? null
  };
}

/** What's missing before AI can run (shown in Settings; never the values themselves). */
export function missingConfig(c) {
  const out = [];
  if (!c.enabled) out.push('AI_ENABLED');
  if (!c.provider) out.push('AI_PROVIDER');
  if (c.provider !== 'mock' && !c.key) out.push('AI_API_KEY');
  if (!c.models.operations) out.push('AI_MODEL_OPERATIONS');
  if (c.provider !== 'mock' && (c.prices.operations.input == null || c.prices.operations.output == null)) out.push('AI_PRICE_OPS_INPUT_PPM / AI_PRICE_OPS_OUTPUT_PPM');
  if (!c.owner) out.push('AI_OWNER_USER_ID');
  if (!c.supabaseUrl || !c.supabaseAnon) out.push('SUPABASE_URL / SUPABASE_ANON_KEY');
  return out;
}

const fail = (status, error, message, extra = {}) => ({ status, json: { error, message, ...extra } });

export const costPence = (price, usage) => ((usage.input ?? 0) * price.input + (usage.output ?? 0) * price.output) / 1e6;

/** Verify the caller's Supabase access token with Supabase's own auth endpoint; never trust a client-sent user id. */
export async function verifyUser(token, c, fetchImpl) {
  if (!token) return null;
  const r = await fetchImpl(`${c.supabaseUrl}/auth/v1/user`, { headers: { apikey: c.supabaseAnon, Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const u = await r.json();
  return u?.id ?? null;
}

/** Ledger RPCs run as the signed-in user (row level security), with the definer functions in supabase/ai_ledger.sql. */
export async function rpc(name, args, token, c, fetchImpl) {
  const r = await fetchImpl(`${c.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: c.supabaseAnon, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args)
  });
  if (!r.ok) throw Object.assign(new Error(`ledger ${name} failed`), { code: 'ledger_unavailable', status: r.status });
  return r.json();
}

// ---------------------------------------------------------------- providers

/** Provider adapters share one contract: ({model, system, user, schema, name, maxOutput, signal}) → {data, usage:{input,output}, model}. */
export const PROVIDERS = {
  async anthropic({ key, model, system, user, schema, name, maxOutput, signal, fetchImpl }) {
    // Forced tool use: the reply arrives as the tool's input, shaped by the schema (re-validated below).
    const r = await fetchImpl('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: maxOutput, system, messages: [{ role: 'user', content: user }], tools: [{ name, description: 'Return the structured result.', input_schema: schema }], tool_choice: { type: 'tool', name } })
    });
    if (!r.ok) throw Object.assign(new Error(`provider ${r.status}`), { code: 'provider_error', status: r.status });
    const j = await r.json();
    const block = (j.content ?? []).find((b) => b.type === 'tool_use');
    return { data: block?.input ?? null, usage: { input: j.usage?.input_tokens ?? 0, output: j.usage?.output_tokens ?? 0 }, model: j.model ?? model };
  },
  async openai({ key, model, system, user, schema, name, maxOutput, signal, fetchImpl }) {
    const r = await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_completion_tokens: maxOutput, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_schema', json_schema: { name, schema, strict: false } } })
    });
    if (!r.ok) throw Object.assign(new Error(`provider ${r.status}`), { code: 'provider_error', status: r.status });
    const j = await r.json();
    let data = null;
    try {
      data = JSON.parse(j.choices?.[0]?.message?.content ?? 'null');
    } catch {
      data = null;
    }
    return { data, usage: { input: j.usage?.prompt_tokens ?? 0, output: j.usage?.completion_tokens ?? 0 }, model: j.model ?? model };
  }
};

const transient = (e) => e.name === 'AbortError' || e.code === 'timeout' || (e.code === 'provider_error' && (e.status === 429 || e.status >= 500));

async function callOnce(adapter, args, ms, fetchImpl) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await adapter({ ...args, signal: ctl.signal, fetchImpl });
  } finally {
    clearTimeout(t);
  }
}

// ---------------------------------------------------------------- the flow

/**
 * handle({ route, method, headers, body }, { env, fetchImpl, mock }) → { status, json }.
 * `mock` (tests and the benchmark dry-run only) replaces the provider when AI_PROVIDER=mock.
 */
export async function handle(req, { env = process.env, fetchImpl = fetch, mock = null } = {}) {
  const c = readConfig(env);
  if (req.route === 'usage') return usage(req, c, fetchImpl);
  const spec = ROUTES[req.route];
  if (!spec) return fail(404, 'not_found', 'Unknown endpoint');
  if (req.method !== 'POST') return fail(405, 'method', 'POST only');
  const size = Number(req.headers?.['content-length'] ?? 0) || JSON.stringify(req.body ?? {}).length;
  if (size > MAX_BODY) return fail(413, 'too_large', 'That request is too large to send');
  const missing = missingConfig(c);
  if (missing.length) return fail(503, 'ai_disabled', 'AI is switched off. Everything else works without it.');

  const token = String(req.headers?.authorization ?? '').replace(/^Bearer\s+/i, '') || null;
  const user = await verifyUser(token, c, fetchImpl).catch(() => null);
  if (!user) return fail(401, 'unauthorised', 'Sign in to use AI');
  if (user !== c.owner) return fail(403, 'forbidden', 'AI is limited to the owner account');

  const body = req.body ?? {};
  const prompt = spec.prompt(body);
  const model = c.models[spec.role];
  const key = fnv64(canonical({ user, role: spec.role, route: req.route, policy: POLICY_HASH, model, input: prompt.user }));
  const limit = spec.role === 'review' ? (body.followup ? LIMITS.followup : LIMITS.review) : LIMITS.operations;
  const price = c.prices[spec.role];
  const tokens = TOKENS[spec.role];
  if (prompt.system.length + prompt.user.length > tokens.input * 4) return fail(413, 'too_large', 'Too much context for one request');
  // Reserve the worst case for one attempt (input estimated at 1 token per 3 characters, full output allowance).
  const estimate = (u) => (c.provider === 'mock' ? 0 : costPence(price, u));
  const worst = estimate({ input: Math.ceil((prompt.system.length + prompt.user.length) / 3), output: tokens.output });

  let reservation;
  try {
    reservation = await rpc('ai_reserve', { p_key: key, p_role: spec.role, p_pence: worst, p_budget_pence: c.budgetPence, p_daily_limit: limit }, token, c, fetchImpl);
  } catch {
    return fail(503, 'ledger_unavailable', 'AI is unavailable because usage can’t be recorded safely. Nothing else is affected.');
  }
  if (reservation?.cached) return { status: 200, json: { ...reservation.cached, cached: true } };
  if (reservation?.error === 'budget') return fail(429, 'budget', 'This month’s AI budget is used up.');
  if (reservation?.error === 'rate') return fail(429, 'rate', 'Daily AI limit reached. Try again tomorrow.');
  if (!reservation?.id) return fail(503, 'ledger_unavailable', 'AI is unavailable because usage can’t be recorded safely.');

  const adapter = c.provider === 'mock' ? mock : PROVIDERS[c.provider];
  if (!adapter) return fail(503, 'ai_disabled', 'Unknown AI provider');
  const args = { key: c.key, model, system: prompt.system, user: prompt.user, schema: spec.schema, name: spec.name, maxOutput: tokens.output };
  const used = { input: 0, output: 0 };
  let out = null;
  let lastErr = null;
  for (let attempt = 0; attempt < 2 && !out; attempt++) {
    if (attempt === 1) {
      // The retry is charged too: reserve again before making it.
      const again = await rpc('ai_reserve', { p_key: `${key}:retry`, p_role: spec.role, p_pence: worst, p_budget_pence: c.budgetPence, p_daily_limit: limit + 1 }, token, c, fetchImpl).catch(() => null);
      if (!again?.id) break;
      reservation.retryId = again.id;
    }
    try {
      out = await callOnce(adapter, args, TIMEOUT_MS[spec.role], fetchImpl);
      used.input += out.usage.input;
      used.output += out.usage.output;
    } catch (e) {
      lastErr = e;
      if (!transient(e)) break;
    }
  }
  const settle = (id, ok, response, u) => rpc('ai_settle', { p_id: id, p_cost_pence: estimate(u), p_input_tokens: u.input, p_output_tokens: u.output, p_model: out?.model ?? model, p_response: response, p_ttl_hours: spec.ttlHours, p_ok: ok }, token, c, fetchImpl).catch(() => null);
  if (reservation.retryId) await settle(reservation.retryId, false, null, { input: 0, output: 0 });
  if (!out) {
    await settle(reservation.id, false, null, used);
    return fail(lastErr?.name === 'AbortError' ? 504 : 502, 'provider_unavailable', 'The AI service didn’t answer. You can classify this yourself; nothing is lost.');
  }
  let checked;
  try {
    checked = spec.check(out.data, body);
  } catch (e) {
    await settle(reservation.id, false, null, used);
    return fail(502, 'invalid_response', 'The AI reply didn’t pass checks, so it was discarded. You can classify this yourself.', { details: e.details ?? [] });
  }
  const response = { result: checked, model: out.model, role: spec.role, policy_version: POLICY_VERSION, policy_hash: POLICY_HASH, input_hash: key, at: new Date().toISOString(), usage: { ...used, estimated_pence: Number(estimate(used).toFixed(4)) } };
  await settle(reservation.id, true, response, used);
  return { status: 200, json: { ...response, cached: false } };
}

async function usage(req, c, fetchImpl) {
  const missing = missingConfig(c);
  const base = { configured: missing.length === 0, missing, provider: c.provider, models: missing.length ? null : c.models, budget_pence: c.budgetPence, limits: LIMITS, policy_version: POLICY_VERSION };
  const token = String(req.headers?.authorization ?? '').replace(/^Bearer\s+/i, '') || null;
  if (!missing.length && token) {
    const user = await verifyUser(token, c, fetchImpl).catch(() => null);
    if (user === c.owner) {
      const u = await rpc('ai_usage', {}, token, c, fetchImpl).catch(() => null);
      return { status: 200, json: { ...base, month: u } };
    }
  }
  return { status: 200, json: base };
}

/** Adapt to a Vercel Node function. */
export function vercel(route) {
  return async (req, res) => {
    const { status, json } = await handle({ route, method: req.method, headers: req.headers, body: req.body });
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).json(json);
  };
}
