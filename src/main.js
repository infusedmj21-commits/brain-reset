import { loadSwitches } from './data/switches.js';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import './styles.css';
import './artemis.css';
import { animatePage, startEntrance } from './motion.js';
import { applyTheme, getName } from './theme.js';
import { registerSW } from 'virtual:pwa-register';
import { renderToday } from './views/today.js';
import { renderHome } from './views/home.js';
import { renderMissions } from './views/missions.js';
import { renderFocus } from './views/focus.js';
import { renderVentures } from './views/ventures.js';
import { renderBuild } from './views/build.js';
import { seedVentures } from './data/ventures.js';
import { seedRoles } from './data/money.js';
import { renderMoney } from './views/money.js';
import { renderHealth } from './views/health.js';
import { renderWeekly } from './views/weekly.js';
import { renderProgressV2 } from './views/progress-v2.js';
import { renderTasks } from './views/tasks.js';
import { openTaskCount } from './data/tasks.js';
import { seedHealth } from './data/health.js';
import { renderSettings } from './views/settings.js';
import { renderProgress } from './views/progress.js';
import { renderPalace } from './views/palace.js';
import { renderUnprompted } from './views/unprompted.js';
import { renderSprint } from './views/sprint.js';
import { renderCards } from './views/cards.js';
import { renderSpanish } from './views/spanish.js';
import { renderLife } from './views/life.js';
import { onSyncStatus, setOnRemoteChange, startSync, syncStatus } from './sync.js';

const routes = {
  home: renderMissions,
  focus: renderFocus,
  dashboard: renderHome, // the pre-V2 Home, kept reachable until V2 is accepted
  // Build is the new primary-venture screen; #/ventures/all and #/ventures/<id> keep the old list and detail.
  ventures: (el, rerender, ctx) => (ctx.params[0] ? renderVentures(el, rerender, ctx) : renderBuild(el, rerender, ctx)),
  money: renderMoney,
  health: renderHealth,
  review: renderWeekly, // weeks before V2 open the old review
  tasks: renderTasks,
  today: renderToday,
  palace: renderPalace,
  unprompted: renderUnprompted,
  sprint: renderSprint,
  progress: renderProgressV2,
  history: renderProgress, // the old 4-week grid
  cards: renderCards,
  spanish: renderSpanish,
  life: renderLife,
  settings: renderSettings
};

// Which of the five tabs a route belongs to (spec §8.2). Old routes keep working and light
// up the tab their content now lives under.
const LIFE_ROUTES = ['life', 'money', 'health', 'tasks', 'settings', 'today', 'sprint', 'palace', 'unprompted'];
function tabFor(route, params) {
  if (route === 'ventures') return 'ventures';
  if (route === 'focus' || route === 'dashboard') return 'home';
  if (route === 'spanish') return 'spanish';
  if (route === 'cards') return params[1] === 'es' ? 'spanish' : 'life';
  if (route === 'progress' || route === 'review' || route === 'history') return 'progress';
  if (LIFE_ROUTES.includes(route)) return 'life';
  return 'home';
}

const view = document.getElementById('view');

// Views can register cleanups (timers, object URLs) that run before the next render.
let cleanups = [];
function runCleanups() {
  for (const fn of cleanups) {
    try {
      fn();
    } catch (err) {
      console.error(err);
    }
  }
  cleanups = [];
}

