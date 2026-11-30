import test from 'node:test';
import assert from 'node:assert/strict';
import { CELL_FIELDS, hourOfWeek, modelLabel, quantiles, signupOf, summarize } from '../scripts/aggregate.mjs';
import { simulateRows, simulatedBusy } from '../scripts/simulate.mjs';

const config = { name: 'T', models: ['claude-sonnet-5-5'], efforts: ['low', 'medium', 'high'], suite: { seed: 'unit-test', rungs: [3, 5] } };
const row = (ts, extra = {}) => ({ ts, run: ts.slice(0, 13), model: 'claude-sonnet-5-5', resolved: 'claude-sonnet-5-5', effort: 'medium', task: 'multiply-3', family: 'multiply', rung: 3, status: 'answered', ok: true, api_ms: 2000, wall_ms: 2500, out_tok: 100, ...extra });
const F = Object.fromEntries(CELL_FIELDS.map((name, i) => [name, i]));

test('hour of the week starts on Monday 00:00 UTC', () => {
  assert.equal(hourOfWeek(new Date('2026-11-23T00:10:00Z')), 0); // a Monday
  assert.equal(hourOfWeek(new Date('2026-11-23T13:30:00Z')), 13);
  assert.equal(hourOfWeek(new Date('2026-11-29T23:59:00Z')), 167); // Sunday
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

test('summary counts answers, failures, time, tokens and speed, and leaves out rows that say nothing about the service', () => {
  const rows = [
    row('2026-11-23T13:17:05Z'),
    row('2026-11-23T13:22:35Z', { ok: false, api_ms: 4000, out_tok: 400 }),
    row('2026-11-23T14:17:05Z', { status: 'overloaded', ok: null }),
    row('2026-11-23T15:17:05Z', { status: 'limit', ok: null }),
    row('2026-11-23T16:17:05Z', { status: 'auth', ok: null }),
    row('2026-11-23T16:22:05Z', { status: 'nomodel', ok: null }),
  ];
  const s = summarize(rows, config);
  assert.equal(s.schema, 3);
  assert.equal(s.simulated, false);
  assert.deepEqual(s.suite.efforts, ['low', 'medium', 'high']);
  assert.equal(s.models.length, 1);
  const entry = s.models[0];
  assert.equal(entry.label, 'Claude Sonnet 5.5');
  assert.deepEqual(entry.efforts, ['medium']);
  assert.deepEqual(Object.keys(entry.series), ['all']); // one level needs no breakdown
  const m = entry.series.all;
  assert.equal(m.total[F.answers], 2);
  assert.equal(m.total[F.right], 1);
  assert.equal(m.total[F.failed], 1);
  assert.equal(m.total[F.speedSum], 150); // 50 + 100 tokens per second
  assert.equal(m.total[F.msSum], 6000);
  assert.equal(m.total[F.tokSum], 500);
  assert.equal(m.how[13][F.answers], 2);
  assert.equal(m.how[14][F.failed], 1);
  assert.equal(m.hours, 2);
  assert.deepEqual(m.hourly.map((h) => h.t), ['2026-11-23T13', '2026-11-23T14']);
  assert.equal(m.days.length, 1);
  assert.equal(m.days[0].c[F.answers], 2);
  assert.equal(m.tasks[0].label, '5 × 5 digits');
  assert.deepEqual(m.tasks[0].spark, [[2, 1]]);
  assert.deepEqual(m.hod[13].speed, [55, 75, 95]);
  assert.equal(m.feed.length, 3);
  assert.equal(m.feed[0].s, 'overloaded'); // newest first
  assert.deepEqual(m.feed[2], { t: '2026-11-23T13:17:05Z', q: 'multiply-3', e: 'medium', s: 'answered', ok: 1, ms: 2000, tok: 100 });
  assert.equal(m.tests.hours.acc.length, 24);
  assert.equal(m.tests.hours.acc[13], null); // one day is not enough for an interval
  assert.equal(m.tests.weekend.acc, null);
});

test('effort levels get their own series, in order', () => {
  const rows = [row('2026-11-23T13:00:00Z', { effort: 'high' }), row('2026-11-23T13:05:00Z', { effort: 'low', ok: false }), row('2026-11-23T13:10:00Z', { effort: 'high' })];
  const entry = summarize(rows, config).models[0];
  assert.deepEqual(entry.efforts, ['low', 'high']);
  assert.deepEqual(Object.keys(entry.series), ['all', 'low', 'high']);
  assert.equal(entry.series.all.total[F.answers], 3);
  assert.equal(entry.series.high.total[F.answers], 2);
  assert.equal(entry.series.low.total[F.right], 0);
});

test('only a secure sign-up address reaches the site', () => {
  assert.deepEqual(signupOf({}), { endpoint: '', consent: '', privacyUrl: '' });
  assert.equal(signupOf({ signup: { endpoint: 'http://insecure.example/subscribe' } }).endpoint, '');
  assert.equal(signupOf({ signup: { endpoint: 'javascript:alert(1)' } }).endpoint, '');
  const ok = signupOf({ signup: { endpoint: 'https://signup.example/subscribe', consent: 'We keep your email.', privacyUrl: 'https://example.com/privacy' } });
  assert.deepEqual(ok, { endpoint: 'https://signup.example/subscribe', consent: 'We keep your email.', privacyUrl: 'https://example.com/privacy' });
});

test('models follow the order in the config', () => {
  const rows = [row('2026-11-23T13:00:00Z', { model: 'claude-opus-5-5', resolved: 'claude-opus-5-5' }), row('2026-11-23T13:05:00Z', { model: 'claude-opus-5-5', resolved: 'claude-opus-5-5' }), row('2026-11-23T13:10:00Z')];
  assert.deepEqual(summarize(rows, config).models.map((m) => m.id), ['claude-sonnet-5-5', 'claude-opus-5-5']);
});

test('the simulated world comes back out of the pipeline, around the clock', () => {
  const now = new Date('2026-11-29T20:40:00Z');
  assert.equal(simulatedBusy(new Date('2026-11-23T14:00:00Z')), true);
  assert.equal(simulatedBusy(new Date('2026-11-28T14:00:00Z')), false); // a Saturday
  const { rows } = simulateRows({ ...config, models: ['claude-fable-5-2', 'claude-sonnet-5-5'] }, now);
  const s = summarize(rows, { ...config, models: ['claude-fable-5-2', 'claude-sonnet-5-5'] }, { simulated: true });
  assert.deepEqual(s.models.map((m) => m.id), ['claude-fable-5-2', 'claude-sonnet-5-5']);
  for (const entry of s.models) {
    assert.deepEqual(entry.efforts, ['low', 'medium', 'high']);
    const m = entry.series.all;
    assert.equal(m.how.reduce((a, c) => a + c[F.answers], 0), m.total[F.answers]);
    assert.equal(m.hourly.length, 192);
    assert.equal(m.tasks.length, 12);
    assert.equal(m.feed.length, 120);
    assert.equal(entry.series.low.feed, undefined); // the site filters the model's feed by level
    // Every hour of the day is covered, weekends included.
    assert.ok(m.how.every((c) => c[F.answers] > 0), 'all 168 hours of the week have answers');
    assert.ok(m.tests.hours.speed.every((x) => x && x.n >= 20));
    // Speed dips in the simulated busy hours and nowhere else; accuracy never moves.
    const slow = m.tests.hours.speed.map((x, h) => (x.t <= -3.3 ? h : -1)).filter((h) => h >= 0);
    assert.deepEqual(slow, [13, 14, 15, 16, 17, 18, 19, 20]);
    assert.ok(m.tests.hours.acc.filter((x) => Math.abs(x.t) >= 3.3).length <= 1, 'accuracy shows no hour-of-day pattern');
    assert.ok(m.tests.parts.speed[2].hi < 0, 'the 12:00 to 18:00 block is slower than the rest of its day');
    assert.ok(m.tests.weekend.speed.lo > 0, 'weekends are faster');
    assert.equal(m.dist.speed.parts.length, 4);
    // More effort: more right answers and more tokens.
    const acc = (c) => c[F.right] / c[F.answers];
    const tok = (c) => c[F.tokSum] / c[F.tokN];
    assert.ok(acc(entry.series.high.total) > acc(entry.series.low.total) + 0.1);
    assert.ok(tok(entry.series.high.total) > tok(entry.series.low.total) * 2);
    assert.equal(entry.series.low.total[F.answers] + entry.series.medium.total[F.answers] + entry.series.high.total[F.answers], m.total[F.answers]);
  }
});
