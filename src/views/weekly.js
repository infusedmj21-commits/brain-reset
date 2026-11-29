// Weekly review (spec §4, §5): statistics and the exact rank picture first, then a short local
// template. Completing it (once per ISO week) earns 20 Discipline; the AI review in stage F is
// optional and never needed for the XP. Weeks before V2 started open the old review instead.
import { getObjective, listIdeas, primaryVenture, setObjective } from '../data/build.js';
import { getMissionSettings, setMissionSettings } from '../data/missions.js';
import { getReview, progressPicture, recordApproval, saveReview } from '../data/progress.js';
import { PROPOSAL_CAPS } from '../logic/capacity.js';
import { ideaReady } from '../logic/build.js';
import { addDays, prettyDate, today, weekStart } from '../logic/dates.js';
import { applyProposal, missionWeek, workloadProposal } from '../logic/progression.js';
import { esc, toast } from '../ui.js';
import { criteriaList, emblem, pct } from './progress-parts.js';
import { renderReview as renderLegacyReview } from './review.js';
import { aiReady, aiReview, decideProposal, latestReview, openProposals } from '../data/ai.js';
import { setActiveVenture } from '../data/missions.js';
import { proposalAllowed } from '../logic/ai-contracts.js';

let aiError = null;

const OBSTACLES = [
  ['', 'Nothing in particular'],
  ['starting', 'Hard to start'],
  ['capacity', 'Not enough time or energy'],
  ['schedule', 'Shifts or plans changed'],
  ['sleep', 'Sleep'],
  ['strategy', 'Unclear what to work on'],
  ['logging', 'Did it but didn’t log it']
];

