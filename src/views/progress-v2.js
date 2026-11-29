// Progress (spec §4, §11.1.2): rank and its exact next criteria, levels, the season, attention,
// the one active experiment, achievements. Statistics come first; nothing here is a daily task.
import { getAttentionSetting, listAttention, listExperiments, progressPicture, saveAttentionWeek, saveExperiment, setAttentionSetting } from '../data/progress.js';
import { addDays, prettyDate, today, weekStart } from '../logic/dates.js';
import { ATTENTION_STAGES, SKILLS, SUPPORTING, attentionAverage, attentionEligible, missionWeek, seasonProgress } from '../logic/progression.js';
import { esc, toast } from '../ui.js';
import { criteriaList, emblem, frac, levelBar, pct } from './progress-parts.js';

let period = 7;

export async function renderProgressV2(el, rerender) {
  const date = today();
  const [pic, attention, att, experiments] = await Promise.all([progressPicture(date), listAttention(), getAttentionSetting(), listExperiments()]);
  const { facts: f, rank, season, achievements } = pic;
  const since = period === 0 ? '0000-00-00' : addDays(date, -(period - 1));
  const sumIn = (obj) => Object.entries(obj).filter(([d]) => d >= since && d <= date).reduce((t, [, m]) => t + m, 0);
  const outs = f.outcomes.filter((o) => !o.deleted && !o.duplicate_of && o.date >= since);
  const thisWeek = { b: missionWeek('build', weekStart(date), { plans: f.plans, minutes: f.buildMin, explicit: f.explicit, until: date }), s: missionWeek('spanish', weekStart(date), { plans: f.plans, minutes: f.spanishMin, explicit: f.explicit, until: date }) };
  const last = rank.history[rank.history.length - 1];
  const sp = season ? seasonProgress(season, f) : [];
  const target = ATTENTION_STAGES[att.stage ?? 0];
  const recentAtt = [...attention].sort((a, b) => b.week_start.localeCompare(a.week_start)).slice(0, 4);
  const elig = attentionEligible(attention, target);
  const active = experiments.find((x) => x.status === 'active');
  const supportXp = SUPPORTING.reduce((t, k) => t + f.xp.totals[k], 0);

  const missionRow = (label, w) => `<tr><th scope="row">${label}</th><td class="num">${w.scheduled}</td><td class="num">${w.known}</td><td class="num">${w.met}</td><td class="num">${pct(w.coverage)}</td></tr>`;

  el.innerHTML = `
    <h1 class="page-title">Progress</h1>
    ${!f.activation ? '<p class="muted">Progress starts counting from the first day you open the new Today screen.</p>' : `<p class="muted small">Counting since ${esc(prettyDate(f.activation))}. Earlier history is under History.</p>`}

    <section class="card rank-card" aria-label="Rank">
      <div class="rank-top">${emblem(rank.current, 56)}
        <div><div class="eyebrow">Rank</div><div class="rank-name">${esc(rank.current)}</div>
          <div class="muted small">${rank.best !== rank.current ? `Best: ${esc(rank.best)} · ` : ''}Assessed each completed week. No decay.</div></div></div>
      ${rank.inactive ? '<p class="muted small">Inactive / insufficient evidence for the last two weeks. Nothing is lost.</p>' : ''}
      ${
        rank.next
          ? `<div class="stack" style="gap:6px"><span class="stat-label">Next: ${esc(rank.next.tier)}</span>${criteriaList(rank.next.criteria)}
             ${last ? `<p class="muted small">Last week: Build ${pct(last.build.attainment)}, Spanish ${pct(last.spanish.attainment)} of scheduled days met (${last.build.unknown + last.spanish.unknown} unknown).</p>` : ''}</div>`
          : '<p class="muted">Highest tier reached.</p>'
      }
      <a class="btn secondary block" href="#/weekly">Weekly review</a>
    </section>

    <div class="period" role="tablist" aria-label="Period">${[[7, '7 days'], [28, '28 days'], [0, 'Lifetime']]
      .map(([p, l]) => `<button type="button" role="tab" class="filter${period === p ? ' on' : ''}" aria-selected="${period === p}" data-period="${p}">${l}</button>`)
      .join('')}</div>
    <div class="tiles three">
      <div class="tile"><div class="stat-big num">${sumIn(f.buildMin)}</div><div class="stat-label">Build min</div></div>
      <div class="tile"><div class="stat-big num">${sumIn(f.spanishMin)}</div><div class="stat-label">Spanish min</div></div>
      <div class="tile"><div class="stat-big num">${outs.length}</div><div class="stat-label">Outcomes (${outs.filter((o) => o.type === 'evidence').length} evidence)</div></div>
    </div>

    <section class="card stack" aria-label="This week">
      <h2>This week so far</h2>
      <table class="mtable"><thead><tr><th></th><th>Scheduled</th><th>Known</th><th>Met</th><th>Coverage</th></tr></thead>
        <tbody>${missionRow('Build', thisWeek.b)}${missionRow('Spanish', thisWeek.s)}</tbody></table>
      <p class="muted small">Up to today. Known means met, partly done, or marked “didn’t happen”. Days with no record stay unknown, never a zero.</p>
    </section>

    <section class="card stack" aria-label="Levels">
      ${levelBar(f.xp.totals.total, 'Level')}
      ${['execution', 'spanish', 'discipline'].map((k) => levelBar(f.xp.totals[k], SKILLS[k])).join('')}
      <details><summary class="muted small">Supporting skills (${supportXp} XP, shared 30 a day)</summary>
        <div class="stack" style="margin-top:8px">${SUPPORTING.map((k) => levelBar(f.xp.totals[k], SKILLS[k])).join('')}</div></details>
    </section>

    ${
      season
        ? `<section class="card stack" aria-label="Season">
            <div class="row-between"><h2>Season ${String(season.index).padStart(2, '0')} · ${esc(season.theme)}</h2><span class="muted small">Day ${season.day}/28</span></div>
            <p class="muted small">Week ${season.week}: ${esc(season.weekName)}. Ends ${esc(prettyDate(season.end))}.</p>
            <ul class="crit">${sp.map((x) => `<li class="${x.have >= x.need ? 'ok' : ''}"><span aria-hidden="true">${x.have >= x.need ? '✓' : '○'}</span><span>${esc(x.label)}</span>${frac(x.have, x.need)}</li>`).join('')}</ul>
          </section>`
        : ''
    }

    <section class="card stack" aria-label="Attention" id="attention">
      <div class="row-between"><h2>Attention</h2><span class="muted small">Target ${target} min/day</span></div>
      <p class="muted small">Recreational feeds (TikTok, Reels, Shorts…), weekly average from Screen Time. Gaming with friends, rest and intentional research don’t count.</p>
      ${
        att.chosen_at
          ? ''
          : `<form class="row-between" id="att-start" style="gap:8px"><label class="stack" style="gap:4px;flex:1"><span class="stat-label">Start the ladder at</span>
              <select class="field" name="stage">${ATTENTION_STAGES.map((m, i) => `<option value="${i}"${i === (att.stage ?? 0) ? ' selected' : ''}>${m} min/day</option>`).join('')}</select></label>
              <button class="btn secondary" type="submit" style="align-self:flex-end">Set</button></form>`
      }
      ${recentAtt.length ? `<ul class="att-list">${recentAtt.map((w) => `<li><span>${esc(prettyDate(w.week_start))}</span><span class="num">${attentionAverage(w) == null ? '–' : `${Math.round(attentionAverage(w))} min/day`}</span><span class="muted small">${w.covered_days < 7 ? `partial (${w.covered_days} days)` : 'full week'}</span></li>`).join('')}</ul>` : ''}
      ${
        elig.eligible && ATTENTION_STAGES[(att.stage ?? 0) + 1]
          ? `<div class="card stack proposal"><p>Two full weeks under ${target} min/day, and it felt manageable. Move to ${ATTENTION_STAGES[att.stage + 1]} min/day?</p>
              <div class="grid2"><button type="button" class="btn" id="att-step">Yes, next stage</button><button type="button" class="btn secondary" id="att-hold">Hold here</button></div></div>`
          : `<p class="muted small">${esc(elig.why ?? '')}</p>`
      }
      <details><summary class="btn-mini" style="display:inline-flex">Log a week</summary>
        <form class="stack" id="att-form" autocomplete="off" style="margin-top:10px">
          <div class="grid2"><label class="stack" style="gap:4px"><span class="stat-label">Week starting</span><input class="field" type="date" name="week_start" value="${addDays(weekStart(date), -7)}" required></label>
            <label class="stack" style="gap:4px"><span class="stat-label">Days covered</span><input class="field" type="number" name="covered_days" min="1" max="7" value="7" required></label></div>
          <div class="grid2"><label class="stack" style="gap:4px"><span class="stat-label">TikTok min (week)</span><input class="field" type="number" name="tiktok" min="0" required></label>
            <label class="stack" style="gap:4px"><span class="stat-label">Other feeds min</span><input class="field" type="number" name="other" min="0" value="0"></label></div>
          <input class="field" name="source" maxlength="40" value="iPhone Screen Time" aria-label="Source">
          <label class="check-row"><input type="checkbox" name="manageable" checked> <span>The current target felt manageable</span></label>
          <button class="btn secondary block" type="submit">Save week</button>
        </form></details>
    </section>

    <section class="card stack" aria-label="Experiment" id="experiment">
      <h2>Experiment</h2>
      ${
        active
          ? `<p><b>${esc(active.action)}</b></p><p class="muted small">Testing: ${esc(active.hypothesis)} · measure: ${esc(active.metric)} · ${esc(prettyDate(active.start))} to ${esc(prettyDate(active.end))}</p>
             <form class="stack" id="exp-end" autocomplete="off"><input class="field" name="result" maxlength="300" placeholder="What happened (numbers if you have them)">
               <select class="field" name="decision" aria-label="Decision"><option value="retain">Keep it</option><option value="refine">Refine it</option><option value="stop">Stop it</option><option value="inconclusive">Inconclusive</option></select>
               <button class="btn secondary block" type="submit">Record result</button></form>`
          : `<p class="muted small">One small change at a time, for 7 to 14 days. Observational, so it suggests rather than proves.</p>
             <form class="stack" id="exp-form" autocomplete="off">
               <input class="field" name="action" maxlength="160" required placeholder="The change, e.g. 10 min of Build before opening any feed">
               <input class="field" name="hypothesis" maxlength="200" required placeholder="Why it might help">
               <input class="field" name="metric" maxlength="120" required placeholder="What you’ll compare, e.g. sessions started within an hour of waking">
               <div class="grid2"><label class="stack" style="gap:4px"><span class="stat-label">Start</span><input class="field" type="date" name="start" value="${date}"></label>
                 <label class="stack" style="gap:4px"><span class="stat-label">End</span><input class="field" type="date" name="end" value="${addDays(date, 13)}"></label></div>
               <button class="btn secondary block" type="submit">Start experiment</button></form>`
      }
      ${experiments.filter((x) => x.status === 'done').slice(-2).map((x) => `<p class="muted small">Earlier: ${esc(x.action)} → ${esc(x.decision)}${x.result ? ` (${esc(x.result)})` : ''}</p>`).join('')}
    </section>

    <section class="card stack" aria-label="Achievements">
      <h2>Achievements</h2>
      <ul class="ach">${achievements
        .map((a) => `<li class="${a.unlocked ? 'got' : ''}"><b>${esc(a.title)}</b><span class="muted small">${esc(a.desc)}${a.unlocked ? ` · ${esc(prettyDate(a.unlocked.slice(0, 10)))}` : ''}</span></li>`)
        .join('')}</ul>
    </section>
    <p class="muted small"><a href="#/history">History</a> keeps the old 4-week grid and weekly reviews.</p>`;

  el.querySelectorAll('[data-period]').forEach((b) =>
    b.addEventListener('click', () => {
      period = Number(b.dataset.period);
      rerender();
    })
  );
  el.querySelector('#att-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const x = new FormData(e.target);
    await saveAttentionWeek({ week_start: x.get('week_start'), covered_days: Number(x.get('covered_days')), tiktok_minutes: Number(x.get('tiktok')), other_minutes: Number(x.get('other')) || 0, source: x.get('source'), manageable: x.get('manageable') === 'on' });
    toast('Week saved');
    rerender();
  });
  el.querySelector('#att-start')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await setAttentionSetting({ stage: Number(new FormData(e.target).get('stage')), chosen_at: new Date().toISOString() });
    toast('Starting stage set');
    rerender();
  });
  el.querySelector('#att-step')?.addEventListener('click', async () => {
    await setAttentionSetting({ stage: (att.stage ?? 0) + 1, changed_at: new Date().toISOString() });
    rerender();
  });
  el.querySelector('#att-hold')?.addEventListener('click', async () => {
    await setAttentionSetting({ holds: (att.holds ?? 0) + 1, held_at: new Date().toISOString() });
    toast('Holding at this stage');
  });
  el.querySelector('#exp-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const x = new FormData(e.target);
    await saveExperiment({ action: x.get('action'), hypothesis: x.get('hypothesis'), metric: x.get('metric'), start: x.get('start'), end: x.get('end'), status: 'active' });
    rerender();
  });
  el.querySelector('#exp-end')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const x = new FormData(e.target);
    await saveExperiment({ ...active, result: x.get('result'), decision: x.get('decision'), status: 'done', ended_at: new Date().toISOString() });
    rerender();
  });
}
