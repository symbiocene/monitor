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

// A cell is a bundle of running totals. Three measures (speed in tokens per
// second, reply time in ms, output tokens) each keep a count, a sum and a sum
// of squares, so the site can work out means and their uncertainty.
export const CELL_FIELDS = ['answers', 'right', 'failed', 'speedN', 'speedSum', 'speedSq', 'msN', 'msSum', 'msSq', 'tokN', 'tokSum', 'tokSq'];
const newCell = () => new Array(CELL_FIELDS.length).fill(0);

const HOURLY_KEPT = 192; // eight days of hourly points
const FEED_KEPT = 60;
const SPARK_DAYS = 14;
const DIST_BINS = 28;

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

// What one answer contributes: reply time, output tokens and speed.
export function measure(row) {
  const ms = row.api_ms > 0 ? row.api_ms : row.wall_ms > 0 ? row.wall_ms : null;
  const tok = row.out_tok > 0 ? row.out_tok : null;
  return { ms, tok, speed: ms && tok ? tok / (ms / 1000) : null };
}

function add(cell, row, m = measure(row)) {
  if (row.status !== 'answered') {
    cell[2] += 1;
    return;
  }
  cell[0] += 1;
  if (row.ok) cell[1] += 1;
  if (m.speed) {
    cell[3] += 1;
    cell[4] += m.speed;
    cell[5] += m.speed * m.speed;
  }
  if (m.ms) {
    cell[6] += 1;
    cell[7] += m.ms;
    cell[8] += m.ms * m.ms;
  }
  if (m.tok) {
    cell[9] += 1;
    cell[10] += m.tok;
    cell[11] += m.tok * m.tok;
  }
}

const pack = (c) => [c[0], c[1], c[2], c[3], round(c[4], 1), round(c[5], 1), c[6], Math.round(c[7]), Math.round(c[8]), c[9], Math.round(c[10]), Math.round(c[11])];
const share = (c) => (c[0] ? c[1] / c[0] : null);
const meanSpeed = (c) => (c[3] ? c[4] / c[3] : null);
const meanTok = (c) => (c[9] ? c[10] / c[9] : null);

export function quantiles(values, qs) {
  if (!values.length) return qs.map(() => null);
  const sorted = [...values].sort((a, b) => a - b);
  return qs.map((q) => {
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  });
}

// Two histograms on shared bins, as shares of each group, so peak and quiet
// hours can be laid over each other.
function distribution(peakValues, quietValues) {
  const all = [...peakValues, ...quietValues];
  if (all.length < 20) return null;
  const [lo, hi] = quantiles(all, [0.005, 0.995]);
  if (!(hi > lo)) return null;
  const width = (hi - lo) / DIST_BINS;
  const hist = (values) => {
    const bins = new Array(DIST_BINS).fill(0);
    for (const v of values) bins[Math.max(0, Math.min(DIST_BINS - 1, Math.floor((v - lo) / width)))] += 1;
    return bins.map((n) => round(values.length ? n / values.length : 0, 4));
  };
  return {
    lo: round(lo, 1),
    hi: round(hi, 1),
    peak: hist(peakValues),
    quiet: hist(quietValues),
    peakMedian: round(quantiles(peakValues, [0.5])[0], 1),
    quietMedian: round(quantiles(quietValues, [0.5])[0], 1),
  };
}