export async function renderWeekly(el, rerender, ctx) {
  const date = today();
  const settings = await getMissionSettings();
  const asked = /^\d{4}-\d{2}-\d{2}$/.test(ctx?.params?.[0] ?? '') ? weekStart(ctx.params[0]) : null;
  const firstV2 = settings.activation ? weekStart(settings.activation) : null;
  // Old weeks (or no V2 yet): the pre-V2 review, unchanged and still readable.
  if (!firstV2 || (asked && asked < firstV2)) return renderLegacyReview(el, rerender, ctx);

  const lastWeek = addDays(weekStart(date), -7);
  const monday = asked ?? (lastWeek >= firstV2 ? lastWeek : weekStart(date));
  const sunday = addDays(monday, 6);
  const complete = sunday < date;
  const [pic, saved, venture, ideas, nextObjective] = await Promise.all([progressPicture(date), getReview(monday), primaryVenture(), listIdeas(), getObjective(addDays(monday, 7))]);
  const f = pic.facts;
  const wk = (m) => ({
    build: missionWeek('build', m, { plans: f.plans, minutes: f.buildMin, explicit: f.explicit }),
    spanish: missionWeek('spanish', m, { plans: f.plans, minutes: f.spanishMin, explicit: f.explicit })
  });
  const w = complete ? wk(monday) : { build: missionWeek('build', monday, { plans: f.plans, minutes: f.buildMin, explicit: f.explicit, until: date }), spanish: missionWeek('spanish', monday, { plans: f.plans, minutes: f.spanishMin, explicit: f.explicit, until: date }) };
  const hist = pic.rank.history.find((h) => h.week_start === monday);
  const outs = f.outcomes.filter((o) => !o.deleted && !o.duplicate_of && o.date >= monday && o.date <= sunday);
  const xpWeek = Object.entries(f.xp.byDate).filter(([d]) => d >= monday && d <= sunday).reduce((t, [, x]) => t + x.total, 0);
  const ready = ideas.filter((i) => ideaReady(i, date));
  const exp = f.experiments.find((x) => x.status === 'active');
  const lastIncrease = f.approvals.filter((a) => a.to > a.from).map((a) => a.date).sort().pop();
  const proposal = complete && monday >= addDays(firstV2, 7) ? workloadProposal({ weeks: [w, wk(addDays(monday, -7))], targets: settings.targets, caps: { ...PROPOSAL_CAPS, ...(settings.caps ?? {}) }, lastIncrease, date }) : null;
  const done = Boolean(saved?.completed_at);
  const aiOn = complete && (await aiReady());
  const caps = { ...PROPOSAL_CAPS, ...(settings.caps ?? {}) };
  const bounds = {
    workload: {
      'free.build': { current: settings.targets.free.build, min: 10, max: caps.free, step: 15 },
      'ordinary.build': { current: settings.targets.ordinary.build, min: 10, max: caps.ordinary, step: 15 },
      'free.spanish': { current: settings.targets.free.spanish, min: 5, max: caps.spanish, step: 5 }
    },
    noIncrease: Boolean(settings.fatigue_reported) || (lastIncrease && lastIncrease > addDays(date, -14)),
    attentionEligible: false
  };
  const prevExp = f.experiments.filter((x) => x.status === 'done').sort((a, b) => (b.ended_at ?? '').localeCompare(a.ended_at ?? ''))[0];
  const att = f.attention.find((a) => a.week_start === monday);
  const snapshot = {
    week: monday,
    phase: venture?.context?.phase ?? null,
    build: { scheduled: w.build.scheduled, known: w.build.known, met: w.build.met, partial: w.build.partial, unknown: w.build.unknown, minutes: Object.entries(f.buildMin).filter(([d]) => d >= monday && d <= sunday).reduce((t, [, m]) => t + m, 0) },
    spanish: { scheduled: w.spanish.scheduled, known: w.spanish.known, met: w.spanish.met, partial: w.spanish.partial, unknown: w.spanish.unknown, minutes: Object.entries(f.spanishMin).filter(([d]) => d >= monday && d <= sunday).reduce((t, [, m]) => t + m, 0) },
    outputs: outs.length,
    evidence: outs.filter((o) => o.type === 'evidence').length,
    rank: hist?.rank ?? pic.rank.current,
    promoted: Boolean(hist?.promoted),
    attention: att ? { covered_days: att.covered_days, total_min: Number(att.tiktok_minutes ?? 0) + Number(att.other_minutes ?? 0) } : null,
    fatigue: settings.fatigue_reported ? 'reported' : null,
    obstacle: saved?.obstacle || null,
    previous_experiment: prevExp ? { action: prevExp.action, decision: prevExp.decision, result: prevExp.result ?? null } : null
  };
  const [aiRec, proposals] = aiOn ? await Promise.all([latestReview(monday), openProposals(monday)]) : [null, []];

  const row = (label, x) => `<tr><th scope="row">${label}</th><td class="num">${x.met}/${x.scheduled}</td><td class="num">${x.partial}</td><td class="num">${x.unknown}</td><td class="num">${x.rest}</td></tr>`;
  const why = !hist
    ? '<p class="muted small">This week is still in progress; rank is assessed once it ends.</p>'
    : hist.promoted
      ? `<p><b>Promoted to ${esc(hist.rank)}.</b> Every criterion below was met.</p>`
      : `<p class="muted small">Rank stayed ${esc(hist.rank)}. ${hist.check ? 'What’s still needed for the next tier:' : ''}</p>`;

  el.innerHTML = `
    <div class="row-between"><a class="icon-btn" href="#/review/${addDays(monday, -7)}" aria-label="Previous week">‹</a>
      <h1 class="page-title week-title">Week of ${esc(prettyDate(monday).replace(/^\S+ /, ''))}</h1>
      <a class="icon-btn" href="#/review/${addDays(monday, 7)}" aria-label="Next week"${addDays(monday, 7) > date ? ' aria-disabled="true" tabindex="-1"' : ''}>›</a></div>
    ${done ? `<p class="badge quiet">Reviewed ${esc(prettyDate(saved.completed_date))}</p>` : ''}

    <section class="card stack" aria-label="The week in numbers">
      <table class="mtable"><thead><tr><th></th><th>Met</th><th>Partly</th><th>Unknown</th><th>Rest</th></tr></thead>
        <tbody>${row('Build', w.build)}${row('Spanish', w.spanish)}</tbody></table>
      <p class="muted small">Build ${pct(w.build.attainment)} and Spanish ${pct(w.spanish.attainment)} of scheduled days met. Coverage ${pct(w.build.coverage)} / ${pct(w.spanish.coverage)}. ${xpWeek} XP. ${outs.length} outcome${outs.length === 1 ? '' : 's'} (${outs.filter((o) => o.type === 'evidence').length} external evidence).</p>
    </section>

    <section class="card stack rank-card" aria-label="Rank this week">
      <div class="rank-top">${emblem(hist?.rank ?? pic.rank.current, 44)}<div><div class="eyebrow">Rank</div><div class="rank-name">${esc(hist?.rank ?? pic.rank.current)}</div></div></div>
      ${why}
      ${hist?.check && !hist.promoted ? criteriaList(hist.check.criteria) : !hist && pic.rank.next ? criteriaList(pic.rank.next.criteria) : ''}
    </section>

    ${
      proposal
        ? `<section class="card stack proposal" aria-label="Workload">
            <h2>Workload for next week</h2>
            <p class="muted small">${esc(proposal.why)}</p>
            ${
              proposal.kind === 'options'
                ? `${proposal.options.map((o, i) => `<div class="stack" style="gap:6px"><p><b>${esc(o.label)}</b></p>${o.ask ? `<p class="muted small">${esc(o.ask)}</p>` : ''}<button type="button" class="btn secondary block" data-accept="${i}">${o.kind === 'increase' ? 'Take this step' : 'Go smaller'}</button></div>`).join('')}
                   ${proposal.options.some((o) => o.kind === 'increase') ? '<label class="check-row"><input type="checkbox" id="feasible"> <span>My shifts and sleep next week leave room for this</span></label>' : ''}
                   <p class="muted small">Or keep things as they are. Declining changes nothing about your rank or XP.</p>`
                : ''
            }
          </section>`
        : ''
    }

    ${aiOn ? aiSection(aiRec, proposals) : ''}
    ${exp ? `<section class="card stack"><h2>Experiment</h2><p>${esc(exp.action)}</p><p class="muted small">Runs to ${esc(prettyDate(exp.end))}. <a href="#/progress">Record the result in Progress</a> when it ends.</p></section>` : ''}
    ${ready.length ? `<section class="card stack"><h2>Ideas ready to look at</h2><p class="muted small">${ready.map((i) => esc(i.summary)).join(' · ')}</p><a class="btn-mini" href="#/ventures">Decide in Build</a></section>` : ''}

    <form class="card stack" id="weekly" autocomplete="off" aria-label="Review">
      <h2>Your review</h2>
      <label class="stack" style="gap:4px"><span class="stat-label">What moved forward?</span>
        <textarea class="field" name="moved" rows="2" maxlength="400">${esc(saved?.moved ?? outs.map((o) => o.summary).filter(Boolean).join('; '))}</textarea></label>
      <label class="stack" style="gap:4px"><span class="stat-label">What got in the way most?</span>
        <select class="field" name="obstacle">${OBSTACLES.map(([v, l]) => `<option value="${v}"${(saved?.obstacle ?? '') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="stack" style="gap:4px"><span class="stat-label">One change for next week</span>
        <input class="field" name="change" maxlength="200" value="${esc(saved?.change ?? '')}" placeholder="Small and specific, e.g. Build before opening any feed"></label>
      ${
        venture
          ? `<label class="stack" style="gap:4px"><span class="stat-label">Next week’s ${esc(venture.name)} objective</span>
              <input class="field" name="objective" maxlength="160" value="${esc(nextObjective?.text ?? saved?.objective ?? '')}" placeholder="One outcome you could show by Sunday"></label>`
          : ''
      }
      <button class="btn block" type="submit">${done ? 'Save changes' : complete ? 'Complete review' : 'Save draft'}</button>
      ${!complete && !done ? '<p class="muted small">You can complete the review once the week has ended.</p>' : ''}
    </form>`;

  el.querySelector('#weekly').addEventListener('submit', async (e) => {
    e.preventDefault();
    const x = new FormData(e.target);
    const values = { moved: x.get('moved').trim(), obstacle: x.get('obstacle'), change: x.get('change').trim() };
    const objective = (x.get('objective') ?? '').trim();
    if (objective) {
      values.objective = objective;
      if (objective !== (nextObjective?.text ?? '')) await setObjective({ ...(nextObjective ?? {}), text: objective, venture_id: venture?.id ?? null }, addDays(monday, 7));
    }
    await saveReview(monday, values, { complete });
    toast(complete && !done ? 'Review complete' : 'Saved');
    rerender();
  });
  el.querySelector('#ai-ask')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Asking…';
    try {
      await aiReview(monday, snapshot, bounds);
      aiError = null;
    } catch (err) {
      aiError = err.message;
    }
    rerender();
  });
  el.querySelectorAll('[data-proposal]').forEach((b) =>
    b.addEventListener('click', async () => {
      const p = proposals.find((x) => x.id === b.dataset.proposal);
      if (b.dataset.decision === 'rejected') {
        await decideProposal(p, 'rejected');
        return rerender();
      }
      // Re-check against the current settings at the moment of applying (proposals go stale).
      if (!proposalAllowed(p, bounds)) {
        await decideProposal(p, 'expired');
        toast('That suggestion is out of date, so it wasn’t applied');
        return rerender();
      }
      if (p.type === 'workload') {
        const [cls, m] = p.field.split('.');
        const targets = JSON.parse(JSON.stringify(settings.targets));
        if (m === 'spanish') for (const c of ['free', 'ordinary', 'late_short']) targets[c].spanish = p.new_value;
        else targets[cls].build = p.new_value;
        await setMissionSettings({ targets, level: 'custom' });
        if (m === 'build') await recordApproval({ cls, from: p.old_value, to: p.new_value });
      } else if (p.type === 'next_action' && typeof p.new_value === 'string') await setActiveVenture({ next_action: p.new_value.slice(0, 160), next_action_at: new Date().toISOString() });
      else if (p.type === 'weekly_objective' && typeof p.new_value === 'string') await setObjective({ text: p.new_value.slice(0, 160), venture_id: venture?.id ?? null }, addDays(monday, 7));
      await decideProposal(p, 'approved');
      toast('Applied from tomorrow’s plan');
      rerender();
    })
  );
  el.querySelectorAll('[data-accept]').forEach((b) =>
    b.addEventListener('click', async () => {
      const o = proposal.options[Number(b.dataset.accept)];
      if (o.kind === 'increase' && !el.querySelector('#feasible')?.checked) {
        toast('Tick the box if next week has room for it');
        return;
      }
      const targets = applyProposal(settings.targets, o, { ...PROPOSAL_CAPS, ...(settings.caps ?? {}) });
      await setMissionSettings({ targets, level: 'custom' });
      if (o.mission === 'build') {
        for (const cls of ['free', 'ordinary']) if (targets[cls].build !== settings.targets[cls].build) await recordApproval({ cls, from: settings.targets[cls].build, to: targets[cls].build });
      }
      await saveReview(monday, { workload: { accepted: o.label, at: new Date().toISOString() } });
      toast('Applies from tomorrow’s plan');
      rerender();
    })
  );
}

/** The optional AI review: statistics above stay first; this sits after rank and workload. */
function aiSection(rec, proposals) {
  if (!rec)
    return `<section class="card stack ai-review"><h2>AI review (optional)</h2>
      <p class="muted small">Sends this week’s totals, the obstacle you picked and your last experiment (no money, no names) for a second opinion. One request; the same week isn’t charged twice.</p>
      ${aiError ? `<p class="warn small">${esc(aiError)}</p>` : ''}
      <button type="button" class="btn secondary block" id="ai-ask">Ask for a review</button></section>`;
  const r = rec.review;
  const label = { workload: 'Workload', next_action: 'Next action', weekly_objective: 'Objective', attention_stage: 'Attention', experiment: 'Experiment', idea_review: 'Idea review', resource: 'Resource' };
  return `<section class="card stack ai-review"><h2>AI review</h2>
    <p>${esc(r.summary)}</p>
    ${r.observations.length ? `<ul class="obs">${r.observations.map((o) => `<li>${esc(o.note)} <span class="muted small">(${esc(o.metric)}: ${esc(String(o.value))})</span></li>`).join('')}</ul>` : ''}
    ${r.bottleneck ? `<p><b>Bottleneck:</b> ${esc(r.bottleneck)}</p>` : ''}
    ${r.counterargument ? `<p class="muted small"><b>The case against your current approach:</b> ${esc(r.counterargument)}</p>` : ''}
    ${r.recommendations.map((x) => `<p>• ${esc(x.text)} <span class="muted small">${esc(x.rationale)}</span></p>`).join('')}
    ${r.experiment ? `<p class="muted small">Suggested experiment (${r.experiment.days} days): ${esc(r.experiment.action)}. Start it in Progress if you want it.</p>` : ''}
    ${proposals.map((p) => `<div class="card stack proposal"><p><b>${esc(label[p.type] ?? p.type)}:</b> ${esc(String(p.old_value ?? '–'))} → ${esc(String(p.new_value ?? '–'))}</p><p class="muted small">${esc(p.reason)}</p>
      <div class="grid2"><button type="button" class="btn secondary" data-proposal="${esc(p.id)}" data-decision="approved">Apply</button><button type="button" class="btn secondary" data-proposal="${esc(p.id)}" data-decision="rejected">No thanks</button></div></div>`).join('')}
    ${r.uncertainty ? `<p class="muted small">Uncertain: ${esc(r.uncertainty)}</p>` : ''}
    <p class="muted small">${esc(rec.model)} · ${esc(rec.policy_version)}${rec.dropped ? ` · ${rec.dropped} unsupported claim${rec.dropped === 1 ? '' : 's'} removed by checks` : ''}. Declining anything changes nothing about XP or rank.</p>
  </section>`;
}
