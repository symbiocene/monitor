import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSuite } from '../probe/tasks.mjs';
import { buildArgs, childEnv, classifyFailure, parseResult, readCall } from '../probe/claude.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = {
  models: ['claude-sonnet-5-5'],
  effort: 'medium',
  cliFlags: ['--safe-mode', '--no-session-persistence'],
  systemPrompt: 'Answer the question.',
  suite: { seed: 'unit-test', families: ['multiply', 'count'], rungs: [1, 2] },
};

function reading(mode, extraArgs = ['--all'], overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'monitor-'));
  const suite = buildSuite(config);
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...config, ...overrides }));
  writeFileSync(join(dir, 'answers.json'), JSON.stringify(Object.fromEntries(suite.tasks.map((t) => [t.prompt, t.answer]))));
  const res = spawnSync('node', [join(ROOT, 'probe/run.mjs'), '--config', join(dir, 'config.json'), '--out', join(dir, 'runs'), ...extraArgs], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, MONITOR_CLI: join(ROOT, 'test/mock-claude.mjs'), MOCK_MODE: mode, MOCK_ANSWERS: join(dir, 'answers.json'), MOCK_ARGV_LOG: join(dir, 'argv.log') },
  });
  const files = readdirSync(join(dir, 'runs'));
  if (!files.length && !extraArgs.includes('--all')) return { res, rows: [], argv: [], suite, dir };
  const rows = files.flatMap((f) => readFileSync(join(dir, 'runs', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  const argv = readFileSync(join(dir, 'argv.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { res, rows, argv, suite, dir };
}

test('a reading asks every question once and grades it', () => {
  const { res, rows, argv, suite } = reading('right');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((r) => r.task).sort(), suite.tasks.map((t) => t.id).sort());
  for (const r of rows) {
    assert.equal(r.status, 'answered');
    assert.equal(r.ok, true);
    assert.equal(r.resolved, 'claude-sonnet-5-5'); // the model that wrote the answer, not the helper model
    assert.equal(r.api_ms, 1200);
    assert.equal(r.out_tok, 600);
    assert.equal(r.in_tok, 400);
    assert.equal(r.suite, suite.version);
    assert.match(r.ts, /^\d{4}-\d\d-\d\dT/);
  }
  // The prompt must follow -p directly, and --tools "" must be followed by an option.
  for (const a of argv) {
    assert.equal(a[0], '-p');
    assert.match(a[1], /ANSWER: <your answer>$/);
    const i = a.indexOf('--tools');
    assert.equal(a[i + 1], '');
    assert.match(a[i + 2], /^--/);
    assert.equal(a[a.indexOf('--effort') + 1], 'medium');
    assert.equal(a[a.indexOf('--output-format') + 1], 'json');
  }
});

test('with several effort levels, each question is asked once at a dealt level', () => {
  const { res, rows, argv } = reading('right', ['--all'], { effort: undefined, efforts: ['low', 'high'] });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map((r) => r.task)).size, 4);
  assert.deepEqual(rows.map((r) => r.effort).sort(), ['high', 'high', 'low', 'low']);
  assert.deepEqual(argv.map((a) => a[a.indexOf('--effort') + 1]).sort(), ['high', 'high', 'low', 'low']);
});

test('a model the plan cannot use is skipped without failing the job', () => {
  const { res, rows } = reading('nomodel');
  assert.equal(res.status, 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'nomodel');
});

test('a wrong answer is recorded as wrong, not as a failure', () => {
  const { res, rows } = reading('wrong');
  assert.equal(res.status, 0);
  assert.ok(rows.every((r) => r.status === 'answered' && r.ok === false));
});

test('a plan limit stops the run early without failing the job', () => {
  const { res, rows } = reading('limit');
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.status === 'limit' && r.ok === null));
  assert.equal(res.status, 0);
});

test('a rolling run asks only what is due in this slot', () => {
  const dueAt = (minute) => Math.min(4, Math.ceil(((Math.floor(minute / 5) + 1) / 12) * 4));
  const before = dueAt(new Date().getUTCMinutes());
  const { res, rows } = reading('right', []);
  const after = dueAt(new Date().getUTCMinutes());
  assert.equal(res.status, 0, res.stderr);
  assert.ok(rows.length === before || rows.length === after, `asked ${rows.length}, expected ${before} or ${after}`);
  assert.equal(new Set(rows.map((r) => r.task)).size, rows.length);
});

test('a sign-in failure stops at once with exit code 2', () => {
  const { res, rows } = reading('auth');
  assert.equal(res.status, 2);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'auth');
});

test('service errors are recorded and the reading carries on', () => {
  const { rows } = reading('overloaded');
  assert.equal(rows.length, 4);
  assert.ok(rows.every((r) => r.status === 'overloaded'));
});

test('failure sorting', () => {
  assert.equal(classifyFailure('API Error: 529 overloaded_error'), 'overloaded');
  assert.equal(classifyFailure('Claude usage limit reached. Your limit will reset at 3pm'), 'limit');
  assert.equal(classifyFailure('API Error: 429 rate_limit_error'), 'limit');
  assert.equal(classifyFailure('OAuth token has expired'), 'auth');
  assert.equal(classifyFailure('something odd'), 'error');
  assert.equal(classifyFailure('API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-fable-5-2"}}'), 'nomodel');
  assert.equal(classifyFailure('The model claude-fable-5-2 is not available on your plan'), 'nomodel');
});

test('output parsing tolerates log lines and array output', () => {
  assert.equal(parseResult('warming up\n{"type":"result","result":"x"}').result, 'x');
  assert.equal(parseResult('[{"type":"system"},{"type":"result","result":"y"}]').result, 'y');
  assert.equal(parseResult(''), null);
  assert.equal(readCall(null, { wallMs: 5, exitCode: 1, stderr: '', timedOut: true }).status, 'timeout');
});

test('the plan token wins over an API key unless asked otherwise', () => {
  const env = childEnv({ CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 'a' });
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(childEnv({ CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k', MONITOR_USE_API_KEY: '1' }).ANTHROPIC_API_KEY, 'k');
  assert.deepEqual(buildArgs({ prompt: 'q', model: 'm' }).slice(0, 2), ['-p', 'q']);
});
