import { db, firstActiveDate, getDayPlan, getRow, live } from '../db.js';
import { getCheckin } from './checkins.js';
import { lastImport, listPayments, listShifts } from './money.js';
import { listTasks } from './ventures.js';
import { byWhen, gbp0 } from '../logic/money.js';
import { paydays } from '../logic/payroll.js';
import { listScores, listVentures, focusFor } from './ventures.js';
import { listWorkouts, ticksFor } from './health.js';
import { addDays, daysBetween, prettyDate, today, weekStart } from '../logic/dates.js';
import { activeDates, gapBefore, reviewWeek } from '../logic/review.js';
import { needsRescore, rankTasks, scoreHistory } from '../logic/scoring.js';
import { currentRules } from '../logic/routine.js';

const short = (d) => prettyDate(d).replace(/^(\w{3})\w*/, '$1');


// Everything Artemis needs Michael to put in by hand, in one list.

/** Shifts that have happened but whose hours haven't been confirmed yet (asked from the day after). */
export function shiftsToConfirm(shifts, date) {
  return shifts
    .filter((s) => !s.deleted && s.status !== 'cancelled' && !s.confirmed && s.date < date)
    .sort(byWhen);
}

export const MONZO_EVERY_DAYS = 14;

export async function openTasks(database = db) {
  const date = today();
  const [shifts, ventures, scores, plan, focus, habitLogs, allFocus, workouts, first, imported, ticks, payments, ventureTasks] = await Promise.all([
    listShifts(database),
    listVentures(database),
    listScores(database),
    getDayPlan(date, database),
    focusFor(date, database),
    live('habit_logs', database),
    live('day_focus', database),
    listWorkouts(database),
    firstActiveDate(database),
    lastImport(database),
    ticksFor(date, database),
    listPayments(database),
    listTasks(database)
  ]);
  const liveShifts = shifts.filter((x) => !x.deleted && x.status !== 'cancelled');

  const tasks = [];

  // V2 (spec §2.3, §11): coming back needs no explanation, so the old "why the gap?" item is gone.

  for (const s of shiftsToConfirm(shifts, date)) tasks.push({ kind: 'shift', id: s.id, shift: s });


  // V2: the old "Pick today's 3" nudge is replaced by the next action on Today.

  const hist = scoreHistory(scores);
  // V2: only the primary venture, and only once it has been scored (legacy scores are an optional
  // offline fallback, so an unscored venture isn't an obligation).
  const { venture_id: primaryId } = (await getRow('checkins', 'setting:active_venture', database))?.values ?? {};
  const due = ventures.filter((v) => v.id === primaryId && hist[v.id]?.latest && needsRescore(hist[v.id]?.latest, date, daysBetween));
  if (due.length) {
    const age = (v) => {
      const last = hist[v.id]?.latest?.date;
      return last ? `${v.name} (${daysBetween(last, date)} days ago)` : `${v.name} (never scored)`;
    };
    tasks.push({
      kind: 'link', id: 'rescore', href: `#/ventures/${encodeURIComponent(primaryId)}`,
      title: `Rescore ${due.length} venture${due.length === 1 ? '' : 's'}`,
      detail: due.map(age).join(', '),
      why: 'Impact, urgency and effort drift week to week. Fresh scores keep today’s task ranking honest.'
    });
  }

  const week = reviewWeek(date, weekStart);
  const v2 = (await getRow('checkins', 'setting:missions', database))?.values?.activation;
  const lastMonday = addDays(weekStart(date), -7);
  if (v2 && lastMonday >= weekStart(v2)) {
    const r = await getRow('checkins', `review_v2:${lastMonday}`, database);
    if (!r?.values?.completed_at) {
      tasks.push({
        kind: 'link', id: 'review', href: `#/review/${lastMonday}`,
        title: `Review last week (${short(lastMonday)} – ${short(addDays(lastMonday, 6))})`,
        detail: 'Your numbers and rank first, then three short questions. 5 minutes.',
        why: 'It shows why rank moved or didn’t, and sets one change for the week ahead.'
      });
    }
  } else if (first && first <= week.end && !(await getCheckin(week.id, database))) {
    const worked = liveShifts.filter((x) => x.date >= week.start && x.date <= week.end).length;
    tasks.push({
      kind: 'link', id: 'review', href: '#/review',
      title: `Review last week (${short(week.start)} – ${short(week.end)})`,
      detail: `${worked} shift${worked === 1 ? '' : 's'}, your gym sessions and resets, then one thing to change. About 2 minutes.`,
      why: 'One small change a week compounds; without the review the same week repeats.'
    });
  }

  const since = imported ? daysBetween(imported.slice(0, 10), date) : null;
  if (since == null || since >= MONZO_EVERY_DAYS) {
    // Paydays since the last import that Monzo hasn't confirmed yet.
    const unchecked = paydays(liveShifts, payments, date, 12, 0).filter(
      (p) => p.past && p.expected > 0 && p.received == null && (!imported || p.payday > imported.slice(0, 10))
    );
    const firstShift = liveShifts.map((x) => x.date).sort()[0];
    const from = imported ? addDays(imported.slice(0, 10), 1) : firstShift ?? addDays(date, -30);
    const owed = unchecked.reduce((t, p) => t + p.expected, 0);
    tasks.push({
      kind: 'link', id: 'monzo', href: '#/money/import',
      title: `Import your Monzo statement from ${short(from)}`,
      detail: `In Monzo: Main account → ⋯ → Export statement → CSV, ${short(from)} to today. Then upload it here.`,
      why: unchecked.length
        ? `${unchecked.length} payday${unchecked.length === 1 ? '' : 's'} (${gbp0(owed)} before tax) still aren’t checked against what Compass actually paid, and spending insights stay empty.`
        : 'It checks your paydays against what actually landed, and fills your spending insights.'
    });
  }

  // V2: optional daily habit ticks are no longer Inbox items (they live in Health).

  return tasks;
}

export async function openTaskCount(database = db) {
  return (await openTasks(database)).length;
}
