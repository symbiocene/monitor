#!/usr/bin/env node
// Turn the raw answer log (data/runs/*.jsonl) into the one file the site
// reads (site/data/summary.json). All times are UTC here; the site shifts
// the hour-of-week grid into the reader's own clock.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSuite, familyTitle, rungLabel } from '../probe/tasks.mjs';
import { dayInterval } from './stats.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// One hour-of-week cell, and the order its numbers are stored in.
export const CELL_FIELDS = ['answers', 'right', 'timed', 'speedSum', 'speedSq', 'apiMsSum', 'outTokSum', 'failed'];
const newCell = () => [0, 0, 0, 0, 0, 0, 0, 0];

const round = (v, places = 2) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(places)));

export function isPeak(date, peak) {
  const isoDay = ((date.getUTCDay() + 6) % 7) + 1; // 1 = Monday
  if (!peak.days.includes(isoDay)) return false;
  const h = date.getUTCHours();
  return peak.startHourUtc <= peak.endHourUtc
    ? h >= peak.startHourUtc && h < peak.endHourUtc
    : h >= peak.startHourUtc || h < peak.endHourUtc;
}

export function hourOfWeek(date) {
  return ((date.getUTCDay() + 6) % 7) * 24 + date.getUTCHours(); // 0 = Monday 00:00 UTC
}

export function modelLabel(id) {
  const parts = String(id).replace(/^claude-/, '').split('-').filter((p) => !/^\d{8}$/.test(p));
  const words = [];
  const digits = [];
  for (const p of parts) (/^\d+$/.test(p) ? digits : words).push(p);
  const name = words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  return `Claude ${name}${digits.length ? ` ${digits.join('.')}` : ''}`.trim();
}

function add(cell, row) {
  if (row.status === 'answered') {
    cell[0] += 1;
    if (row.ok) cell[1] += 1;
    const ms = row.api_ms > 0 ? row.api_ms : row.wall_ms;
    if (row.out_tok > 0 && ms > 0) {
      const speed = row.out_tok / (ms / 1000);
      cell[2] += 1;
      cell[3] += speed;
      cell[4] += speed * speed;
    }
    if (ms > 0) cell[5] += ms;
    if (row.out_tok > 0) cell[6] += row.out_tok;
  } else {
    cell[7] += 1;
  }
}

const speedOf = (c) => (c[2] ? c[3] / c[2] : null);
const shareOf = (c) => (c[0] ? c[1] / c[0] : null);