export function summarize(rows, config, extra = {}) {
  const peak = config.peak ?? { days: [1, 2, 3, 4, 5], startHourUtc: 13, endHourUtc: 21 };
  const suite = buildSuite(config);
  const models = new Map();

  for (const row of rows) {
    if (!row || !row.ts || !row.status) continue;
    // A question cut short by the plan's own limit, or a sign-in failure, says
    // nothing about the service. Leave those out.
    if (row.status === 'limit' || row.status === 'auth') continue;
    const date = new Date(row.ts);
    if (Number.isNaN(date.getTime())) continue;
    const id = String(row.resolved || row.model || 'unknown').replace(/\[.*\]$/, '');
    let m = models.get(id);
    if (!m) {
      m = {
        id,
        requested: new Set(),
        first: row.ts,
        last: row.ts,
        total: newCell(),
        how: Array.from({ length: 168 }, newCell),
        days: new Map(),
        hourly: new Map(),
        tasks: new Map(),
        suites: new Map(),
        hod: Array.from({ length: 24 }, () => ({ speed: [], ms: [], tok: [] })),
        dist: { speed: { peak: [], quiet: [] }, tok: { peak: [], quiet: [] } },
        feed: [],
      };
      models.set(id, m);
    }
    if (row.model) m.requested.add(row.model);
    if (row.ts < m.first) m.first = row.ts;
    if (row.ts > m.last) m.last = row.ts;

    const got = measure(row);
    const atPeak = isPeak(date, peak);
    add(m.total, row, got);
    add(m.how[hourOfWeek(date)], row, got);

    const d = row.ts.slice(0, 10);
    let day = m.days.get(d);
    if (!day) {
      day = { all: newCell(), peak: newCell(), quiet: newCell() };
      m.days.set(d, day);
    }
    add(day.all, row, got);
    add(atPeak ? day.peak : day.quiet, row, got);

    const hourKey = row.ts.slice(0, 13);
    if (!m.hourly.has(hourKey)) m.hourly.set(hourKey, newCell());
    add(m.hourly.get(hourKey), row, got);

    if (row.task) {
      let task = m.tasks.get(row.task);
      if (!task) {
        task = { family: row.family, rung: row.rung, cell: newCell(), days: new Map() };
        m.tasks.set(row.task, task);
      }
      add(task.cell, row, got);
      if (row.status === 'answered') {
        const td = task.days.get(d) ?? [0, 0];
        td[0] += 1;
        if (row.ok) td[1] += 1;
        task.days.set(d, td);
      }
    }

    if (row.status === 'answered') {
      const hod = m.hod[date.getUTCHours()];
      const group = atPeak ? 'peak' : 'quiet';
      if (got.speed) {
        hod.speed.push(got.speed);
        m.dist.speed[group].push(got.speed);
      }
      if (got.ms) hod.ms.push(got.ms);
      if (got.tok) {
        hod.tok.push(got.tok);
        m.dist.tok[group].push(got.tok);
      }
    }

    m.feed.push({
      t: row.ts,
      q: row.task ?? null,
      s: row.status,
      ok: row.status === 'answered' ? (row.ok ? 1 : 0) : null,
      ms: got.ms ? Math.round(got.ms) : null,
      tok: got.tok,
    });
    if (m.feed.length > FEED_KEPT * 4) {
      m.feed.sort((a, b) => (a.t < b.t ? 1 : -1));
      m.feed.length = FEED_KEPT;
    }

    if (row.suite && (!m.suites.has(row.suite) || row.ts < m.suites.get(row.suite))) m.suites.set(row.suite, row.ts);
  }

  const out = [];
  for (const m of models.values()) {
    const days = [...m.days.entries()].sort(([a], [b]) => (a < b ? -1 : 1));

    // Peak against quiet, one comparison per weekday. Pairing within the day
    // cancels anything that shifted the whole day, such as a model update.
    const accDiffs = [];
    const speedRatios = [];
    const tokRatios = [];
    const pooled = { peak: newCell(), quiet: newCell() };
    for (const [, day] of days) {
      if (day.peak[0] >= 6 && day.quiet[0] >= 6) {
        accDiffs.push((share(day.peak) - share(day.quiet)) * 100);
        for (let i = 0; i < pooled.peak.length; i++) {
          pooled.peak[i] += day.peak[i];
          pooled.quiet[i] += day.quiet[i];
        }
      }
      if (day.peak[3] >= 6 && day.quiet[3] >= 6) speedRatios.push(Math.log(meanSpeed(day.peak) / meanSpeed(day.quiet)));
      if (day.peak[9] >= 6 && day.quiet[9] >= 6) tokRatios.push(Math.log(meanTok(day.peak) / meanTok(day.quiet)));
    }
    const acc = dayInterval(accDiffs);
    const ratioTest = (values, peakValue, quietValue) => {
      const r = dayInterval(values);
      return r && { days: r.n, ratio: round(Math.exp(r.mean), 4), lo: round(Math.exp(r.lo), 4), hi: round(Math.exp(r.hi), 4), peak: round(peakValue, 1), quiet: round(quietValue, 1) };
    };

    const hourKeys = [...m.hourly.keys()].sort();
    const lastDays = days.slice(-SPARK_DAYS).map(([d]) => d);

    out.push({
      id: m.id,
      label: modelLabel(m.id),
      requested: [...m.requested],
      first: m.first,
      last: m.last,
      hours: hourKeys.length,
      total: pack(m.total),
      how: m.how.map(pack),
      days: days.map(([d, day]) => ({ d, c: pack(day.all) })),
      hourly: hourKeys.slice(-HOURLY_KEPT).map((t) => ({ t, c: pack(m.hourly.get(t)) })),
      hod: m.hod.map((h) => ({
        speed: quantiles(h.speed, [0.1, 0.5, 0.9]).map((v) => round(v, 1)),
        ms: quantiles(h.ms, [0.1, 0.5, 0.9]).map((v) => (v == null ? null : Math.round(v))),
        tok: quantiles(h.tok, [0.1, 0.5, 0.9]).map((v) => (v == null ? null : Math.round(v))),
      })),
      dist: {
        speed: distribution(m.dist.speed.peak, m.dist.speed.quiet),
        tok: distribution(m.dist.tok.peak, m.dist.tok.quiet),
      },
      tasks: [...m.tasks.entries()]
        .map(([id, t]) => ({
          id,
          family: t.family,
          title: familyTitle(t.family),
          rung: t.rung,
          label: rungLabel(t.family, t.rung),
          c: pack(t.cell),
          spark: lastDays.map((d) => t.days.get(d) ?? [0, 0]),
        }))
        .sort((a, b) => (a.family === b.family ? a.rung - b.rung : a.title < b.title ? -1 : 1)),
      tests: {
        acc: acc && {
          days: acc.n,
          diff: round(acc.mean),
          lo: round(acc.lo),
          hi: round(acc.hi),
          peak: { answers: pooled.peak[0], right: pooled.peak[1] },
          quiet: { answers: pooled.quiet[0], right: pooled.quiet[1] },
        },
        speed: ratioTest(speedRatios, meanSpeed(pooled.peak), meanSpeed(pooled.quiet)),
        tok: ratioTest(tokRatios, meanTok(pooled.peak), meanTok(pooled.quiet)),
      },
      feed: m.feed.sort((a, b) => (a.t < b.t ? 1 : -1)).slice(0, FEED_KEPT),
      suites: [...m.suites.entries()].map(([version, first]) => ({ version, first })).sort((a, b) => (a.first < b.first ? -1 : 1)),
    });
  }

  // Models appear in the order the config lists them, then by volume.
  const listed = config.models ?? [];
  const rank = (m) => {
    const i = listed.findIndex((name) => name === m.id || m.requested.includes(name));
    return i < 0 ? listed.length : i;
  };
  out.sort((a, b) => rank(a) - rank(b) || b.total[0] - a.total[0]);

  return {
    schema: 2,
    name: config.name ?? 'Sundial',
    repoUrl: config.repoUrl ?? '',
    simulated: Boolean(extra.simulated),
    generatedAt: extra.generatedAt ?? new Date().toISOString(),
    cellFields: CELL_FIELDS,
    peak,
    suite: {
      version: suite.version,
      questions: suite.tasks.length,
      effort: config.effort ?? null,
      slotMinutes: config.schedule?.slotMinutes ?? 5,
    },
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
    status = { indicator: s.indicator, description: s.description, fetchedAt: s.fetchedAt, url: s.url, components: s.components ?? [] };
    incidents = s.incidents ?? [];
  } catch {
    /* the status feed is optional */
  }
  const summary = summarize(rows, config, { status, incidents });
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(summary));
  const total = summary.models.reduce((a, m) => a + m.total[0], 0);
  console.log(`Wrote ${target}: ${summary.models.length} model(s), ${total} graded answers.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
