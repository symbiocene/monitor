import test from 'node:test';
import assert from 'node:assert/strict';
import { hourOfWeek, isPeak, modelLabel, summarize } from '../scripts/aggregate.mjs';
import { simulateRows } from '../scripts/simulate.mjs';

const config = { name: 'T', effort: 'medium', suite: { seed: 'unit-test', rungs: [3, 5] }, peak: { days: [1, 2, 3, 4, 5], startHourUtc: 13, endHourUtc: 21 } };
const row = (ts, extra = {}) => ({ ts, run: ts.slice(0, 13), model: 'claude-sonnet-5-5', resolved: 'claude-sonnet-5-5', family: 'multiply', rung: 3, status: 'answered', ok: true, api_ms: 2000, wall_ms: 2500, out_tok: 100, ...extra });

test('hour of the week starts on Monday 00:00 UTC', () => {
  assert.equal(hourOfWeek(new Date('2026-11-23T00:10:00Z')), 0); // a Monday
  assert.equal(hourOfWeek(new Date('2026-11-23T13:30:00Z')), 13);
  assert.equal(hourOfWeek(new Date('2026-11-29T23:59:00Z')), 167); // Sunday
});

test('peak hours are weekdays 13:00 to 21:00 UTC', () => {
  assert.equal(isPeak(new Date('2026-11-23T13:00:00Z'), config.peak), true);
  assert.equal(isPeak(new Date('2026-11-23T20:59:00Z'), config.peak), true);
  assert.equal(isPeak(new Date('2026-11-23T21:00:00Z'), config.peak), false);
  assert.equal(isPeak(new Date('2026-11-28T15:00:00Z'), config.peak), false); // Saturday
  assert.equal(isPeak(new Date('2026-11-23T02:00:00Z'), { days: [1], startHourUtc: 22, endHourUtc: 4 }), true);
});

test('model names read naturally', () => {
  assert.equal(modelLabel('claude-sonnet-5-5'), 'Claude Sonnet 5.5');
  assert.equal(modelLabel('claude-opus-4-5-20251101'), 'Claude Opus 4.5');
  assert.equal(modelLabel('claude-fable-5-2'), 'Claude Fable 5.2');
});

test('summary counts answers, failures and speed, and leaves plan-limit rows out', () => {
  const rows = [
    row('2026-11-23T13:17:05Z'),
    row('2026-11-23T13:17:35Z', { ok: false }),
    row('2026-11-23T14:17:05Z', { status: 'overloaded', ok: null }),
    row('2026-11-23T15:17:05Z', { status: 'limit', ok: null }),
    row('2026-11-23T16:17:05Z', { status: 'auth', ok: null }),
  ];
  const s = summarize(rows, config);
  assert.equal(s.simulated, false);
  assert.equal(s.models.length, 1);
  const m = s.models[0];
  assert.equal(m.label, 'Claude Sonnet 5.5');
  assert.equal(m.answers, 2);
  assert.equal(m.right, 1);
  assert.equal(m.failed, 1);
  assert.equal(m.speed, 50); // 100 tokens in 2 seconds
  assert.deepEqual(m.how[13].slice(0, 4), [2, 1, 2, 100]);
  assert.equal(m.how[14][7], 1);
  assert.equal(m.how.length, 168);
  assert.equal(m.days.length, 1);
  assert.equal(m.ladder[0].label, '5 × 5 digits');
  assert.equal(m.peakTest, null); // one day is not enough for an interval
});

test('the simulated world comes back out of the pipeline: flat accuracy, slower peaks', () => {
  const { rows } = simulateRows(config, new Date('2026-11-29T20:40:00Z'));
  const s = summarize(rows, config, { simulated: true });
  assert.equal(s.simulated, true);
  assert.equal(s.models.length, 2);
  for (const m of s.models) {
    assert.ok(m.peakTest.days >= 15);
    assert.ok(m.peakTest.lo < 0.5 && m.peakTest.hi > -3.5, 'accuracy interval sits near zero');
    assert.ok(m.speedTest.ratio > 0.8 && m.speedTest.ratio < 0.92, `speed ratio ${m.speedTest.ratio}`);
    assert.ok(m.speedTest.hi < 1, 'the speed drop is outside the noise');
    const cells = m.how.reduce((a, c) => a + c[0], 0);
    assert.equal(cells, m.answers);
  }
});
