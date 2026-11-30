#!/usr/bin/env node
// Turn the raw answer log (data/runs/*.jsonl) into the one file the site
// reads (site/data/summary.json). All times are UTC here; the site shifts
// hours into the reader's own clock.
//
// Every model gets one series for all effort levels together and, when it is
// probed at more than one level, one series per level.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSuite, familyTitle, rungLabel } from '../probe/tasks.mjs';
import { EFFORT_ORDER, effortsOf } from '../probe/plan.mjs';
import { dayInterval, tCrit, welch } from './stats.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// A cell is a bundle of running totals. Three measures (speed in tokens per
// second, reply time in ms, output tokens) each keep a count, a sum and a sum
// of squares, so the site can work out means and their uncertainty.
export const CELL_FIELDS = ['answers', 'right', 'failed', 'speedN', 'speedSum', 'speedSq', 'msN', 'msSum', 'msSq', 'tokN', 'tokSum', 'tokSq'];
const WIDTH = CELL_FIELDS.length;
const newCell = () => new Array(WIDTH).fill(0);
const plus = (a, b) => a.map((v, i) => v + b[i]);
const minus = (a, b) => a.map((v, i) => v - b[i]);

export const METRIC_KEYS = ['acc', 'speed', 'ms', 'tok', 'err'];
const SHARES = new Set(['acc', 'err']);
export const DAY_PARTS = [0, 6, 12, 18]; // four six-hour blocks of the UTC day

const HOURLY_KEPT = 192; // eight days of hourly points
const FEED_KEPT = 120;
const SPARK_DAYS = 14;
const DIST_BINS = 28;

const round = (v, places = 2) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(places)));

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

