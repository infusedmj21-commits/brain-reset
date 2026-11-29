// Life: a library of supporting areas, not a second daily routine (spec §11).
// Each row gives one factual status at most; nothing here is a required mission.
import { listShifts } from '../data/money.js';
import { openTasks, shiftsToConfirm } from '../data/tasks.js';
import { today } from '../logic/dates.js';
import { esc } from '../ui.js';
import { ICONS } from './icons.js';

const ROWS = [
  { href: '#/money', icon: 'calendar', title: 'Money', sub: 'Shifts, paydays, spending and tax' },
  { href: '#/health', icon: 'flame', title: 'Health', sub: 'Workouts, routines and records' },
  { href: '#/tasks', icon: 'note', title: 'Inbox', sub: 'Admin that needs you' },
  { href: '#/today', icon: 'bulb', title: 'Cognitive training', sub: 'Sprint, Palace, Unprompted and the daily checklist' },
  { href: '#/cards', icon: 'book', title: 'Other study', sub: 'Bartending and imported decks' },
  { href: '#/settings', icon: 'target', title: 'Settings', sub: 'Account, sync, backup and plan' }
];

export async function renderLife(el) {
  const date = today();
  const [shifts, tasks] = await Promise.all([listShifts(), openTasks().catch(() => [])]);
  const toConfirm = shiftsToConfirm(shifts, date).length;
  const status = {
    '#/money': toConfirm ? `${toConfirm} shift${toConfirm === 1 ? '' : 's'} to confirm` : '',
    '#/tasks': tasks.length ? `${tasks.length} item${tasks.length === 1 ? '' : 's'}` : ''
  };
  el.innerHTML = `
    <h1 class="page-title">Life</h1>
    <p class="muted">Everything that supports the two missions. Open what you need; none of it is required daily.</p>
    <nav class="life-list" aria-label="Life">
      ${ROWS.map(
        (r) => `<a class="life-row" href="${r.href}">
          <span class="life-ico" aria-hidden="true">${ICONS[r.icon] ?? ''}</span>
          <span class="life-text"><b>${esc(r.title)}</b><span class="muted small">${esc(r.sub)}</span></span>
          ${status[r.href] ? `<span class="life-status">${esc(status[r.href])}</span>` : ''}
          <span class="life-chev" aria-hidden="true">›</span>
        </a>`
      ).join('')}
    </nav>`;
}
