// Settings added in V2: the mission plan (travel buffers per venue, day thresholds, current targets)
// and AI assistance (consent, what's sent, budget, opt-out). Personal figures are stored as
// settings rows, never in code.
import { DATA_SENT, NEVER_SENT, getAiSettings, optOut, serverStatus, setAiSettings } from '../data/ai.js';
import { getMissionSettings, setMissionSettings } from '../data/missions.js';
import { live } from '../db.js';
import { MISSION_DEFAULTS } from '../logic/capacity.js';
import { confirmAction, esc, toast } from '../ui.js';

export async function missionSettingsHTML() {
  const s = await getMissionSettings();
  // One row per venue, whatever capitalisation the shifts used.
  const seen = new Map();
  for (const x of await live('shifts')) {
    const v = (x.venue ?? '').trim();
    if (v && (!seen.has(v.toLowerCase()) || seen.get(v.toLowerCase()) === v.toLowerCase())) seen.set(v.toLowerCase(), v);
  }
  const venues = [...seen.values()].sort((a, b) => a.localeCompare(b));
  const lower = Object.fromEntries(Object.entries(s.buffers).map(([k, v]) => [k.toLowerCase(), v]));
  const t = s.targets;
  return `
    <div class="sec"><h2>Mission plan</h2><span class="aside">How Today reads your shifts</span></div>
    <form class="card stack" id="mission-form" autocomplete="off">
      <div class="stat-label">Travel and getting ready, one way (minutes)</div>
      <div class="load-grid">
        ${venues.map((v) => `<label><span class="muted small">${esc(v)}</span><input class="field" type="number" min="0" max="240" step="5" data-venue="${esc(v)}" value="${esc(lower[v.toLowerCase()] ?? '')}" placeholder="${s.defaultBuffer}"></label>`).join('')}
        <label><span class="muted small">Any other venue</span><input class="field" type="number" min="0" max="240" step="5" name="defaultBuffer" value="${s.defaultBuffer}"></label>
      </div>
      <div class="load-grid">
        <label><span class="muted small">Long shift from (hours)</span><input class="field" type="number" min="4" max="16" step="0.5" name="longHours" value="${s.longHours}"></label>
        <label><span class="muted small">Late start from</span><input class="field" type="time" name="lateStart" value="${esc(s.lateStart)}"></label>
        <label><span class="muted small">Late finish from</span><input class="field" type="time" name="lateFinish" value="${esc(s.lateFinish)}"></label>
        <label><span class="muted small">Early start before</span><input class="field" type="time" name="earlyStart" value="${esc(s.earlyStart)}"></label>
      </div>
      <p class="muted small" style="margin:0">Current targets: free days ${t.free.build} min Build / ${t.free.spanish} Spanish, shift days ${t.ordinary.build} / ${t.ordinary.spanish}, late-start days ${t.late_short.build} / ${t.late_short.spanish}. They change through the weekly review, from the next day’s plan.</p>
      <button class="btn" type="submit">Save</button>
    </form>`;
}

export function bindMissionSettings(el, rerender) {
  el.querySelector('#mission-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const buffers = {};
    e.target.querySelectorAll('[data-venue]').forEach((i) => {
      if (i.value !== '') buffers[i.dataset.venue] = Math.max(0, Number(i.value));
    });
    const num = (k) => (f.get(k) === '' ? MISSION_DEFAULTS[k] : Number(f.get(k)));
    await setMissionSettings({ buffers, defaultBuffer: num('defaultBuffer'), longHours: num('longHours'), lateStart: f.get('lateStart') || MISSION_DEFAULTS.lateStart, lateFinish: f.get('lateFinish') || MISSION_DEFAULTS.lateFinish, earlyStart: f.get('earlyStart') || MISSION_DEFAULTS.earlyStart });
    toast('Saved. Applies from tomorrow’s plan');
    rerender();
  });
}

export async function aiSettingsHTML() {
  const [s, server] = await Promise.all([getAiSettings(), serverStatus()]);
  const on = s.enabled && s.consent_at;
  const month = server.month;
  return `
    <div class="sec"><h2>AI assistance</h2><span class="aside">Optional. ${on ? 'On' : 'Off'}</span></div>
    <div class="card stack" id="ai-card">
      ${
        !server.configured
          ? `<p>Not set up on the server yet, so it’s off. Missions, XP, rank and reviews all work without it.</p>
             <p class="muted small">Still needed: ${esc((server.missing ?? []).join(', ') || 'server setup')}.</p>`
          : `<p class="muted small">Provider: ${esc(server.provider)} · models ${esc(server.models?.operations ?? '')}${server.models?.review && server.models.review !== server.models.operations ? ` / ${esc(server.models.review)}` : ''} · budget £${(server.budget_pence / 100).toFixed(2)} a month${month ? ` · used about £${(Number(month.estimated_pence) / 100).toFixed(2)} (${month.requests} requests)` : ''}</p>`
      }
      ${
        on
          ? `<p>On since ${esc(s.consent_at.slice(0, 10))}. You choose each time: nothing is sent in the background.</p>
             <button type="button" class="btn secondary block" id="ai-off">Turn off and delete stored AI results</button>
             <p class="muted small">This deletes the results kept in the app and on your other devices. Copies the provider holds follow its own retention terms.</p>`
          : `<details${server.configured ? ' open' : ''}><summary class="btn-mini" style="display:inline-flex">What would be sent</summary>
              <div class="stack" style="margin-top:10px">
                <p class="stat-label">Sent, only when you tap Assess, Check or Ask</p><ul class="plain-list">${DATA_SENT.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
                <p class="stat-label">Never sent</p><ul class="plain-list">${NEVER_SENT.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
                <p class="muted small">The AI can suggest; it can’t change XP, rank, your minutes, targets or any record, and it can’t buy, browse or run anything. Its suggestions are checked in code and you approve each one.</p>
              </div></details>
             ${server.configured ? `<label class="check-row"><input type="checkbox" id="ai-consent"> <span>I understand what’s sent and want to turn AI on</span></label><button type="button" class="btn block" id="ai-on">Turn on</button>` : ''}`
      }
    </div>`;
}

export function bindAiSettings(el, rerender) {
  el.querySelector('#ai-on')?.addEventListener('click', async () => {
    if (!el.querySelector('#ai-consent')?.checked) {
      toast('Tick the box first');
      return;
    }
    await setAiSettings({ enabled: true, consent_at: new Date().toISOString() });
    rerender();
  });
  el.querySelector('#ai-off')?.addEventListener('click', async () => {
    if (!confirmAction('Turn AI off and delete stored AI results?')) return;
    await optOut();
    toast('AI off');
    rerender();
  });
}
