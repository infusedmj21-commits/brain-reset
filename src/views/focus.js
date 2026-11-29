// Focus session (spec §9.3). A calm timer around one action. Time comes from timestamps, so
// backgrounding the phone is fine. Nothing completes on its own when a preset is reached.
import { getActiveVenture, setActiveVenture } from '../data/missions.js';
import { begin, cancel, finish, logManual, openSession, pause, resume } from '../data/sessions.js';
import { today } from '../logic/dates.js';
import { ACTIVITY_TYPES, CONFIRM_AFTER_MIN, PRESETS, activeSeconds, openStretchMinutes } from '../logic/sessions.js';
import { confirmAction, esc, ticker, toast } from '../ui.js';

const clock = (sec) => {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

let finishing = false; // the inline finish form is open
let lastFinished = null; // for the short confirmation after finishing

export async function renderFocus(el, rerender, ctx) {
  const [sub, presetArg] = ctx.params;
  const open = await openSession('build');
  if (open) return renderRunning(el, rerender, ctx, open);
  if (lastFinished && sub !== 'new') return renderDone(el);
  return renderStart(el, rerender, Number(presetArg) || null);
}

async function renderStart(el, rerender, preset) {
  const venture = await getActiveVenture();
  const chosen = preset && PRESETS.includes(preset) ? preset : preset || 25;
  el.innerHTML = `
    <a class="back" href="#/home">← Today</a>
    <h1 class="page-title">Focus</h1>
    <form class="card stack focus-start" id="focus-start" autocomplete="off">
      <label class="stack" style="gap:4px"><span class="stat-label">What are you working on?</span>
        <input class="field" name="action" maxlength="160" required value="${esc(venture.next_action ?? '')}" placeholder="A verb and an object, e.g. Fix the tutorial trigger"></label>
      <div class="stack" style="gap:6px"><span class="stat-label">Plan for</span>
        <div class="preset-row">${[...new Set([...PRESETS, chosen])].sort((a, b) => a - b)
          .map((p) => `<button type="button" class="chip" data-preset="${p}" aria-pressed="${p === chosen}">${p} min</button>`)
          .join('')}</div>
      </div>
      <label class="check-row"><input type="checkbox" name="resistance"> <span>I’ve been putting this off</span></label>
      <button class="btn block" type="submit">Start ${chosen} min</button>
      <p class="muted small">The timer is a guide: stop early or keep going. Only time you confirm counts.</p>
    </form>
    <details class="card manual-log">
      <summary>Log work done away from the timer</summary>
      <form class="stack" id="manual-form" autocomplete="off" style="margin-top:10px">
        <input class="field" name="action" maxlength="160" required placeholder="What you did">
        <div class="grid2">
          <label class="stack" style="gap:4px"><span class="stat-label">Date</span><input class="field" type="date" name="date" value="${today()}" required></label>
          <label class="stack" style="gap:4px"><span class="stat-label">Minutes</span><input class="field" type="number" name="minutes" min="1" max="600" required></label>
        </div>
        <select class="field" name="type" aria-label="Kind of work">${Object.entries(ACTIVITY_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
        <p class="muted small">If this overlaps a timed session the same day, the overlap only counts once.</p>
        <button class="btn secondary block" type="submit">Save</button>
      </form>
    </details>`;
  let minutes = chosen;
  const form = el.querySelector('#focus-start');
  el.querySelectorAll('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => {
      minutes = Number(b.dataset.preset);
      el.querySelectorAll('[data-preset]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      form.querySelector('button[type=submit]').textContent = `Start ${minutes} min`;
    })
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const action = f.get('action').toString().trim();
    await setActiveVenture({ next_action: action });
    await begin('build', { action, preset_minutes: minutes, resistance: f.get('resistance') === 'on', venture_id: venture.venture_id ?? null, task_id: venture.task_id ?? null });
    finishing = false;
    rerender();
  });
  el.querySelector('#manual-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await logManual('build', { date: f.get('date'), minutes: Number(f.get('minutes')), action: f.get('action').toString().trim(), activity_type: f.get('type'), venture_id: venture.venture_id ?? null });
    toast('Logged');
    location.hash = '#/home';
  });
}

