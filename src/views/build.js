// Build (spec §9): one primary venture with an objective, the next action and a short queue,
// then real outcomes, parked ideas and the private goal. No kanban, no charts on the first fold.
import {
  addOutcome, addTask, createVenture, decideIdea, getGoal, getObjective, goalEntries, listIdeas, listOutcomes, listTasks,
  listVentures, parkIdea, pinTask, primaryVenture, removeOutcome, setGoal, setGoalActual, setObjective, setPrimary, setTaskState, updateContext
} from '../data/build.js';
import { getActiveVenture, missionMinutes } from '../data/missions.js';
import { GOAL_BASES, PHASES, duplicateOutcome, goalMonths, ideaReady, orderQueue, taskState, toMinor } from '../logic/build.js';
import { addDays, prettyDate, today } from '../logic/dates.js';
import { gbp } from '../logic/money.js';
import { confirmAction, esc, toast } from '../ui.js';
import { aiReady, assessOutcome, assessTask, assessmentCurrent, ventureContext } from '../data/ai.js';
import { live, save } from '../db.js';

let showAll = false;
const aiNote = {}; // id -> short message from the last AI attempt (this session)

export async function renderBuild(el, rerender) {
  const date = today();
  const v = await primaryVenture();
  if (!v) return renderChooser(el, rerender);
  const [active, tasks, outcomes, ideas, objective, mins, goal, entries, ventures] = await Promise.all([
    getActiveVenture(), listTasks(), listOutcomes(), listIdeas(), getObjective(date), missionMinutes(), getGoal(), goalEntries(), listVentures()
  ]);
  const aiOn = await aiReady();
  const aiCtx = aiOn ? ventureContext(v, objective, outcomes.filter((o) => o.venture_id === v.id && !o.deleted), []) : null;
  const suggestions = aiOn ? new Map((await live('ai_records')).filter((r) => r.kind === 'outcome_assessment').map((r) => [r.ref, r])) : new Map();
  const ctxv = v.context ?? {};
  const queue = orderQueue(tasks, { ventureId: v.id, pinnedId: active.task_id });
  const shown = showAll ? queue : queue.slice(0, 3);
  const mine = outcomes.filter((o) => o.venture_id === v.id).sort((a, b) => b.date.localeCompare(a.date));
  const week = Array.from({ length: 7 }, (_, i) => addDays(date, -i));
  const weekMinutes = week.reduce((t, d) => t + (mins.build[d] ?? 0), 0);
  const weekOutcomes = mine.filter((o) => week.includes(o.date));
  const parked = ideas.filter((i) => i.status === 'parked');
  const ready = parked.filter((i) => ideaReady(i, date));
  const blocked = tasks.filter((t) => t.venture_id === v.id && taskState(t) === 'blocked');
  const others = ventures.filter((x) => x.id !== v.id && x.status !== 'archived');

  const month = date.slice(0, 7);
  const months = goal?.target_month ? goalMonths(entries, entries.map((e) => e.period).sort()[0] ?? month, month) : [];

  el.innerHTML = `
    <div class="eyebrow">Primary venture · ${esc(ctxv.phase ?? 'explore')}</div>
    <h1 class="page-title">${esc(v.name)}</h1>

    <section class="card stack b-objective">
      <div class="row-between"><h2>This week’s objective</h2>${objective ? '<button type="button" class="btn-mini" id="obj-edit">Change</button>' : ''}</div>
      ${
        objective && !el.dataset.editObj
          ? `<p class="b-obj-text">${esc(objective.text)}</p>${objective.metric ? `<p class="muted small">Success looks like: ${esc(objective.metric)}${objective.deadline ? ` · by ${esc(prettyDate(objective.deadline))}` : ''}</p>` : ''}`
          : `<form class="stack" id="obj-form" autocomplete="off">
              <input class="field" name="text" maxlength="200" required placeholder="One measurable outcome or learning goal" value="${esc(objective?.text ?? '')}">
              <input class="field" name="metric" maxlength="200" placeholder="How you’ll know (e.g. 5 testers finish step one)" value="${esc(objective?.metric ?? '')}">
              <label class="stack" style="gap:4px"><span class="stat-label">Deadline (optional)</span><input class="field" type="date" name="deadline" value="${esc(objective?.deadline ?? '')}"></label>
              <button class="btn block" type="submit">Set objective</button>
            </form>`
      }
    </section>

    <section class="card stack b-next">
      <h2>Next action</h2>
      ${active.next_action ? `<p class="m-action">${esc(active.next_action)}</p>` : '<p class="muted">No next action yet. Pick one from the queue or write one.</p>'}
      <a class="btn block" href="#/focus/new">Start focus</a>
    </section>

    <div class="sec"><h2>Queue</h2><span class="aside">${queue.length} ready${blocked.length ? ` · ${blocked.length} blocked` : ''}</span></div>
    <ul class="b-queue">
      ${shown
        .map(
          (t) => `<li class="b-task${t.id === active.task_id ? ' pinned' : ''}">
            <div class="b-task-main"><b>${esc(t.title)}</b>
              <span class="muted small">${[t.essential ? 'Essential' : null, t.deadline ? `due ${esc(prettyDate(t.deadline))}` : null, t.estimate_min ? `~${t.estimate_min} min` : null].filter(Boolean).join(' · ')}</span>
              ${aiOn ? assessLine(t, aiCtx) : ''}</div>
            <div class="b-task-actions">
              <button type="button" class="btn-mini" data-start="${esc(t.id)}">Start</button>
              <button type="button" class="btn-mini" data-state="done" data-task="${esc(t.id)}">Done</button>
              <details class="more"><summary class="btn-mini" aria-label="More for ${esc(t.title)}">⋯</summary>
                <div class="more-menu"><button type="button" class="link-btn" data-state="blocked" data-task="${esc(t.id)}">Blocked</button><button type="button" class="link-btn" data-state="parked" data-task="${esc(t.id)}">Park</button>${aiOn ? `<button type="button" class="link-btn" data-assess="${esc(t.id)}">${t.assessment ? 'Reassess with AI' : 'Assess with AI'}</button>` : ''}</div></details>
            </div>
          </li>`
        )
        .join('') || '<li class="muted small">Nothing queued. Add the next concrete step below.</li>'}
    </ul>
    ${queue.length > 3 ? `<button type="button" class="link-btn muted small" id="all">${showAll ? 'Show fewer' : `Show all ${queue.length}`}</button>` : ''}
    <form class="card stack b-add" id="task-form" autocomplete="off">
      <input class="field" name="title" maxlength="160" required placeholder="Add a task: verb + object">
      <div class="grid2">
        <label class="stack" style="gap:4px"><span class="stat-label">Estimate (min)</span><input class="field" type="number" name="estimate" min="5" max="480" step="5"></label>
        <label class="stack" style="gap:4px"><span class="stat-label">Deadline</span><input class="field" type="date" name="deadline"></label>
      </div>
      <label class="check-row"><input type="checkbox" name="essential"> <span>Essential (blocker, deadline or upkeep)</span></label>
      <button class="btn secondary block" type="submit">Add to queue</button>
    </form>

    <div class="sec"><h2>Last 7 days</h2></div>
    <div class="tiles two">
      <div class="tile"><div class="stat-big num">${weekMinutes}</div><div class="stat-label">Build minutes</div></div>
      <div class="tile"><div class="stat-big num">${weekOutcomes.length}</div><div class="stat-label">Outcomes</div></div>
    </div>

    <div class="sec"><h2>Outcomes</h2><span class="aside">What actually changed</span></div>
    <form class="card stack" id="outcome-form" autocomplete="off">
      <input class="field" name="summary" maxlength="200" required placeholder="e.g. 3 testers completed step one">
      <div class="seg" role="radiogroup" aria-label="Kind of outcome">
        <label><input type="radio" name="type" value="output" checked> Output <span class="muted small">something made, fixed or decided</span></label>
        <label><input type="radio" name="type" value="evidence"> External evidence <span class="muted small">a real test with real people or the market, good or bad</span></label>
      </div>
      <input class="field" name="evidence" maxlength="200" placeholder="Evidence (optional): what you saw, a private link">
      <button class="btn secondary block" type="submit">Record outcome</button>
    </form>
    <ul class="b-outcomes">${mine
      .slice(0, 8)
      .map((o) => `<li><span class="pill ${o.type === 'evidence' ? 'pill-known' : 'pill-learning'}">${o.type === 'evidence' ? 'Evidence' : 'Output'}</span><span>${esc(o.summary)}<span class="muted small"> · ${esc(prettyDate(o.date))}</span></span>${aiOn ? outcomeAi(o, suggestions.get(o.id)) : ''}<button type="button" class="link-btn muted small" data-del-outcome="${esc(o.id)}">Remove</button></li>`)
      .join('')}</ul>

    <div class="sec"><h2>Ideas parked</h2><span class="aside">Reviewed after 14 days</span></div>
    <form class="card stack" id="idea-form" autocomplete="off">
      <input class="field" name="summary" maxlength="160" required placeholder="New idea? Park it here">
      <input class="field" name="why" maxlength="200" placeholder="Why it might matter (optional)">
      <button class="btn secondary block" type="submit">Park it</button>
    </form>
    <ul class="b-ideas">${parked
      .map(
        (i) => `<li><span><b>${esc(i.summary)}</b><span class="muted small"> · ${ideaReady(i, date) ? 'ready for review' : `review from ${esc(prettyDate(i.eligible_date))}`}</span></span>
          ${ideaReady(i, date) ? `<span class="b-idea-actions"><button type="button" class="btn-mini" data-idea="${esc(i.id)}" data-decide="kept">Keep parked</button><button type="button" class="btn-mini" data-idea="${esc(i.id)}" data-decide="dropped">Drop</button></span>` : `<button type="button" class="link-btn muted small" data-idea="${esc(i.id)}" data-decide="early">Review early</button>`}</li>`
      )
      .join('')}</ul>
    ${ready.length ? `<p class="muted small">${ready.length} idea${ready.length === 1 ? '' : 's'} ready. Switching ventures is a decision for the weekly review: record the evidence, why you’d pause this one and the next milestone.</p>` : ''}

    <details class="card stack b-more">
      <summary><b>Venture details and goal</b></summary>
      <form class="stack" id="ctx-form" autocomplete="off" style="margin-top:12px">
        <label class="stack" style="gap:4px"><span class="stat-label">Phase</span><select class="field" name="phase">${PHASES.map((p) => `<option ${ctxv.phase === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <label class="stack" style="gap:4px"><span class="stat-label">Current bottleneck</span><input class="field" name="bottleneck" maxlength="200" value="${esc(ctxv.bottleneck ?? '')}" placeholder="What’s holding progress back"></label>
        <label class="stack" style="gap:4px"><span class="stat-label">Evidence for it</span><input class="field" name="evidence" maxlength="300" value="${esc(ctxv.evidence ?? '')}" placeholder="What you’ve actually seen (or 'assumption')"></label>
        <label class="stack" style="gap:4px"><span class="stat-label">Constraints</span><input class="field" name="constraints" maxlength="200" value="${esc(ctxv.constraints ?? '')}"></label>
        <button class="btn secondary block" type="submit">Save details</button>
      </form>
      <form class="stack" id="goal-form" autocomplete="off" style="margin-top:16px">
        <span class="stat-label">Income goal (private)</span>
        <div class="grid2">
          <input class="field" name="amount" inputmode="decimal" placeholder="Amount a month, £" value="${goal?.amount_minor != null ? (goal.amount_minor / 100).toFixed(0) : ''}">
          <input class="field" type="month" name="target_month" value="${esc(goal?.target_month ?? '')}" aria-label="Target month">
        </div>
        <select class="field" name="basis">${Object.entries(GOAL_BASES).map(([k, l]) => `<option value="${k}" ${goal?.basis === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <button class="btn secondary block" type="submit">Save goal</button>
      </form>
      ${
        goal
          ? `<div class="stack" style="margin-top:12px"><span class="stat-label">Monthly actuals (${esc(GOAL_BASES[goal.basis] ?? goal.basis)})</span>
              <ul class="goal-months">${(months.length ? months : [{ period: month, amount_minor: null }])
                .map((m) => `<li><span>${esc(m.period)}</span><span class="num">${m.amount_minor == null ? '<span class="muted">Not recorded</span>' : gbp(m.amount_minor / 100)}</span></li>`)
                .join('')}</ul>
              <form class="grid2" id="actual-form" autocomplete="off"><input class="field" type="month" name="period" value="${month}" aria-label="Month"><input class="field" name="amount" inputmode="decimal" placeholder="Actual, £"><button class="btn secondary block" type="submit" style="grid-column:1/-1">Record month</button></form>
              <p class="muted small">Salary, gross revenue and forecasts aren’t progress unless they match the basis above.</p></div>`
          : ''
      }
      <div class="stack" style="margin-top:16px"><span class="stat-label">Other ventures</span>
        ${others.map((o) => `<div class="row-between"><span>${esc(o.name)}</span><button type="button" class="btn-mini" data-switch="${esc(o.id)}">Make primary</button></div>`).join('') || '<span class="muted small">None</span>'}
        <a class="link-btn muted small" href="#/ventures/all">All ventures, scores and history</a>
      </div>
    </details>`;

  const on = (sel, ev, fn) => el.querySelector(sel)?.addEventListener(ev, fn);
  on('#obj-edit', 'click', () => {
    el.dataset.editObj = '1';
    renderBuild(el, rerender).then(() => delete el.dataset.editObj);
  });
  on('#obj-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await setObjective({ venture_id: v.id, text: f.get('text').toString().trim(), metric: f.get('metric').toString().trim() || null, deadline: f.get('deadline') || null });
    delete el.dataset.editObj;
    toast('Objective set for this week');
    rerender();
  });
  el.querySelectorAll('[data-start]').forEach((b) =>
    b.addEventListener('click', async () => {
      await pinTask(tasks.find((t) => t.id === b.dataset.start));
      location.hash = '#/focus/new';
    })
  );
  el.querySelectorAll('[data-state]').forEach((b) =>
    b.addEventListener('click', async () => {
      const t = tasks.find((x) => x.id === b.dataset.task);
      await setTaskState(t, b.dataset.state);
      if (b.dataset.state === 'done' && t.id === active.task_id) {
        const { setActiveVenture } = await import('../data/missions.js');
        await setActiveVenture({ task_id: null, next_action: null });
      }
      rerender();
    })
  );
  on('#all', 'click', () => {
    showAll = !showAll;
    rerender();
  });
  on('#task-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await addTask(v.id, { title: f.get('title').toString().trim(), estimate_min: Number(f.get('estimate')) || null, deadline: f.get('deadline') || null, essential: f.get('essential') === 'on' });
    rerender();
  });
  on('#outcome-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const c = { venture_id: v.id, summary: f.get('summary').toString().trim(), type: f.get('type'), evidence: f.get('evidence').toString().trim() || null, task_id: active.task_id ?? null };
    const dup = duplicateOutcome(outcomes, c);
    if (dup && !confirmAction(`This looks like an outcome you recorded on ${prettyDate(dup.date)}: “${dup.summary}”. Record it again anyway?`)) return;
    await addOutcome({ ...c, duplicate_of: dup?.id ?? null });
    toast(c.type === 'evidence' ? 'Evidence recorded' : 'Output recorded');
    rerender();
  });
  el.querySelectorAll('[data-assess]').forEach((b) =>
    b.addEventListener('click', async () => {
      const t = tasks.find((x) => x.id === b.dataset.assess);
      b.disabled = true;
      b.textContent = 'Assessing…';
      try {
        await assessTask(t, aiCtx);
        delete aiNote[t.id];
      } catch (e) {
        aiNote[t.id] = e.message;
      }
      rerender();
    })
  );
  el.querySelectorAll('[data-check-outcome]').forEach((b) =>
    b.addEventListener('click', async () => {
      const o = outcomes.find((x) => x.id === b.dataset.checkOutcome);
      b.disabled = true;
      try {
        await assessOutcome(o, aiCtx);
        delete aiNote[o.id];
      } catch (e) {
        aiNote[o.id] = e.message;
      }
      rerender();
    })
  );
  el.querySelectorAll('[data-use-suggestion]').forEach((b) =>
    b.addEventListener('click', async () => {
      const rec = suggestions.get(b.dataset.useSuggestion);
      const o = outcomes.find((x) => x.id === b.dataset.useSuggestion);
      const cls = rec.suggestion.classification;
      if (cls === 'none') {
        if (confirmAction('The check suggests this isn’t an outcome yet. Remove it? (You decide; nothing changes otherwise.)')) await removeOutcome(o.id);
      } else await save('venture_outcomes', { ...o, type: cls === 'external_evidence' ? 'evidence' : 'output', classified_by: 'owner', classified_at: new Date().toISOString() });
      await save('ai_records', { ...rec, confirmed: cls, confirmed_at: new Date().toISOString() });
      rerender();
    })
  );
  el.querySelectorAll('[data-del-outcome]').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirmAction('Remove this outcome?')) return;
      await removeOutcome(b.dataset.delOutcome);
      rerender();
    })
  );
  on('#idea-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await parkIdea(f.get('summary').toString().trim(), f.get('why').toString().trim());
    toast('Parked for 14 days');
    rerender();
  });
  el.querySelectorAll('[data-decide]').forEach((b) =>
    b.addEventListener('click', async () => {
      const idea = ideas.find((i) => i.id === b.dataset.idea);
      if (b.dataset.decide === 'early') {
        const reason = window.prompt('Why review this early? (urgent, time-sensitive evidence…)');
        if (!reason) return;
        await decideIdea({ ...idea, eligible_date: date }, 'parked', `Early review: ${reason}`);
      } else await decideIdea(idea, b.dataset.decide);
      rerender();
    })
  );
  on('#ctx-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await updateContext(v.id, { phase: f.get('phase'), bottleneck: f.get('bottleneck').toString().trim() || null, evidence: f.get('evidence').toString().trim() || null, constraints: f.get('constraints').toString().trim() || null });
    toast('Saved');
    rerender();
  });
  on('#goal-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await setGoal({ amount_minor: toMinor(f.get('amount')), target_month: f.get('target_month') || null, basis: f.get('basis') });
    toast('Goal saved');
    rerender();
  });
  on('#actual-form', 'submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const minor = toMinor(f.get('amount'));
    if (minor == null || !f.get('period')) return;
    await setGoalActual(f.get('period'), minor);
    rerender();
  });
  el.querySelectorAll('[data-switch]').forEach((b) =>
    b.addEventListener('click', async () => {
      const reason = window.prompt('Switching primary venture: what’s the evidence, and why pause this one?');
      if (!reason) return;
      await setPrimary(b.dataset.switch, { reason });
      rerender();
    })
  );
}