export function summarize(rows, config, extra = {}) {
  const peak = config.peak ?? { days: [1, 2, 3, 4, 5], startHourUtc: 13, endHourUtc: 21 };
  const suite = buildSuite(config);
  const models = new Map();

  for (const row of rows) {
    if (!row || !row.ts || !row.status) continue;
    // A reading cut short by the plan's own limit, or a sign-in failure, says
    // nothing about the service. Leave those out.
    if (row.status === 'limit' || row.status === 'auth') continue;
    const date = new Date(row.ts);
    if (Number.isNaN(date.getTime())) continue;
    const id = String(row.resolved || row.model || 'unknown').replace(/\[.*\]$/, '');
    let m = models.get(id);
    if (!m) {
      m = { id, requested: new Set(), total: newCell(), how: Array.from({ length: 168 }, newCell), days: new Map(), ladder: new Map(), runs: new Map(), suites: new Map(), first: row.ts, last: row.ts };
      models.set(id, m);
    }
    if (row.model) m.requested.add(row.model);
    if (row.ts < m.first) m.first = row.ts;
    if (row.ts > m.last) m.last = row.ts;

    add(m.total, row);
    add(m.how[hourOfWeek(date)], row);

    const d = row.ts.slice(0, 10);
    let day = m.days.get(d);
    if (!day) {
      day = { all: newCell(), peak: newCell(), off: newCell() };
      m.days.set(d, day);
    }
    add(day.all, row);
    add(isPeak(date, peak) ? day.peak : day.off, row);

    if (row.family && row.rung) {
      const key = `${row.family}|${row.rung}`;
      if (!m.ladder.has(key)) m.ladder.set(key, newCell());
      add(m.ladder.get(key), row);
    }

    const runKey = row.run || row.ts.slice(0, 13);
    let run = m.runs.get(runKey);
    if (!run) {
      run = { ts: row.ts, cell: newCell() };
      m.runs.set(runKey, run);
    }
    if (row.ts < run.ts) run.ts = row.ts;
    add(run.cell, row);

    if (row.suite && (!m.suites.has(row.suite) || row.ts < m.suites.get(row.suite))) m.suites.set(row.suite, row.ts);
  }

  const out = [];
  for (const m of models.values()) {
    const days = [...m.days.entries()].sort(([a], [b]) => (a < b ? -1 : 1));

    // Peak against off-peak, one comparison per weekday. Pairing within the
    // day cancels anything that shifted the whole day, such as a model update.
    const accDiffs = [];
    const speedRatios = [];
    const pooled = { peak: newCell(), off: newCell() };
    for (const [, day] of days) {
      if (day.peak[0] >= 6 && day.off[0] >= 6) {
        accDiffs.push((shareOf(day.peak) - shareOf(day.off)) * 100);
        for (let i = 0; i < 8; i++) {
          pooled.peak[i] += day.peak[i];
          pooled.off[i] += day.off[i];
        }
      }
      if (day.peak[2] >= 6 && day.off[2] >= 6) speedRatios.push(Math.log(speedOf(day.peak) / speedOf(day.off)));
    }
    const acc = dayInterval(accDiffs);
    const spd = dayInterval(speedRatios);

    const runs = [...m.runs.values()].sort((a, b) => (a.ts < b.ts ? -1 : 1));
    const lastRun = runs[runs.length - 1];
    const cutoff = new Date(new Date(m.last).getTime() - 24 * 3600 * 1000).toISOString();
    const last24 = newCell();
    for (const r of runs) if (r.ts > cutoff) for (let i = 0; i < 8; i++) last24[i] += r.cell[i];

    const brief = (c) => ({
      answers: c[0],
      right: c[1],
      speed: round(speedOf(c), 1),
      apiMs: c[0] ? Math.round(c[5] / c[0]) : null,
      outTok: c[0] ? Math.round(c[6] / c[0]) : null,
      failed: c[7],
    });

    out.push({
      id: m.id,
      label: modelLabel(m.id),
      requested: [...m.requested],
      first: m.first,
      last: m.last,
      readings: runs.length,
      ...brief(m.total),
      how: m.how.map((c) => [c[0], c[1], c[2], round(c[3], 1), round(c[4], 1), Math.round(c[5]), c[6], c[7]]),
      days: days.map(([d, day]) => ({ d, ...brief(day.all) })),
      ladder: [...m.ladder.entries()]
        .map(([key, c]) => {
          const [family, rung] = key.split('|');
          return { family, title: familyTitle(family), rung: Number(rung), label: rungLabel(family, Number(rung)), answers: c[0], right: c[1] };
        })
        .sort((a, b) => (a.family === b.family ? a.rung - b.rung : a.family < b.family ? -1 : 1)),
      peakTest: acc && {
        days: acc.n,
        diffPts: round(acc.mean),
        lo: round(acc.lo),
        hi: round(acc.hi),
        peak: { answers: pooled.peak[0], right: pooled.peak[1] },
        off: { answers: pooled.off[0], right: pooled.off[1] },
      },
      speedTest: spd && {
        days: spd.n,
        ratio: round(Math.exp(spd.mean), 4),
        lo: round(Math.exp(spd.lo), 4),
        hi: round(Math.exp(spd.hi), 4),
        peakSpeed: round(speedOf(pooled.peak), 1),
        offSpeed: round(speedOf(pooled.off), 1),
      },
      last24: brief(last24),
      lastReading: lastRun && { ts: lastRun.ts, ...brief(lastRun.cell) },
      suites: [...m.suites.entries()].map(([version, first]) => ({ version, first })).sort((a, b) => (a.first < b.first ? -1 : 1)),
    });
  }
  // Models appear in the order the config lists them, then by volume.
  const listed = config.models ?? [];
  const rank = (m) => {
    const i = listed.findIndex((name) => name === m.id || m.requested.includes(name));
    return i < 0 ? listed.length : i;
  };
  out.sort((a, b) => rank(a) - rank(b) || b.answers - a.answers);

  return {
    schema: 1,
    name: config.name ?? 'Sundial',
    repoUrl: config.repoUrl ?? '',
    simulated: Boolean(extra.simulated),
    generatedAt: extra.generatedAt ?? new Date().toISOString(),
    cellFields: CELL_FIELDS,
    peak,
    suite: { version: suite.version, questions: suite.tasks.length, effort: config.effort ?? null },
    models: out,
    status: extra.status ?? null,
    incidents: extra.incidents ?? [],
  };
}

export async function readRows(dir) {
  let files = [];
  try {
    files = (await readdir(dir)).filter((f) => f.endsWith('.jsonl')).sort();
  } catch {
    return [];
  }
  const rows = [];
  for (const f of files) {
    for (const line of (await readFile(join(dir, f), 'utf8')).split('\n')) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        /* skip a damaged line */
      }
    }
  }
  return rows;
}

async function main() {
  const config = JSON.parse(await readFile(join(ROOT, 'sundial.config.json'), 'utf8'));
  const rows = await readRows(join(ROOT, 'data', 'runs'));
  const target = join(ROOT, 'site', 'data', 'summary.json');
  if (!rows.length) {
    console.log('No probe answers in data/runs yet. Leaving site/data/summary.json as it is.');
    return;
  }
  let status = null;
  let incidents = [];
  try {
    const s = JSON.parse(await readFile(join(ROOT, 'data', 'status.json'), 'utf8'));
    status = { indicator: s.indicator, description: s.description, fetchedAt: s.fetchedAt, url: s.url };
    incidents = s.incidents ?? [];
  } catch {
    /* the status feed is optional */
  }
  const summary = summarize(rows, config, { status, incidents });
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(summary));
  const total = summary.models.reduce((a, m) => a + m.answers, 0);
  console.log(`Wrote ${target}: ${summary.models.length} model(s), ${total} graded answers.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
