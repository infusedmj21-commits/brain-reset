import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createDB, save } from '../src/db.js';
import { progressPicture, saveCloseout, saveReview } from '../src/data/progress.js';
import { setMissionSettings } from '../src/data/missions.js';
import { addDays } from '../src/logic/dates.js';

const A = '2026-11-30';
const sess = (id, date, mins, h) => {
  const from = new Date(`${date}T${h}:00:00`);
  return { id, date, status: 'finished', active_seconds: mins * 60, intervals: [{ from: from.toISOString(), to: new Date(from.getTime() + mins * 60000).toISOString() }] };
};

describe('progress picture from the database', () => {
  it('works on an empty database (before V2 is activated)', async () => {
    const database = createDB(`p-empty-${Math.random()}`);
    const pic = await progressPicture('2026-12-15', database);
    expect(pic.rank.current).toBe('Iron');
    expect(pic.season).toBeNull();
  });

  it('two good weeks: Bronze, rank weeks stored once, a review earns 20 once, close-out makes a day known', async () => {
    const database = createDB(`p-seed-${Math.random()}`);
    await setMissionSettings({ activation: A }, database);
    for (let i = 0; i < 14; i++) {
      const d = addDays(A, i);
      const wk = i % 7 < 5;
      await save('mission_plans', { id: `day:${d}`, date: d, mode: wk ? 'free' : 'rest', rank_targets: { build: wk ? 30 : null, spanish: wk ? 10 : null } }, database);
      if (wk) {
        await save('focus_sessions', sess(`f${d}`, d, 30, '18'), database);
        await save('study_sessions', { ...sess(`s${d}`, d, 10, '20'), deck: 'es' }, database);
      }
    }
    const pic = await progressPicture('2026-12-15', database);
    expect(pic.rank.current).toBe('Bronze');
    expect(pic.facts.xp.totals.total).toBe(10 * (30 + 20 + 20));
    expect(pic.achievements.find((a) => a.id === 'first-move').unlocked).toBeTruthy();
    const again = await progressPicture('2026-12-15', database);
    expect(again.fresh).toEqual([]);
    expect((await database.rank_reviews.toArray()).length).toBe(2);

    await saveReview('2026-12-07', { change: 'x' }, { complete: true }, database);
    await saveReview('2026-12-07', { change: 'y' }, { complete: true }, database);
    const after = await progressPicture('2026-12-15', database);
    expect(after.facts.xp.totals.discipline - pic.facts.xp.totals.discipline).toBe(20);

    await save('mission_plans', { id: 'day:2026-12-14', date: '2026-12-14', mode: 'free', rank_targets: { build: 30, spanish: 10 } }, database);
    await saveCloseout('2026-12-14', { status: { spanish: 'not_met' } }, database);
    const f = (await progressPicture('2026-12-15', database)).facts;
    expect(f.explicit['2026-12-14']).toEqual({ spanish: 'not_met' });
  });
});

import { exportAll, importAll } from '../src/db.js';
describe('backup covers V2 data', () => {
  it('exports and re-imports the new tables', async () => {
    const a = createDB(`x-a-${Math.random()}`);
    await save('focus_sessions', sess('f1', A, 20, '18'), a);
    await save('rank_reviews', { id: `rank:${A}:rank-v1`, week_start: A, rank: 'Iron' }, a);
    await save('ai_records', { id: 'ai:task:t:1', kind: 'task_assessment', ref: 't' }, a);
    const data = await exportAll(a);
    for (const t of ['mission_plans', 'focus_sessions', 'study_sessions', 'rank_reviews', 'attention_weeks', 'experiments', 'ai_records', 'review_proposals']) expect(data.tables[t], t).toBeDefined();
    const b = createDB(`x-b-${Math.random()}`);
    await importAll(data, b);
    expect((await b.focus_sessions.toArray()).length).toBe(1);
    expect((await b.rank_reviews.toArray())[0].rank).toBe('Iron');
  });
});
