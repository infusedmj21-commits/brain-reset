// Today (spec §8.4): the two missions, today's capacity, and one tap to start. No dashboard,
// no backlog, no red failure states. Recovery replaces the extras when it's needed.
import { listShifts } from '../data/money.js';
import { MOTIVATION, changePlan, ensurePlan, getActiveVenture, getMotivation, missionMinutes, setMotivation } from '../data/missions.js';
import { openSession } from '../data/sessions.js';
import { shiftsToConfirm } from '../data/tasks.js';
import { DAY_CLASSES } from '../logic/capacity.js';
import { prettyDate, today } from '../logic/dates.js';
import { isScheduled, missionStatus, modeLabel } from '../logic/plan.js';
import { confirmAction, esc, toast } from '../ui.js';
import { progressLine } from './progress-line.js';

let dismissedRecovery = null; // date the Recovery panel was dismissed on (this device, this session)

export async function renderMissions(el, rerender) {
  const date = today();
  const { plan, day, recovery } = await ensurePlan(date);
  const [mins, venture, motivation, openBuild, openSpanish, shifts] = await Promise.all([
    missionMinutes(),
    getActiveVenture(),
    getMotivation(date),
    openSession('build'),
    openSession('spanish'),
    listShifts()
  ]);
  const done = { build: mins.build[date] ?? 0, spanish: mins.spanish[date] ?? 0 };
  const status = { build: missionStatus(plan, 'build', done.build), spanish: missionStatus(plan, 'spanish', done.spanish) };
  const scheduledCount = ['build', 'spanish'].filter((m) => isScheduled(plan, m)).length;
  const metCount = ['build', 'spanish'].filter((m) => status[m] === 'met').length;
  const toConfirm = shiftsToConfirm(shifts, date).length;
  const showRecovery = recovery.stage && plan.mode !== 'recovery' && !plan.reduced && dismissedRecovery !== date && !plan.work_started;

  const chip = `${esc(modeLabel(plan.mode, plan.reduced))}${day.leaveBy ? ` · leave by ${esc(day.leaveBy)}` : ''}`;
  const capacity = `
    <details class="capacity">
      <summary><span class="cap-chip">${chip}</span><span class="muted small">Change</span></summary>
      <div class="cap-body">
        <p class="muted small">${esc(day.reason)}${day.backBy ? ` · back about ${esc(day.backBy)}` : ''}${day.protect ? '. Keep two hours free either side of a long shift where you can.' : ''}</p>
        ${day.flags?.includes('overlap') ? '<p class="warn small">Two shifts overlap. Check the times in Money.</p>' : ''}
        <div class="cap-modes">
          ${['free', 'ordinary', 'late_short', 'reduced', 'recovery', 'long', 'rest']
            .map((m) => `<button type="button" class="chip" data-mode="${m}" aria-pressed="${(m === 'reduced' && plan.reduced) || (!plan.reduced && plan.mode === m)}">${esc(m === 'reduced' ? 'Lighter plan' : DAY_CLASSES[m].label)}</button>`)
            .join('')}
        </div>
        ${plan.exemption ? `<p class="muted small">Marked ${esc(plan.exemption.kind)}${plan.exemption.reason ? `: ${esc(plan.exemption.reason)}` : ''}. Today doesn’t count for or against anything.</p>` : ''}
      </div>
    </details>`;

  const missionCard = (m) => {
    const isB = m === 'build';
    const target = plan.effective_targets?.[m];
    const scheduled = isScheduled(plan, m);
    const st = status[m];
    const minutes = done[m];
    const open = isB ? openBuild : openSpanish;
    const tiny = plan.optional?.[m];
    const label = isB ? 'Build' : 'Spanish';
    const action = isB
      ? venture.next_action
        ? `<p class="m-action">${esc(venture.next_action)}</p>`
        : `<form class="next-form" data-next><input class="field" name="next" maxlength="160" placeholder="Next action: a verb and an object" aria-label="Next Build action"></form>`
      : `<p class="m-action">${st === 'met' ? 'Done for today.' : 'Reviews first, then a few minutes of speaking or listening.'}</p>`;
    let button;
    if (open) button = `<a class="btn block" href="#/${isB ? 'focus' : 'spanish'}">${open.status === 'paused' ? 'Resume' : 'Back to'} ${isB ? 'focus' : 'Spanish'}</a>`;
    else if (st === 'met') button = `<a class="btn secondary block" href="${isB ? '#/focus/new' : '#/spanish/session'}">Continue if you want</a>`;
    else if (scheduled) button = `<a class="btn block" href="${isB ? `#/focus/new/${target}` : `#/spanish/session/${target}`}">Start ${isB ? 'focus' : 'Spanish'}: ${Math.max(1, target - minutes)} min</a>`;
    else if (tiny) button = `<a class="btn secondary block" href="${isB ? `#/focus/new/${tiny}` : `#/spanish/session/${tiny}`}">Optional: ${tiny} min</a>`;
    else button = '';
    return `<section class="mission-card ${isB ? 'm-build' : 'm-spanish'} st-${st}" aria-label="${label} mission">
      <div class="m-head"><span class="m-name">${label}</span><span class="m-count num">${scheduled ? `${minutes}/${target}m` : minutes ? `${minutes}m` : 'Not scheduled'}</span></div>
      ${scheduled && !isB ? '' : ''}
      ${!scheduled && !minutes ? `<p class="muted small">${plan.mode === 'rest' ? 'Rest day. Rest is part of the plan.' : 'Not scheduled today. Rest is legitimate; anything you do is a bonus.'}</p>` : action}
      ${scheduled ? `<div class="m-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${target}" aria-valuenow="${Math.min(minutes, target)}" aria-label="${label} minutes"><i style="width:${Math.min(100, (minutes / target) * 100)}%"></i></div>` : ''}
      ${button}
    </section>`;
  };

  el.innerHTML = `
    <header class="today-head">
      <div><div class="eyebrow">${esc(prettyDate(date))}</div><h1 class="page-title">Today</h1></div>
      <a class="btn-mini" href="#/settings" aria-label="Settings">Settings</a>
    </header>
    ${capacity}
    ${
      showRecovery
        ? `<section class="recovery card" aria-label="Welcome back">
            <h2>Welcome back</h2>
            <p class="muted">${esc(recovery.reason)}. No catch-up, nothing to fill in. Start small and the plan grows back.</p>
            <div class="rec-actions">
              <button type="button" class="btn" data-recovery="${recovery.stage}">${recovery.stage === 'reduced' ? 'Use the lighter plan' : 'Use the recovery plan: 10 min Build, 5 min Spanish'}</button>
              <button type="button" class="btn secondary" id="rec-dismiss">Keep today’s plan</button>
            </div>
          </section>`
        : ''
    }
    <div class="mission-head"><h2>Today’s missions</h2><span class="muted small">${scheduledCount ? `${metCount} of ${scheduledCount} done` : 'Nothing scheduled'}</span></div>
    <div class="missions">${missionCard('build')}${missionCard('spanish')}</div>
    ${
      motivation == null && !plan.work_started
        ? `<section class="motivation" aria-label="Motivation, optional">
            <span class="muted small">Motivation right now? Optional.</span>
            <div class="mot-row">${MOTIVATION.map((t, i) => `<button type="button" class="chip" data-mot="${i + 1}">${esc(t)}</button>`).join('')}</div>
          </section>`
        : ''
    }
    ${await progressLine()}
    ${toConfirm ? `<a class="life-line" href="#/tasks">Life: ${toConfirm} shift${toConfirm === 1 ? '' : 's'} to confirm <span aria-hidden="true">›</span></a>` : ''}`;

  el.querySelectorAll('[data-mode]').forEach((b) =>
    b.addEventListener('click', async () => {
      const mode = b.dataset.mode;
      const exempt = mode === 'rest' || mode === 'long';
      if (exempt && plan.work_started && !confirmAction(`Mark today as ${mode === 'rest' ? 'a rest day' : 'a long-shift day'}? It won’t count for or against your rank.`)) return;
      const reason = exempt ? (mode === 'rest' ? 'Planned rest' : 'Long or constrained day') : 'Changed on Today';
      await changePlan(date, { mode, reason, ...(exempt ? { exemption: mode === 'rest' ? 'rest' : 'constrained' } : {}) });
      toast(`Today: ${mode === 'reduced' ? 'lighter plan' : DAY_CLASSES[mode].label.toLowerCase()}`);
      rerender();
    })
  );
  el.querySelector('[data-recovery]')?.addEventListener('click', async (e) => {
    await changePlan(date, { mode: e.target.dataset.recovery, reason: 'Recovery after a gap' });
    rerender();
  });
  el.querySelector('#rec-dismiss')?.addEventListener('click', () => {
    dismissedRecovery = date;
    rerender();
  });
  el.querySelectorAll('[data-mot]').forEach((b) =>
    b.addEventListener('click', async () => {
      await setMotivation(date, Number(b.dataset.mot));
      rerender();
    })
  );
  el.querySelector('[data-next]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = new FormData(e.target).get('next')?.toString().trim();
    if (!text) return;
    const { setActiveVenture } = await import('../data/missions.js');
    await setActiveVenture({ next_action: text, next_action_at: new Date().toISOString() });
    rerender();
  });
}