async function renderChooser(el, rerender) {
  const ventures = (await listVentures()).filter((v) => v.status !== 'archived');
  el.innerHTML = `
    <h1 class="page-title">Build</h1>
    <p class="muted" style="max-width:56ch">Pick one primary venture. The others stay as they are; you can switch at a weekly review.</p>
    <form class="card stack" id="new-venture" autocomplete="off">
      <input class="field" name="name" maxlength="80" required placeholder="Name of what you’re building">
      <button class="btn block" type="submit">Make this my primary venture</button>
    </form>
    ${ventures.length ? `<div class="sec"><h2>Or choose an existing one</h2></div><div class="stack">${ventures.map((v) => `<button type="button" class="card row-between pick-venture" data-pick="${esc(v.id)}"><span>${esc(v.name)}</span><span class="muted small">Choose</span></button>`).join('')}</div>` : ''}
    <a class="btn secondary block" href="#/focus/new" style="margin-top:16px">Just start a focus session</a>`;
  el.querySelector('#new-venture').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = await createVenture(new FormData(e.target).get('name').toString().trim());
    await setPrimary(id);
    rerender();
  });
  el.querySelectorAll('[data-pick]').forEach((b) =>
    b.addEventListener('click', async () => {
      await setPrimary(b.dataset.pick);
      rerender();
    })
  );
}

