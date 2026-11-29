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
