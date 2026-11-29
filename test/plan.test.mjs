import test from 'node:test';
import assert from 'node:assert/strict';
import { askedThisHour, planSlot } from '../probe/plan.mjs';

const tasks = Array.from({ length: 12 }, (_, i) => ({ id: `q${i}` }));
const at = (minute) => new Date(Date.UTC(2026, 10, 23, 14, minute, 30));

test('one question is due in each five-minute slot', () => {
  const asked = new Set();
  for (let slot = 0; slot < 12; slot++) {
    const due = planSlot({ tasks, asked, now: at(slot * 5) });
    assert.equal(due.length, 1, `slot ${slot}`);
    asked.add(due[0].id);
  }
  assert.equal(asked.size, 12); // every question once in the hour
  assert.deepEqual(planSlot({ tasks, asked, now: at(59) }), []);
});

test('a second run in the same slot asks nothing more', () => {
  const first = planSlot({ tasks, asked: new Set(), now: at(7) });
  assert.equal(first.length, 2); // minute 7 is slot 1, so two are due and none asked yet
  const asked = new Set(first.map((t) => t.id));
  assert.deepEqual(planSlot({ tasks, asked, now: at(9) }), []);
});

test('a late run catches up, within the cap', () => {
  assert.equal(planSlot({ tasks, asked: new Set(), now: at(31) }).length, 7);
  assert.equal(planSlot({ tasks, asked: new Set(), now: at(31), maxPerRun: 3 }).length, 3);
});

test('the order rotates from hour to hour', () => {
  const a = planSlot({ tasks, asked: new Set(), now: new Date(Date.UTC(2026, 10, 23, 14, 0)) })[0].id;
  const b = planSlot({ tasks, asked: new Set(), now: new Date(Date.UTC(2026, 10, 23, 15, 0)) })[0].id;
  assert.notEqual(a, b);
});

test('an hourly schedule asks the whole set at once', () => {
  assert.equal(planSlot({ tasks, asked: new Set(), now: at(17), slotMinutes: 60 }).length, 12);
});

test('asked-this-hour looks only at this model and this hour', () => {
  const rows = [
    { ts: '2026-11-23T14:02:00Z', model: 'm', task: 'q0' },
    { ts: '2026-11-23T13:58:00Z', model: 'm', task: 'q1' },
    { ts: '2026-11-23T14:03:00Z', model: 'other', task: 'q2' },
    null,
  ];
  assert.deepEqual([...askedThisHour(rows, 'm', at(10))], ['q0']);
});