/** One quiet line under a task: the code-computed score from the last assessment, or what's missing. */
function assessLine(t, ctx) {
  if (aiNote[t.id]) return `<span class="warn small">${esc(aiNote[t.id])}</span>`;
  const a = t.assessment;
  if (!a) return '';
  const stale = !assessmentCurrent(t, ctx) ? ' · out of date (context changed)' : '';
  if (a.state === 'needs_context') return `<span class="muted small">Needs context${stale}</span>`;
  return `<span class="muted small">AI: ${a.display}${a.confidence === 'low' ? ' (low confidence)' : ''} · ${esc(a.band ?? '')}${stale}</span>`;
}

const CLASS_LABEL = { none: 'Not an outcome yet', meaningful_output: 'Output', external_evidence: 'External evidence' };
function outcomeAi(o, rec) {
  if (aiNote[o.id]) return `<span class="warn small">${esc(aiNote[o.id])}</span>`;
  if (!rec) return `<button type="button" class="link-btn muted small" data-check-outcome="${esc(o.id)}">Check</button>`;
  if (rec.confirmed) return '';
  const s = rec.suggestion;
  return `<span class="ai-sugg small"><b>${esc(CLASS_LABEL[s.classification])}?</b> ${esc(s.reason)}${s.duplicate_suspected ? ' Looks like a repeat.' : ''} <button type="button" class="link-btn" data-use-suggestion="${esc(o.id)}">Use this</button></span>`;
}