function add(cell, row, m) {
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

// One reading of a cell, and how many answers it rests on.
function valueOf(key, c) {
  if (key === 'acc') return c[0] ? { v: c[1] / c[0], n: c[0] } : null;
  if (key === 'err') return c[0] + c[2] ? { v: c[2] / (c[0] + c[2]), n: c[0] + c[2] } : null;
  if (key === 'speed') return c[3] ? { v: c[4] / c[3], n: c[3] } : null;
  if (key === 'ms') return c[6] ? { v: c[7] / c[6], n: c[6] } : null;
  return c[9] ? { v: c[10] / c[9], n: c[9] } : null;
}

// How a slice of a day compares with the rest of that day: points for shares,
// a log ratio for the other readings.
function gapWithin(key, part, rest, minPart) {
  const a = valueOf(key, part);
  const b = valueOf(key, rest);
  if (!a || !b || a.n < minPart || b.n < 12) return null;
  if (SHARES.has(key)) return (a.v - b.v) * 100;
  return a.v > 0 && b.v > 0 ? Math.log(a.v / b.v) : null;
}

// Average the per-day gaps. Each day is one observation, so a bad afternoon
// counts once, and anything that shifted a whole day cancels out.
function acrossDays(key, gaps) {
  const r = dayInterval(gaps);
  if (!r) return null;
  const se = (r.hi - r.mean) / tCrit(r.n - 1);
  const show = SHARES.has(key) ? (x) => round(x) : (x) => round((Math.exp(x) - 1) * 100);
  return { d: show(r.mean), lo: show(r.lo), hi: show(r.hi), n: r.n, t: se > 0 ? round(r.mean / se) : 0 };
}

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

// Histograms of the four parts of the day on shared bins, as shares of each part.
function distribution(groups) {
  const all = groups.flat();
  if (all.length < 40) return null;
  const [lo, hi] = quantiles(all, [0.005, 0.995]);
  if (!(hi > lo)) return null;
  const width = (hi - lo) / DIST_BINS;
  return {
    lo: round(lo, 1),
    hi: round(hi, 1),
    parts: groups.map((values) => {
      const bins = new Array(DIST_BINS).fill(0);
      for (const v of values) bins[Math.max(0, Math.min(DIST_BINS - 1, Math.floor((v - lo) / width)))] += 1;
      return bins.map((n) => round(values.length ? n / values.length : 0, 4));
    }),
    medians: groups.map((values) => round(quantiles(values, [0.5])[0], 1)),
  };
}

function newSeries() {
  return {
    first: null,
    last: null,
    total: newCell(),
    how: Array.from({ length: 168 }, newCell),
    dayHours: new Map(),
    hourly: new Map(),
    tasks: new Map(),
    suites: new Map(),
    hod: Array.from({ length: 24 }, () => ({ speed: [], ms: [], tok: [] })),
    partSpeed: [[], [], [], []],
    feed: [],
  };
}

function addRow(sr, row, date, got) {
  if (!sr.first || row.ts < sr.first) sr.first = row.ts;
  if (!sr.last || row.ts > sr.last) sr.last = row.ts;
  const hour = date.getUTCHours();
  add(sr.total, row, got);
  add(sr.how[hourOfWeek(date)], row, got);

  const d = row.ts.slice(0, 10);
  if (!sr.dayHours.has(d)) sr.dayHours.set(d, Array.from({ length: 24 }, newCell));
  add(sr.dayHours.get(d)[hour], row, got);

  const hourKey = row.ts.slice(0, 13);
  if (!sr.hourly.has(hourKey)) sr.hourly.set(hourKey, newCell());
  add(sr.hourly.get(hourKey), row, got);

  if (row.task) {
    let task = sr.tasks.get(row.task);
    if (!task) {
      task = { family: row.family, rung: row.rung, cell: newCell(), days: new Map() };
      sr.tasks.set(row.task, task);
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
    const hod = sr.hod[hour];
    if (got.speed) {
      hod.speed.push(got.speed);
      sr.partSpeed[Math.floor(hour / 6)].push(got.speed);
    }
    if (got.ms) hod.ms.push(got.ms);
    if (got.tok) hod.tok.push(got.tok);
  }

  sr.feed.push({
    t: row.ts,
    q: row.task ?? null,
    e: row.effort ?? null,
    s: row.status,
    ok: row.status === 'answered' ? (row.ok ? 1 : 0) : null,
    ms: got.ms ? Math.round(got.ms) : null,
    tok: got.tok,
  });
  if (sr.feed.length > FEED_KEPT * 4) {
    sr.feed.sort((a, b) => (a.t < b.t ? 1 : -1));
    sr.feed.length = FEED_KEPT;
  }

  if (row.suite && (!sr.suites.has(row.suite) || row.ts < sr.suites.get(row.suite))) sr.suites.set(row.suite, row.ts);
}

function finish(sr, withFeed = true) {
  const dayKeys = [...sr.dayHours.keys()].sort();
  const dayTotals = new Map(dayKeys.map((d) => [d, sr.dayHours.get(d).reduce(plus, newCell())]));

  // Around the clock, all seven days: each hour, and each quarter of the day,
  // against the rest of the same day.
  const hourGaps = Object.fromEntries(METRIC_KEYS.map((k) => [k, Array.from({ length: 24 }, () => [])]));
  const partGaps = Object.fromEntries(METRIC_KEYS.map((k) => [k, Array.from({ length: 4 }, () => [])]));
  for (const d of dayKeys) {
    const hours = sr.dayHours.get(d);
    const total = dayTotals.get(d);
    for (const key of METRIC_KEYS) {
      for (let h = 0; h < 24; h++) {
        const g = gapWithin(key, hours[h], minus(total, hours[h]), 2);
        if (g !== null) hourGaps[key][h].push(g);
      }
      DAY_PARTS.forEach((from, p) => {
        const part = hours.slice(from, from + 6).reduce(plus, newCell());
        const g = gapWithin(key, part, minus(total, part), 6);
        if (g !== null) partGaps[key][p].push(g);
      });
    }
  }

  // Weekend days against weekdays, one value a day.
  const weekend = {};
  for (const key of METRIC_KEYS) {
    const groups = { end: [], week: [] };
    for (const d of dayKeys) {
      const v = valueOf(key, dayTotals.get(d));
      if (!v || v.n < 24) continue;
      const value = SHARES.has(key) ? v.v * 100 : v.v > 0 ? Math.log(v.v) : null;
      if (value === null) continue;
      const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
      (dow === 0 || dow === 6 ? groups.end : groups.week).push(value);
    }
    const w = welch(groups.end, groups.week);
    const show = SHARES.has(key) ? (x) => round(x) : (x) => round((Math.exp(x) - 1) * 100);
    weekend[key] = w && { d: show(w.diff), lo: show(w.lo), hi: show(w.hi), n: [groups.end.length, groups.week.length], t: round(w.t) };
  }

  const hourKeys = [...sr.hourly.keys()].sort();
  const lastDays = dayKeys.slice(-SPARK_DAYS);
  return {
    first: sr.first,
    last: sr.last,
    hours: hourKeys.length,
    total: pack(sr.total),
    how: sr.how.map(pack),
    days: dayKeys.map((d) => ({ d, c: pack(dayTotals.get(d)) })),
    hourly: hourKeys.slice(-HOURLY_KEPT).map((t) => ({ t, c: pack(sr.hourly.get(t)) })),
    hod: sr.hod.map((h) => ({
      speed: quantiles(h.speed, [0.1, 0.5, 0.9]).map((v) => round(v, 1)),
      ms: quantiles(h.ms, [0.1, 0.5, 0.9]).map((v) => (v == null ? null : Math.round(v))),
      tok: quantiles(h.tok, [0.1, 0.5, 0.9]).map((v) => (v == null ? null : Math.round(v))),
    })),
    dist: { speed: distribution(sr.partSpeed) },
    tasks: [...sr.tasks.entries()]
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
      hours: Object.fromEntries(METRIC_KEYS.map((k) => [k, hourGaps[k].map((g) => acrossDays(k, g))])),
      parts: Object.fromEntries(METRIC_KEYS.map((k) => [k, partGaps[k].map((g) => acrossDays(k, g))])),
      weekend,
    },
    feed: withFeed ? sr.feed.sort((a, b) => (a.t < b.t ? 1 : -1)).slice(0, FEED_KEPT) : undefined,
    suites: [...sr.suites.entries()].map(([version, first]) => ({ version, first })).sort((a, b) => (a.first < b.first ? -1 : 1)),
  };
}

// The email sign-up the site shows. Only a secure address is passed on.
export function signupOf(config) {
  const su = config.signup ?? {};
  const https = (v) => (typeof v === 'string' && /^https:\/\//.test(v) ? v : '');
  return { endpoint: https(su.endpoint), consent: String(su.consent ?? '').slice(0, 300), privacyUrl: https(su.privacyUrl) };
}

// A tiny file the site checks once a minute, so it only downloads the full
// summary when something changed.
export const latestOf = (summary) => ({ generatedAt: summary.generatedAt, simulated: summary.simulated });

export function summarize(rows, config, extra = {}) {
  const suite = buildSuite(config);
  const models = new Map();

  for (const row of rows) {
    if (!row || !row.ts || !row.status) continue;
    // A question cut short by the plan's own limit, a sign-in failure, or a
    // model the plan cannot use says nothing about the service. Leave those out.
    if (row.status === 'limit' || row.status === 'auth' || row.status === 'nomodel') continue;
    const date = new Date(row.ts);
    if (Number.isNaN(date.getTime())) continue;
    const id = String(row.resolved || row.model || 'unknown').replace(/\[.*\]$/, '');
    let m = models.get(id);
    if (!m) {
      m = { id, requested: new Set(), series: new Map([['all', newSeries()]]) };
      models.set(id, m);
    }
    if (row.model) m.requested.add(row.model);
    const got = measure(row);
    addRow(m.series.get('all'), row, date, got);
    if (row.effort) {
      if (!m.series.has(row.effort)) m.series.set(row.effort, newSeries());
      addRow(m.series.get(row.effort), row, date, got);
    }
  }

  const rankEffort = (e) => (EFFORT_ORDER.indexOf(e) < 0 ? 99 : EFFORT_ORDER.indexOf(e));
  const out = [];
  for (const m of models.values()) {
    const efforts = [...m.series.keys()].filter((k) => k !== 'all').sort((a, b) => rankEffort(a) - rankEffort(b));
    const series = { all: finish(m.series.get('all')) };
    if (efforts.length > 1) for (const e of efforts) series[e] = finish(m.series.get(e), false);
    out.push({ id: m.id, label: modelLabel(m.id), requested: [...m.requested], efforts, series });
  }

  // Models appear in the order the config lists them, then by volume.
  const listed = config.models ?? [];
  const rank = (m) => {
    const i = listed.findIndex((name) => name === m.id || m.requested.includes(name));
    return i < 0 ? listed.length : i;
  };
  out.sort((a, b) => rank(a) - rank(b) || b.series.all.total[0] - a.series.all.total[0]);

  return {
    schema: 3,
    name: config.name ?? 'Monitor',
    repoUrl: config.repoUrl ?? '',
    siteUrl: config.siteUrl ?? '',
    simulated: Boolean(extra.simulated),
    generatedAt: extra.generatedAt ?? new Date().toISOString(),
    signup: signupOf(config),
    cellFields: CELL_FIELDS,
    dayParts: DAY_PARTS,
    suite: {
      version: suite.version,
      questions: suite.tasks.length,
      efforts: effortsOf(config).filter(Boolean),
      effortMode: config.schedule?.effortMode ?? 'rotate',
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
  const config = JSON.parse(await readFile(join(ROOT, 'monitor.config.json'), 'utf8'));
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
  await writeFile(join(dirname(target), 'latest.json'), JSON.stringify(latestOf(summary)));
  const total = summary.models.reduce((a, m) => a + m.series.all.total[0], 0);
  console.log(`Wrote ${target}: ${summary.models.length} model(s), ${total} graded answers.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
