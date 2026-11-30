import test from 'node:test';
import assert from 'node:assert/strict';
import { askedThisHour, effortsOf, jobKey, jobsForHour, planSlot } from '../probe/plan.mjs';

const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `q${i}` }));
const at = (minute) => new Date(Date.UTC(2026, 10, 23, 14, minute, 30));
const hourIndex = Math.floor(at(0).getTime() / 3600000);
const jobs = jobsForHour({ tasks, efforts: ['low', 'medium', 'high'], hourIndex });
const keyOf = (j) => jobKey(j.task.id, j.effort);

test('an hour asks every question once, with effort levels dealt evenly', () => {
  assert.equal(jobs.length, 12);
  assert.equal(new Set(jobs.map((j) => j.task.id)).size, 12);
  const counts = {};
  for (const j of jobs) counts[j.effort] = (counts[j.effort] ?? 0) + 1;
  assert.deepEqual(counts, { low: 4, medium: 4, high: 4 });
  assert.deepEqual(jobsForHour({ tasks, efforts: ['low', 'medium', 'high'], hourIndex }), jobs); // same hour, same deal
});

test('the deal changes from hour to hour, and no question is tied to one level or one hour of the day', () => {
  const seen = new Map(tasks.map((t) => [t.id, new Set()]));
  const sameHourNextDays = new Set();
  for (let day = 0; day < 30; day++) {
    for (const j of jobsForHour({ tasks, efforts: ['low', 'medium', 'high'], hourIndex: hourIndex + day * 24 })) {
      seen.get(j.task.id).add(j.effort);
      if (j.task.id === 'q0') sameHourNextDays.add(j.effort);
    }
  }
  for (const levels of seen.values()) assert.equal(levels.size, 3);
  assert.equal(sameHourNextDays.size, 3);
});

test('"every" mode asks each question at each level', () => {
  const all = jobsForHour({ tasks, efforts: ['low', 'high'], mode: 'every', hourIndex });
  assert.equal(all.length, 24);
  assert.equal(new Set(all.map(keyOf)).size, 24);
});

test('one job is due in each five-minute slot', () => {
  const asked = new Set();
  for (let slot = 0; slot < 12; slot++) {
    const due = planSlot({ jobs, asked, now: at(slot * 5) });
    assert.equal(due.length, 1, `slot ${slot}`);
    asked.add(keyOf(due[0]));
  }
  assert.equal(asked.size, 12);
  assert.deepEqual(planSlot({ jobs, asked, now: at(59) }), []);
});

test('a second run in the same slot asks nothing more, and a late run catches up', () => {
  const first = planSlot({ jobs, asked: new Set(), now: at(7) });
  assert.equal(first.length, 2);
  assert.deepEqual(planSlot({ jobs, asked: new Set(first.map(keyOf)), now: at(9) }), []);
  assert.equal(planSlot({ jobs, asked: new Set(), now: at(31) }).length, 7);
  assert.equal(planSlot({ jobs, asked: new Set(), now: at(31), maxPerRun: 3 }).length, 3);
});

test('an hourly schedule asks the whole hour at once', () => {
  assert.equal(planSlot({ jobs, asked: new Set(), now: at(17), slotMinutes: 60 }).length, 12);
});

test('asked-this-hour looks only at this model and this hour', () => {
  const rows = [
    { ts: '2026-11-23T14:02:00Z', model: 'm', task: 'q0', effort: 'low' },
    { ts: '2026-11-23T13:58:00Z', model: 'm', task: 'q1', effort: 'low' },
    { ts: '2026-11-23T14:03:00Z', model: 'other', task: 'q2', effort: 'low' },
    null,
  ];
  assert.deepEqual([...askedThisHour(rows, 'm', at(10))], ['q0|low']);
});

test('effort levels come from the config, old or new style', () => {
  assert.deepEqual(effortsOf({ efforts: ['low', 'high'] }), ['low', 'high']);
  assert.deepEqual(effortsOf({ effort: 'medium' }), ['medium']);
  assert.deepEqual(effortsOf({}), [null]);
});
