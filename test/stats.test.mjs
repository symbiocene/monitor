import test from 'node:test';
import assert from 'node:assert/strict';
import { dayInterval, tCrit, wilson } from '../scripts/stats.mjs';

const near = (a, b, tol = 1e-3) => assert.ok(Math.abs(a - b) < tol, `${a} is not within ${tol} of ${b}`);

test('wilson interval matches published values', () => {
  const w = wilson(50, 100);
  near(w.lo, 0.4038);
  near(w.hi, 0.5962);
  const edge = wilson(0, 20);
  assert.equal(edge.lo, 0);
  near(edge.hi, 0.1611);
  assert.equal(wilson(0, 0).p, null);
});

test('t critical values', () => {
  near(tCrit(2), 4.303);
  near(tCrit(20), 2.086);
  near(tCrit(60), 2.0, 0.01);
  near(tCrit(1000), 1.962, 0.01);
});

test('per-day interval', () => {
  const r = dayInterval([1, 2, 3]);
  near(r.mean, 2);
  near(r.hi - r.mean, 4.303 * (1 / Math.sqrt(3)));
  assert.equal(dayInterval([1, 2]), null);
});
