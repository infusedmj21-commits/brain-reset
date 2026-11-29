// Spanish (spec §10): today's session first, then speaking/listening, then the card tools.
// The session wraps the existing FSRS study without changing it: time is the session's own,
// reviews are counted from fc_reviews inside its window, and speaking/listening is logged
// separately so recognition practice can't pass for conversation.
import { live } from '../db.js';
import { ensurePlan, missionMinutes } from '../data/missions.js';
import { begin, cancel, finish, logManual, openSession, pause, resume } from '../data/sessions.js';
import { oralSubgoal } from '../logic/cards.js';
import { addDays, today } from '../logic/dates.js';
import { isScheduled, modeLabel } from '../logic/plan.js';
import { activeSeconds } from '../logic/sessions.js';
import { confirmAction, esc, ticker, toast } from '../ui.js';
import { renderCards } from './cards.js';

const clock = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
const ORAL_IDEAS = [
  'Shadow a short Spanish clip out loud, sentence by sentence',
  'Describe your day out loud in Spanish for two minutes',
  'Say today’s new words in a sentence each',
  'Listen to a Spain-Spanish podcast or video and repeat what you catch'
];
let finishing = false;

export async function renderSpanish(el, rerender, ctx) {
  const [sub, arg] = ctx.params;
  if (sub === 'session') return renderSession(el, rerender, ctx, Number(arg) || null);
  const date = today();
  const [{ plan }, mins, open, study] = await Promise.all([ensurePlan(date), missionMinutes(), openSession('spanish'), live('study_sessions')]);
  const target = plan.effective_targets?.spanish ?? null;
  const scheduled = isScheduled(plan, 'spanish');
  const done = mins.spanish[date] ?? 0;
  const oral = oralSubgoal(target);
  const week = Array.from({ length: 7 }, (_, i) => addDays(date, -i));
  const oralRows = study.filter((s) => s.status === 'finished' && week.includes(s.date) && ((s.oral_seconds ?? 0) > 0 || ['speaking', 'listening'].includes(s.practice)));
  const oralMin = oralRows.reduce((t, s) => t + Math.floor((s.oral_seconds ?? s.active_seconds ?? 0) / 60), 0);
  const oralDays = new Set(oralRows.map((s) => s.date)).size;
  const startMin = scheduled ? Math.max(1, target - done) : plan.optional?.spanish ?? 5;

  el.innerHTML = `
    <div class="eyebrow">${esc(modeLabel(plan.mode, plan.reduced))}</div>
    <h1 class="page-title">Spanish</h1>
    <section class="mission-card m-spanish" aria-label="Today’s Spanish">
      <div class="m-head"><span class="m-name">Today’s Spanish</span><span class="m-count num">${scheduled ? `${done}/${target}m` : done ? `${done}m` : 'Not scheduled'}</span></div>
      <p class="muted small">${scheduled ? (oral ? `About ${target - oral} min of cards, then ${oral} min speaking or listening.` : 'Cards or speaking: either counts.') : 'Optional today. A few minutes keeps it warm.'}</p>
      ${open ? `<a class="btn block" href="#/spanish/session">${open.status === 'paused' ? 'Resume' : 'Back to'} the session</a>` : `<a class="btn block" href="#/spanish/session/${startMin}">${done && scheduled && done >= target ? 'Continue if you want' : `Start Spanish: ${startMin} min`}</a>`}
    </section>
    <section class="card stack sp-oral" aria-label="Speak and listen">
      <div class="row-between"><h2>Speak & listen</h2><span class="muted small">${oralDays} day${oralDays === 1 ? '' : 's'} · ${oralMin} min this week</span></div>
      <form class="stack" id="oral-form" autocomplete="off">
        <div class="seg" role="radiogroup" aria-label="Kind"><label><input type="radio" name="practice" value="speaking" checked> Speaking</label><label><input type="radio" name="practice" value="listening"> Listening</label></div>
        <div class="grid2"><input class="field" type="number" name="minutes" min="1" max="240" required placeholder="Minutes" aria-label="Minutes"><input class="field" name="note" maxlength="120" placeholder="What (optional)" aria-label="What you practised"></div>
        <button class="btn secondary block" type="submit">Log it</button>
        <p class="muted small">Tutor, conversation, shadowing or an outside course all count if you actually did it.</p>
      </form>
    </section>
    <div class="sec"><h2>Cards</h2></div>
    <div id="es-cards"></div>`;

  el.querySelector('#oral-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const minutes = Number(f.get('minutes'));
    await logManual('spanish', { date, minutes, deck: 'es', practice: f.get('practice'), note: f.get('note').toString().trim() || null, oral_seconds: minutes * 60 });
    toast(`${minutes} min of ${f.get('practice')} logged`);
    rerender();
  });
  // The existing deck tools, scoped to Spanish (study, browse, practise, placement, forecast).
  await renderCards(el.querySelector('#es-cards'), rerender, { params: [], only: 'es', embedded: true });
}

