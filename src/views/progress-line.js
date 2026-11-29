// One compact line on Today: rank, level and season day. Taps through to Progress.
import { progressPicture } from '../data/progress.js';
import { levelFor } from '../logic/progression.js';
import { esc } from '../ui.js';
import { emblem } from './progress-parts.js';

export async function progressLine() {
  const pic = await progressPicture();
  if (!pic.facts.activation) return '';
  const lvl = levelFor(pic.facts.xp.totals.total);
  const s = pic.season;
  const fresh = pic.fresh.length ? ` · new: ${esc(pic.achievements.find((a) => a.id === pic.fresh[0])?.title ?? '')}` : '';
  return `<a class="progress-line" href="#/progress">${emblem(pic.rank.current, 22)}<span>${esc(pic.rank.current)} · Level ${lvl.level}${s ? ` · Season ${String(s.index).padStart(2, '0')} day ${s.day}/28` : ''}${fresh}</span><span aria-hidden="true">›</span></a>`;
}
