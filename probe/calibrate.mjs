#!/usr/bin/env node
// Find the rungs that sit near a 50% pass rate for the first model in the
// config, and save them to monitor.config.json. A question the model always
// gets right, or always gets wrong, cannot show a change.
//
// This asks 6 families × 6 rungs × 3 questions = 108 questions, once.
// Run it when you first set up, and again when a new model generation ships.
//
//   node probe/calibrate.mjs            measure and save
//   node probe/calibrate.mjs --check    measure and print, change nothing

import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILY_NAMES, RUNG_COUNT, makeTask, rungLabel } from './tasks.mjs';
import { grade } from './grade.mjs';
import { callClaude, cliVersion } from './claude.mjs';
import { effortsOf } from './plan.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PER_RUNG = 3;

// Pick the rung closest to 50%, then its better neighbour.
export function chooseRungs(rates) {
  const scored = rates.map((p, i) => ({ rung: i + 1, miss: p == null ? 9 : Math.abs(p - 0.5) }));
  const best = scored.reduce((a, b) => (b.miss < a.miss ? b : a));
  const neighbours = scored.filter((s) => Math.abs(s.rung - best.rung) === 1);
  const second = neighbours.reduce((a, b) => (b.miss < a.miss ? b : a), neighbours[0]);
  return [best.rung, second.rung].sort((a, b) => a - b);
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const path = join(ROOT, 'monitor.config.json');
  const config = JSON.parse(await readFile(path, 'utf8'));
  const model = config.models[0];
  const levels = effortsOf(config);
  const effort = levels[Math.floor(levels.length / 2)];
  if (!(await cliVersion())) throw new Error('Claude Code is not installed or not on the PATH.');

  const families = config.suite?.families?.length ? config.suite.families : FAMILY_NAMES;
  const chosen = {};
  console.log(`Calibrating against ${model} at effort ${effort}: ${families.length * RUNG_COUNT * PER_RUNG} questions.\n`);

  for (const family of families) {
    const rates = [];
    for (let rung = 1; rung <= RUNG_COUNT; rung++) {
      let right = 0;
      let answered = 0;
      for (let k = 0; k < PER_RUNG; k++) {
        // Instances 100+ are never part of the hourly question set.
        const task = makeTask(config.suite?.seed ?? 'monitor', family, rung, 100 + k);
        const call = await callClaude({ prompt: task.prompt, model, effort, systemPrompt: config.systemPrompt, flags: config.cliFlags ?? [], timeoutMs: (config.timeoutSeconds ?? 300) * 1000 });
        if (call.status === 'auth' || call.status === 'limit') throw new Error(`Stopped: ${call.detail}`);
        if (call.status !== 'answered') continue;
        answered++;
        if (grade(task, call.text).ok) right++;
      }
      rates.push(answered ? right / answered : null);
      console.log(`  ${family.padEnd(9)} rung ${rung}  ${rungLabel(family, rung).padEnd(20)} ${answered ? `${right}/${answered}` : 'no answer'}`);
    }
    chosen[family] = chooseRungs(rates);
    console.log(`  → ${family}: rungs ${chosen[family].join(' and ')}\n`);
  }

  if (checkOnly) return;
  config.suite = { ...config.suite, rungsByFamily: chosen };
  await writeFile(path, JSON.stringify(config, null, 2) + '\n');
  console.log('Saved to monitor.config.json. The question set has a new version from the next reading on.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