async function renderSession(el, rerender, ctx, startMinutes) {
  let s = await openSession('spanish');
  if (!s && startMinutes) {
    s = await begin('spanish', { deck: 'es', practice: 'mixed', target_minutes: startMinutes });
    history.replaceState(null, '', '#/spanish/session');
  }
  if (!s) {
    location.hash = '#/spanish';
    return;
  }
  const target = s.target_minutes ?? 10;
  const oral = oralSubgoal(target);
  const idea = ORAL_IDEAS[new Date().getDate() % ORAL_IDEAS.length];
  el.innerHTML = `
    <div class="focus-wrap">
      <div class="eyebrow">${s.status === 'paused' ? 'Paused' : 'Spanish session'}</div>
      <div class="focus-clock num" id="clock">${clock(activeSeconds(s))}</div>
      <div class="muted small">of ${target} min</div>
      ${
        finishing
          ? await finishForm(s)
          : `<div class="card stack sp-steps">
              <div class="row-between"><span><b>1. Cards</b><span class="muted small"> · reviews first</span></span><a class="btn-mini" href="#/cards/study/es">Study</a></div>
              ${oral ? `<div><b>2. Speak or listen</b><span class="muted small"> · about ${oral} min</span><p class="muted small" style="margin:4px 0 0">${esc(idea)}</p></div>` : ''}
            </div>
            <div class="focus-actions">
              ${s.status === 'paused' ? '<button class="btn" type="button" id="resume">Resume</button>' : '<button class="btn secondary" type="button" id="pause">Pause</button>'}
              <button class="btn" type="button" id="finish">Finish</button>
            </div>
            <button class="link-btn muted small" type="button" id="cancel">Cancel without counting</button>`
      }
    </div>`;
  ticker(() => {
    const c = el.querySelector('#clock');
    if (c) c.textContent = clock(activeSeconds(s));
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
    if (!confirmAction('Cancel this session? Its time won’t count. Card answers you gave stay saved.')) return;
    await cancel(s);
    location.hash = '#/spanish';
  });
  el.querySelector('#finish-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const total = Number(f.get('minutes'));
    const oralMin = Math.min(total, Number(f.get('oral')) || 0);
    const reviews = Number(e.target.dataset.reviews) || 0;
    await finish(s, { confirmedMinutes: total, oral_seconds: oralMin * 60, reviews_done: reviews, note: f.get('note').toString().trim() || null });
    finishing = false;
    toast(`Spanish: ${total} min${reviews ? ` · ${reviews} cards` : ''}${oralMin ? ` · ${oralMin} min speaking/listening` : ''}`);
    location.hash = '#/home';
  });
  el.querySelector('#back')?.addEventListener('click', () => {
    finishing = false;
    rerender();
  });
}

async function finishForm(s) {
  const measured = Math.floor(activeSeconds(s) / 60);
  const from = s.started_at;
  const reviews = (await live('fc_reviews')).filter((r) => r.deck === 'es' && r.at >= from).length;
  return `<form class="card stack finish-form" id="finish-form" data-reviews="${reviews}" autocomplete="off">
    <p class="muted small">${reviews} card answer${reviews === 1 ? '' : 's'} in this session.</p>
    <label class="stack" style="gap:4px"><span class="stat-label">Minutes you studied</span>
      <input class="field" type="number" name="minutes" min="0" max="${Math.max(measured, 1)}" value="${measured}" required>
      <span class="muted small">Measured ${measured} min. You can lower it, not raise it.</span></label>
    <label class="stack" style="gap:4px"><span class="stat-label">Of those, speaking or listening</span>
      <input class="field" type="number" name="oral" min="0" max="${Math.max(measured, 1)}" value="0"></label>
    <input class="field" name="note" maxlength="120" placeholder="What you practised (optional)">
    <button class="btn block" type="submit">Save session</button>
    <button class="btn secondary block" type="button" id="back">Back</button>
  </form>`;
}
