// Shared pieces for Progress, the weekly review and Today: rank emblem, level bar, fractions.
// Emblems are original shapes (no game artwork): a shield with one to three chevrons.
import { TIERS, levelFor } from '../logic/progression.js';
import { esc } from '../ui.js';

const TIER_COLOUR = ['#8D99A6', '#C08A5B', '#C9D2DA', '#E2C46B', '#8FD3C7', '#A9C7FF', '#C6A7F2', '#F4A6A6', '#9BE2BC'];

export function emblem(tier, size = 44) {
  const i = Math.max(0, TIERS.indexOf(tier));
  const c = TIER_COLOUR[i];
  const chevrons = (i % 3) + 1;
  const marks = Array.from({ length: chevrons }, (_, k) => `<path d="M8 ${20 + k * 5}l8 -4 8 4" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
  const crown = i >= 6 ? `<circle cx="16" cy="11" r="2.4" fill="${c}"/>` : i >= 3 ? `<path d="M12 12h8" stroke="${c}" stroke-width="2.2" stroke-linecap="round"/>` : '';
  return `<svg class="emblem" width="${size}" height="${size}" viewBox="0 0 32 40" role="img" aria-label="${esc(tier)} rank"><path d="M16 2l12 5v12c0 9-5.5 15-12 19C9.5 34 4 28 4 19V7z" fill="#181E24" stroke="${c}" stroke-width="2"/>${crown}${marks}</svg>`;
}

export function levelBar(xp, label = 'Level') {
  const l = levelFor(xp);
  const pct = Math.round((l.into / l.span) * 100);
  return `<div class="lvl"><div class="row-between"><span><b>${esc(label)} ${l.level}</b></span><span class="muted small num">${l.into} / ${l.span} XP</span></div>
    <div class="m-bar" role="progressbar" aria-label="${esc(label)} progress to level ${l.level + 1}" aria-valuemin="0" aria-valuemax="${l.span}" aria-valuenow="${l.into}"><i style="width:${pct}%"></i></div></div>`;
}

export const frac = (have, need) => `<span class="num">${Math.min(have, need)}/${need}</span>`;

export function criteriaList(criteria) {
  return `<ul class="crit">${criteria
    .map((c) => `<li class="${c.have >= c.need ? 'ok' : ''}"><span aria-hidden="true">${c.have >= c.need ? '✓' : '○'}</span><span>${esc(c.label)}</span>${frac(c.have, c.need)}</li>`)
    .join('')}</ul>`;
}

export const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);
