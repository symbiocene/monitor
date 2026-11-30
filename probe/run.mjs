#!/usr/bin/env node
// Ask the questions that are due, grade the answers, and append one line per
// answer to data/runs/<date>.jsonl.
//
//   node probe/run.mjs              ask what is due in this slot of the hour
//   node probe/run.mjs --all        ask the whole question set now
//   node probe/run.mjs --dry-run    print the questions and answers, call nothing
//   node probe/run.mjs --limit 2    with --all: only the first two questions

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSuite } from './tasks.mjs';
import { grade } from './grade.mjs';
import { callClaude, cliVersion, CLI } from './claude.mjs';
import { askedThisHour, effortsOf, jobsForHour, planSlot } from './plan.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const out = { dryRun: false, all: false, limit: null, models: null, outDir: join(ROOT, 'data', 'runs'), config: join(ROOT, 'sundial.config.json') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--all') out.all = true;
    else if (a === '--limit') out.limit = Number(argv[++i]);
    else if (a === '--model') out.models = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--out') out.outDir = resolve(argv[++i]);
    else if (a === '--config') out.config = resolve(argv[++i]);
    else throw new Error(`Unknown option ${a}. Options: --all, --dry-run, --limit N, --model a,b, --out DIR, --config FILE`);
  }
  return out;
}

export async function loadConfig(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function shuffle(arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = await loadConfig(opts.config);
  const suite = buildSuite(config);
  const tasks = opts.limit ? suite.tasks.slice(0, opts.limit) : suite.tasks;
  const models = opts.models ?? config.models ?? [];
  if (!models.length) throw new Error('No models listed in sundial.config.json.');

  if (opts.dryRun) {
    console.log(`Question set ${suite.version}: ${suite.tasks.length} questions\n`);
    for (const t of tasks) {
      console.log(`── ${t.id} (${t.label}) ──\n${t.prompt}\n→ ${t.answer}\n`);
    }
    return 0;
  }

  const version = await cliVersion();
  if (!version) {
    console.error(`Could not run "${CLI}". Install Claude Code first: curl -fsSL https://claude.ai/install.sh | bash`);
    return 2;
  }
  if (process.env.CI && !process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
    console.error('CLAUDE_CODE_OAUTH_TOKEN is not set. Run "claude setup-token" and save the token as a repository secret with that name.');
    return 2;
  }

  await mkdir(opts.outDir, { recursive: true });
  const startedAt = new Date();
  const run = `${startedAt.toISOString().replace(/[-:]/g, '').slice(0, 13)}-${Math.random().toString(36).slice(2, 6)}`;
  const file = join(opts.outDir, `${startedAt.toISOString().slice(0, 10)}.jsonl`);
  const runner = process.env.SUNDIAL_RUNNER || config.runner || 'local';
  const timeoutMs = (config.timeoutSeconds ?? 300) * 1000;
  const exit = 0;

  // What has already been asked this hour, so a rolling run only asks what is due.
  let logged = [];
  if (!opts.all) {
    try {
      logged = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      });
    } catch {
      /* no log for today yet */
    }
  }

  console.log(`Run ${run}: ${opts.all ? 'whole hour' : 'rolling slot'}, ${models.length} model(s), set ${suite.version}, ${version}`);

  const efforts = effortsOf(config);
  const jobs = jobsForHour({ tasks, efforts, mode: config.schedule?.effortMode ?? 'rotate', hourIndex: Math.floor(startedAt.getTime() / 3600000) });

  for (const model of models) {
    const queue = opts.all
      ? jobs
      : planSlot({ jobs, asked: askedThisHour(logged, model, startedAt), now: startedAt, slotMinutes: config.schedule?.slotMinutes ?? 5, maxPerRun: config.schedule?.maxPerRun ?? Infinity });
    if (!queue.length) {
      console.log(`  ${model}: nothing due in this slot.`);
      continue;
    }
    let limitStreak = 0;
    let right = 0;
    let answered = 0;
    for (const { task, effort } of queue) {
      const ts = new Date().toISOString();
      const call = await callClaude({
        prompt: task.prompt,
        model,
        effort,
        systemPrompt: config.systemPrompt,
        flags: config.cliFlags ?? [],
        timeoutMs,
      });
      const row = {
        v: 1,
        ts,
        run,
        runner,
        cli: version,
        effort: effort ?? null,
        suite: suite.version,
        model,
        resolved: call.resolved,
        task: task.id,
        family: task.family,
        rung: task.rung,
        status: call.status,
        ok: null,
        answer: null,
        wall_ms: call.wall_ms,
        api_ms: call.api_ms,
        in_tok: call.in_tok,
        out_tok: call.out_tok,
        cache_read: call.cache_read,
        cost_usd: call.cost_usd,
      };
      if (call.status === 'answered') {
        const g = grade(task, call.text);
        row.ok = g.ok;
        row.answer = g.answer;
        answered++;
        if (g.ok) right++;
        limitStreak = 0;
      } else {
        row.detail = call.detail;
        limitStreak = call.status === 'limit' ? limitStreak + 1 : 0;
      }
      await appendFile(file, JSON.stringify(row) + '\n');
      const mark = call.status !== 'answered' ? call.status.toUpperCase() : row.ok ? 'right' : 'wrong';
      console.log(`  ${model}  ${task.id.padEnd(12)} ${String(effort ?? '').padEnd(7)} ${mark.padEnd(10)} ${String(call.wall_ms).padStart(6)} ms${call.detail ? `  ${call.detail}` : ''}`);

      if (call.status === 'auth') {
        console.error('\nClaude Code could not sign in. Create a fresh token with "claude setup-token" and update the CLAUDE_CODE_OAUTH_TOKEN secret.');
        return 2;
      }
      if (call.status === 'nomodel') {
        console.log(`  ${model}: this Claude plan cannot use this model. Remove it from sundial.config.json or change plan.`);
        break;
      }
      if (limitStreak >= 2) {
        console.log(`  ${model}: the plan's usage limit is reached, skipping the rest of this run.`);
        break;
      }
    }
    console.log(`  ${model}: ${right} of ${answered} right`);
  }
  // Service errors and plan limits are data, not a broken job: only a setup
  // or sign-in problem fails the run.
  return exit;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code ?? 0),
    (err) => {
      console.error(err.message || err);
      process.exit(1);
    },
  );
}