async function render() {
  runCleanups();
  await loadSwitches().catch(() => {});
  // Routes look like #/palace or #/unprompted/session/<id>.
  const [name = 'home', ...params] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const route = routes[name] ? name : 'home';
  const ctx = { params, onCleanup: (fn) => cleanups.push(fn) };
  const tab = tabFor(route, params);
  // Phone tab bar: slide the pill under the active tab.
  const phoneTabs = [...document.querySelectorAll('.tabbar a:not(.side-only)')];
  const idx = phoneTabs.findIndex((x) => x.dataset.tab === tab);
  document.querySelector('.tabbar').style.setProperty('--i', String(Math.max(0, idx)));
  // Desktop shortcuts (Money, Health, Inbox, Settings) light up themselves; the five tabs use tabFor.
  document.querySelectorAll('.tabbar a').forEach((a) => {
    const own = a.classList.contains('side-only') ? a.dataset.tab === route : a.dataset.tab === tab;
    if (own) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const PROGRESS = [['progress', 'Progress'], ['review', 'Weekly review'], ['history', 'History']];
  const COGNITIVE = [['today', 'Checklist'], ['sprint', 'Sprint'], ['palace', 'Palace'], ['unprompted', 'Unprompted']];
  const SUBNAVS = {
    money: [['money', 'Overview'], ['money/insights', 'Insights'], ['money/tax', 'Tax']],
    today: COGNITIVE,
    palace: COGNITIVE,
    unprompted: COGNITIVE,
    progress: PROGRESS,
    review: PROGRESS,
    history: PROGRESS
  };
  const path = [name, ...params].join('/');
  const subnav = document.getElementById('subnav');
  const items = route === 'sprint' ? null : SUBNAVS[route];
  subnav.hidden = !items;
  subnav.innerHTML = (items ?? [])
    .map(([r, label]) => `<a href="#/${r}"${r === path || (r === route && !items.some(([x]) => x === path)) ? ' aria-current="page"' : ''}>${label}</a>`)
    .join('');
  try {
    await routes[route](view, render, ctx);
  } catch (err) {
    console.error(err);
    view.innerHTML = `<div class="card"><p><strong>Something went wrong.</strong></p><p class="muted small">${String(err.message ?? err)}</p></div>`;
  }
  // Motion plays on a new page, not when the same page redraws after a tick.
  if (path !== lastPath) {
    animatePage(view, { first: lastPath === null });
    lastPath = path;
  }
  updateBadge();
  updateFoot();
}
let lastPath = null;

// ---- Sidebar (desktop): a rail that opens and pushes the page across ----
const toggle = document.getElementById('side-toggle');
const wide = window.matchMedia('(min-width: 760px)');
const isOpen = () => document.documentElement.dataset.sidebar === 'open';
function setSidebar(open) {
  if (open) document.documentElement.dataset.sidebar = 'open';
  else delete document.documentElement.dataset.sidebar;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-label', open ? 'Close the sidebar' : 'Open the sidebar');
  try {
    localStorage.setItem('artemis-sidebar', open ? 'open' : 'closed');
  } catch {}
}
setSidebar(isOpen());
toggle.addEventListener('click', () => setSidebar(!isOpen()));
// In the rail, picking a page also opens the sidebar.
document.querySelectorAll('.sidebar a').forEach((a) =>
  a.addEventListener('click', () => {
    if (wide.matches && !isOpen()) setSidebar(true);
  })
);

// Profile row: name and when this device last synced.
function ago(iso) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
async function updateFoot() {
  const name = getName() || 'You';
  document.getElementById('side-name').textContent = name;
  document.getElementById('side-avatar').textContent = name.slice(0, 1).toUpperCase();
  try {
    const s = await syncStatus();
    document.getElementById('side-sync').textContent = !s.user
      ? 'On this device'
      : s.syncing
        ? 'Syncing…'
        : s.error
          ? 'Sync paused'
          : s.lastSync
            ? `Synced ${ago(s.lastSync)}`
            : 'Signed in';
  } catch {}
}
onSyncStatus(() => updateFoot());

// The red count on the Tasks tab.
function updateBadge() {
  openTaskCount()
    .then((n) => {
      const b = document.getElementById('task-badge');
      b.hidden = !n;
      b.textContent = n > 9 ? '9+' : String(n);
      document.querySelector('[data-tab="life"]').setAttribute('aria-label', n ? `Life, ${n} admin item${n === 1 ? '' : 's'}` : 'Life');
    })
    .catch(() => {});
}

window.addEventListener('hashchange', () => {
  render();
  window.scrollTo(0, 0);
});

// Re-render Today when the app comes back to the foreground on a new day.
let lastDay = new Date().toDateString();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && new Date().toDateString() !== lastDay) {
    lastDay = new Date().toDateString();
    render();
  }
});

applyTheme();
startEntrance();
// ---- Updates ----
// Check for a new version on open, whenever the app comes back to the front, and every
// half hour while it's open. Switch over only on a calm screen: never mid-sprint,
// mid-workout, in a palace or Unprompted session, or while typing.
let swReg = null;
let updateReady = false;
const updateSW = registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    swReg = registration ?? null;
  },
  onNeedRefresh() {
    updateReady = true;
    applyUpdateIfSafe();
  }
});
function safeToReload() {
  const [name, ...params] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (name === 'sprint' || name === 'focus') return false;
  if (['health', 'palace', 'unprompted', 'cards', 'spanish'].includes(name) && params.length) return false;
  const a = document.activeElement;
  return !(a && ['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName));
}
function applyUpdateIfSafe() {
  if (updateReady && safeToReload()) updateSW(true);
}
const checkForUpdate = () => swReg?.update().catch(() => {});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  checkForUpdate();
  applyUpdateIfSafe();
});
window.addEventListener('hashchange', () => setTimeout(applyUpdateIfSafe, 400));
document.addEventListener('focusout', () => setTimeout(applyUpdateIfSafe, 400));
setInterval(() => document.visibilityState === 'visible' && checkForUpdate(), 30 * 60 * 1000);
Promise.allSettled([seedVentures(), seedRoles(), seedHealth()]).finally(render);

// Changes pulled from another device redraw the current screen, unless the
// person is typing in a field, where a redraw would wipe what they entered.
// Only list-style screens redraw; a sprint round or timed session is never interrupted.
setOnRemoteChange(() => {
  const route = location.hash.replace(/^#\/?/, '').split('/')[0] || 'home';
  if (!['home', 'ventures', 'money', 'tasks', 'today', 'progress', 'settings', 'life'].includes(route)) {
    updateBadge();
    return;
  }
  const active = document.activeElement;
  if (active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) return;
  render();
});
startSync();
