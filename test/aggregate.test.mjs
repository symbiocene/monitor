import test from 'node:test';
import assert from 'node:assert/strict';
import { CELL_FIELDS, hourOfWeek, isPeak, modelLabel, quantiles, summarize } from '../scripts/aggregate.mjs';
import { simulateRows } from '../scripts/simulate.mjs';

const config = { name: 'T', effort: 'medium', models: ['claude-sonnet-5-5'], suite: { seed: 'unit-test', rungs: [3, 5] }, peak: { days: [1, 2, 3, 4, 5], startHourUtc: 13, endHourUtc: 21 } };
const row = (ts, extra = {}) => ({ ts, run: ts.slice(0, 13), model: 'claude-sonnet-5-5', resolved: 'claude-sonnet-5-5', task: 'multiply-3', family: 'multiply', rung: 3, status: 'answered', ok: true, api_ms: 2000, wall_ms: 2500, out_tok: 100, ...extra });
const F = Object.fromEntries(CELL_FIELDS.map((name, i) => [name, i]));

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

test('quantiles interpolate', () => {
  assert.deepEqual(quantiles([1, 2, 3, 4, 5], [0, 0.5, 1]), [1, 3, 5]);
  assert.deepEqual(quantiles([10, 20], [0.25]), [12.5]);
  assert.deepEqual(quantiles([], [0.5]), [null]);
});

test('summary counts answers, failures, time, tokens and speed, and leaves plan-limit rows out', () => {
  const rows = [
    row('2026-11-23T13:17:05Z'),
    row('2026-11-23T13:22:35Z', { ok: false, api_ms: 4000, out_tok: 400 }),
    row('2026-11-23T14:17:05Z', { status: 'overloaded', ok: null }),
    row('2026-11-23T15:17:05Z', { status: 'limit', ok: null }),
    row('2026-11-23T16:17:05Z', { status: 'auth', ok: null }),
  ];
  const s = summarize(rows, config);
  assert.equal(s.schema, 2);
  assert.equal(s.simulated, false);
  assert.equal(s.models.length, 1);
  const m = s.models[0];
  assert.equal(m.label, 'Claude Sonnet 5.5');
  assert.equal(m.total[F.answers], 2);
  assert.equal(m.total[F.right], 1);
  assert.equal(m.total[F.failed], 1);
  assert.equal(m.total[F.speedN], 2);
  assert.equal(m.total[F.speedSum], 150); // 50 + 100 tokens per second
  assert.equal(m.total[F.msSum], 6000);
  assert.equal(m.total[F.tokSum], 500);
  assert.equal(m.total[F.tokSq], 100 * 100 + 400 * 400);
  assert.equal(m.how.length, 168);
  assert.equal(m.how[13][F.answers], 2);
  assert.equal(m.how[14][F.failed], 1);
  assert.equal(m.hours, 2);
  assert.deepEqual(m.hourly.map((h) => h.t), ['2026-11-23T13', '2026-11-23T14']);
  assert.equal(m.days.length, 1);
  assert.equal(m.tasks.length, 1);
  assert.equal(m.tasks[0].label, '5 × 5 digits');
  assert.deepEqual(m.tasks[0].spark, [[2, 1]]);
  assert.deepEqual(m.hod[13].speed, [55, 75, 95]);
  assert.equal(m.feed.length, 3);
  assert.equal(m.feed[0].s, 'overloaded'); // newest first
  assert.equal(m.feed[0].ok, null);
  assert.deepEqual(m.feed[2], { t: '2026-11-23T13:17:05Z', q: 'multiply-3', s: 'answered', ok: 1, ms: 2000, tok: 100 });
  assert.equal(m.tests.acc, null); // one day is not enough for an interval
});

test('models follow the order in the config', () => {
  const rows = [row('2026-11-23T13:00:00Z', { model: 'claude-opus-5-5', resolved: 'claude-opus-5-5' }), row('2026-11-23T13:05:00Z', { model: 'claude-opus-5-5', resolved: 'claude-opus-5-5' }), row('2026-11-23T13:10:00Z')];
  assert.deepEqual(summarize(rows, config).models.map((m) => m.id), ['claude-sonnet-5-5', 'claude-opus-5-5']);
});

test('the simulated world comes back out of the pipeline: flat accuracy, slower peaks', () => {
  const { rows } = simulateRows(config, new Date('2026-11-29T20:40:00Z'));
  const s = summarize(rows, config, { simulated: true });
  assert.equal(s.simulated, true);
  assert.equal(s.models.length, 2);
  for (const m of s.models) {
    assert.ok(m.tests.acc.days >= 15);
    assert.ok(m.tests.acc.lo < 0.5 && m.tests.acc.hi > -3.5, 'accuracy interval sits near zero');
    assert.ok(m.tests.speed.ratio > 0.8 && m.tests.speed.ratio < 0.92, `speed ratio ${m.tests.speed.ratio}`);
    assert.ok(m.tests.speed.hi < 1, 'the speed drop is outside the noise');
    assert.ok(m.tests.tok.lo < 1 && m.tests.tok.hi > 1, 'tokens per answer do not change at peak');
    assert.equal(m.how.reduce((a, c) => a + c[F.answers], 0), m.total[F.answers]);
    assert.equal(m.hourly.length, 192);
    assert.equal(m.tasks.length, 12);
    assert.equal(m.feed.length, 60);
    assert.ok(m.feed[0].t > m.feed[59].t);
    assert.equal(m.dist.speed.peak.length, 28);
    assert.ok(Math.abs(m.dist.speed.quiet.reduce((a, b) => a + b, 0) - 1) < 0.01);
    assert.ok(m.dist.speed.peakMedian < m.dist.speed.quietMedian);
  }
});
