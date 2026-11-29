import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { buildSuite, FAMILY_NAMES, RUNG_COUNT, makeTask } from '../probe/tasks.mjs';

const config = { suite: { seed: 'unit-test', rungs: [3, 5] } };
const every = (family) => Array.from({ length: RUNG_COUNT }, (_, i) => makeTask('unit-test', family, i + 1));

test('the question set is the same every time it is built', () => {
  const a = buildSuite(config);
  const b = buildSuite(config);
  assert.equal(a.tasks.length, FAMILY_NAMES.length * 2);
  assert.match(a.version, /^[0-9a-f]{8}$/);
  assert.deepEqual(a, b);
  assert.notEqual(buildSuite({ suite: { seed: 'other', rungs: [3, 5] } }).version, a.version);
});

test('per-family rungs override the default rungs', () => {
  const s = buildSuite({ suite: { seed: 'x', families: ['multiply', 'count'], rungs: [3, 5], rungsByFamily: { count: [1, 2, 6] } } });
  assert.deepEqual(s.tasks.map((t) => t.id), ['multiply-3', 'multiply-5', 'count-1', 'count-2', 'count-6']);
});

test('every question ends by asking for an ANSWER line', () => {
  for (const f of FAMILY_NAMES) for (const t of every(f)) assert.match(t.prompt, /ANSWER: <your answer>$/);
});

test('multiply: the stored answer is the real product', () => {
  for (const t of every('multiply')) {
    const [, a, b] = t.prompt.match(/(\d+) × (\d+)/);
    assert.equal((BigInt(a) * BigInt(b)).toString(), t.answer);
  }
});

test('count: the stored answer matches a recount of the string', () => {
  for (const t of every('count')) {
    const [, letter] = t.prompt.match(/letter "(\w)"/);
    const str = t.prompt.split('\n\n')[1];
    assert.equal(String([...str].filter((c) => c === letter).length), t.answer);
  }
});

test('shuffle: replaying the swaps from the text gives the stored order', () => {
  for (const t of every('shuffle')) {
    const row = t.prompt.match(/this order: ([A-Z ]+)\./)[1].split(' ');
    for (const [, i, j] of t.prompt.matchAll(/swap positions (\d+) and (\d+)/g)) {
      [row[i - 1], row[j - 1]] = [row[j - 1], row[i - 1]];
    }
    assert.equal(row.join(''), t.answer);
  }
});

test('path: an independent all-pairs search agrees with the stored distance', () => {
  for (const t of every('path')) {
    const n = Number(t.prompt.match(/^(\d+) towns/)[1]);
    const d = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)));
    for (const [, a, b, w] of t.prompt.matchAll(/^([A-Z])–([A-Z]): (\d+)$/gm)) {
      const i = a.charCodeAt(0) - 65;
      const j = b.charCodeAt(0) - 65;
      d[i][j] = d[j][i] = Math.min(d[i][j], Number(w));
    }
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) d[i][j] = Math.min(d[i][j], d[i][k] + d[k][j]);
    assert.ok(Number.isFinite(d[0][n - 1]), 'the two towns are connected');
    assert.equal(String(d[0][n - 1]), t.answer);
  }
});

test('register: replaying the written steps gives the stored values', () => {
  for (const t of every('register')) {
    let [, a, b, c] = t.prompt.match(/a = (\d+), b = (\d+), c = (\d+)/).map(Number);
    for (const line of t.prompt.split('\n')) {
      let m;
      if ((m = line.match(/^\d+\. a = \(a × (\d+) \+ b\) mod 97$/))) a = (a * Number(m[1]) + b) % 97;
      else if ((m = line.match(/^\d+\. b = \(b \+ c × (\d+)\) mod 89$/))) b = (b + c * Number(m[1])) % 89;
      else if (/^\d+\. c = \(c \+ a\) mod 83$/.test(line)) c = (c + a) % 83;
      else if (/^\d+\. swap a and b$/.test(line)) [a, b] = [b, a];
      else if (/^\d+\. swap b and c$/.test(line)) [b, c] = [c, b];
      else if ((m = line.match(/^\d+\. if a is odd, c = \(c \+ (\d+)\) mod 83; otherwise b = \(b × 2 \+ 1\) mod 89$/))) {
        if (a % 2 === 1) c = (c + Number(m[1])) % 83;
        else b = (b * 2 + 1) % 89;
      } else assert.ok(!/^\d+\. /.test(line), `unrecognised step: ${line}`);
    }
    assert.equal(`${a},${b},${c}`, t.answer);
  }
});

test('trace: real Python prints the stored answer', (ctx) => {
  if (spawnSync('python3', ['--version']).status !== 0) return ctx.skip('python3 is not installed');
  for (const t of every('trace')) {
    const code = t.prompt.split('\n\n')[1];
    const run = spawnSync('python3', ['-I', '-c', code], { encoding: 'utf8' });
    assert.equal(run.stdout.trim(), t.answer);
  }
});