function renderRunning(el, rerender, ctx, s) {
  const preset = s.preset_minutes ?? 25;
  const stretch = openStretchMinutes(s);
  const longGap = stretch > CONFIRM_AFTER_MIN;
  el.innerHTML = `
    <div class="focus-wrap">
      <div class="eyebrow">${s.resistance ? 'Against resistance · ' : ''}${s.status === 'paused' ? 'Paused' : 'Focus'}</div>
      <h1 class="focus-action">${esc(s.action ?? 'Focus')}</h1>
      <div class="focus-clock num" id="clock" aria-live="off">${clock(activeSeconds(s))}</div>
      <div class="muted small" id="clock-sub">of ${preset} min planned</div>
      <div class="sr-only" aria-live="polite" id="clock-announce"></div>
      ${longGap ? `<div class="card warn-card"><p>This has been running for ${Math.round(stretch / 60)}h without a pause. When you finish, enter the minutes you actually worked.</p></div>` : ''}
      ${
        finishing
          ? finishForm(s)
          : `<div class="focus-actions">
              ${s.status === 'paused' ? '<button class="btn" type="button" id="resume">Resume</button>' : '<button class="btn secondary" type="button" id="pause">Pause</button>'}
              <button class="btn" type="button" id="finish">Finish</button>
            </div>
            <button class="link-btn muted small" type="button" id="cancel">Cancel without counting</button>`
      }
    </div>`;
  let announced = false;
  ticker(() => {
    const sec = activeSeconds(s);
    const c = el.querySelector('#clock');
    if (c) c.textContent = clock(sec);
    if (!announced && sec >= preset * 60) {
      announced = true;
      const sub = el.querySelector('#clock-sub');
      if (sub) sub.textContent = `${preset} min reached. Keep going or finish.`;
      const a = el.querySelector('#clock-announce');
      if (a) a.textContent = `${preset} minutes reached`;
    }
  }, ctx);
  el.querySelector('#pause')?.addEventListener('click', async () => {
    await pause(s);
    rerender();
  });
  el.querySelector('#resume')?.addEventListener('click', async () => {
    await resume(s);
    rerender();
  });
  el.querySelector('#finish')?.addEventListener('click', () => {
    finishing = true;
    rerender();
  });
  el.querySelector('#cancel')?.addEventListener('click', async () => {
    if (!confirmAction('Cancel this session? Its time won’t count.')) return;
    await cancel(s);
    finishing = false;
    location.hash = '#/home';
  });
  const form = el.querySelector('#finish-form');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(form);
      const minutes = Number(f.get('minutes'));
      const done = await finish(s, {
        confirmedMinutes: minutes,
        activity_type: f.get('type'),
        result: f.get('result')?.toString().trim(),
        next_action: f.get('next')?.toString().trim()
      });
      finishing = false;
      lastFinished = done;
      if (location.hash === '#/focus') rerender();
      else location.hash = '#/focus';
    });
    el.querySelector('#back-to-timer').addEventListener('click', () => {
      finishing = false;
      rerender();
    });
  }
}

function finishForm(s) {
  const measured = Math.floor(activeSeconds(s) / 60);
  const stretch = openStretchMinutes(s);
  const suggested = stretch > CONFIRM_AFTER_MIN ? Math.min(measured, s.preset_minutes ?? 25) : measured;
  return `<form class="card stack finish-form" id="finish-form" autocomplete="off">
    <label class="stack" style="gap:4px"><span class="stat-label">Minutes you actually worked</span>
      <input class="field" type="number" name="minutes" min="0" max="${Math.max(measured, 1)}" value="${suggested}" required>
      <span class="muted small">Measured ${measured} min. You can lower it, not raise it.</span></label>
    <label class="stack" style="gap:4px"><span class="stat-label">Kind of work</span>
      <select class="field" name="type">${Object.entries(ACTIVITY_TYPES).map(([k, v]) => `<option value="${k}" ${k === (s.activity_type ?? 'build_ship') ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
    <label class="stack" style="gap:4px"><span class="stat-label">What changed? <span class="muted">(optional)</span></span>
      <input class="field" name="result" maxlength="200" placeholder="e.g. Trigger reproduced; cause found"></label>
    <label class="stack" style="gap:4px"><span class="stat-label">First action next time</span>
      <input class="field" name="next" maxlength="160" placeholder="So the next session starts in one tap"></label>
    <button class="btn block" type="submit">Save session</button>
    <button class="btn secondary block" type="button" id="back-to-timer">Back to the timer</button>
  </form>`;
}

function renderDone(el) {
  const s = lastFinished;
  lastFinished = null;
  const m = Math.floor((s.active_seconds ?? 0) / 60);
  el.innerHTML = `
    <div class="focus-wrap">
      <div class="card stack done-card" role="status">
        <h2 style="margin:0">${m} min saved</h2>
        ${s.result ? `<p>${esc(s.result)}</p>` : ''}
        ${s.next_action ? `<p class="muted small">Next time: ${esc(s.next_action)}</p>` : '<p class="muted small">No next action saved. You can add one on Today.</p>'}
        <a class="btn block" href="#/home">Back to Today</a>
      </div>
    </div>`;
}
