#!/usr/bin/env node
// Write a SIMULATED summary so the site can be seen before any real probe
// has run. Nothing here is a measurement. The output is flagged
// "simulated": true and the site shows a banner for as long as it is.
//
// The made-up world: accuracy does not depend on the hour, speed drops in
// peak hours, and there is one bad afternoon so the timeline has an event.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { buildSuite, rng } from '../probe/tasks.mjs';
import { isPeak, summarize } from './aggregate.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DAYS = 28;

const MODELS = [
  { id: 'claude-sonnet-5-5', speed: 71, skill: 0.0 },
  { id: 'claude-opus-5-5', speed: 52, skill: 0.11 },
];

function gauss(r) {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

export function simulateRows(config, now = new Date()) {
  const suite = buildSuite(config);
  const r = rng('sundial-simulation');
  const end = new Date(now.getTime());
  const start = new Date(end.getTime() - DAYS * 24 * 3600 * 1000);
  const badDay = new Date(end.getTime() - 9 * 24 * 3600 * 1000);
  badDay.setUTCHours(15, 17, 0, 0);
  const badFrom = badDay.getTime();
  const badTo = badFrom + 5 * 3600 * 1000;

  const base = new Map();
  for (const t of suite.tasks) base.set(t.id, (t.rung <= 3 ? 0.74 : 0.41) + (r() - 0.5) * 0.16);

  const rows = [];
  const firstHour = Math.floor(start.getTime() / 3600000) * 3600000;
  for (let t = firstHour; t <= end.getTime(); t += 3600 * 1000) {
    const hourIndex = Math.floor(t / 3600000);
    for (const m of MODELS) {
      // One question per five-minute slot, in an order that rotates each hour.
      suite.tasks.forEach((_, slot) => {
        const task = suite.tasks[(slot + hourIndex) % suite.tasks.length];
        const when = t + slot * 5 * 60000 + 20000 + Math.floor(r() * 100000);
        if (when > now.getTime()) return;
        const at = new Date(when);
        const peak = isPeak(at, config.peak);
        const bad = when >= badFrom && when < badTo;
        const row = { v: 1, ts: at.toISOString(), run: `${at.toISOString().replace(/[-:]/g, '').slice(0, 15)}-sim`, runner: 'simulation', suite: suite.version, model: m.id, resolved: m.id, task: task.id, family: task.family, rung: task.rung };
        if (r() < (bad ? 0.22 : 0.004)) {
          rows.push({ ...row, status: 'overloaded', ok: null, detail: 'simulated' });
          return;
        }
        const p = Math.min(0.97, Math.max(0.03, base.get(task.id) + m.skill - (bad ? 0.17 : 0)));
        const outTok = Math.round((task.rung <= 3 ? 900 : 2300) * Math.exp(gauss(r) * 0.25));
        const speed = m.speed * (peak ? 0.86 : 1) * (bad ? 0.7 : 1) * Math.exp(gauss(r) * 0.16);
        const apiMs = Math.round((outTok / speed) * 1000 + 600 + r() * 500);
        rows.push({ ...row, status: 'answered', ok: r() < p, wall_ms: apiMs + 900, api_ms: apiMs, out_tok: outTok, in_tok: 420 });
      });
    }
  }
  const incidents = [
    { name: 'Simulated incident (sample data, not a real event)', impact: 'major', start: new Date(badFrom).toISOString(), end: new Date(badTo).toISOString(), url: null },
  ];
  return { rows, incidents, end };
}

async function main() {
  const config = JSON.parse(await readFile(join(ROOT, 'sundial.config.json'), 'utf8'));
  const { rows, incidents, end } = simulateRows(config);
  const summary = summarize(rows, config, {
    simulated: true,
    generatedAt: end.toISOString(),
    incidents,
    status: { indicator: 'none', description: 'Sample only', fetchedAt: end.toISOString(), url: null, components: [] },
  });
  const target = join(ROOT, 'site', 'data', 'summary.json');
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(summary));
  console.log(`Wrote a SIMULATED summary to ${target} (${rows.length} made-up answers).`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
