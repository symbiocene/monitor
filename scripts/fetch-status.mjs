#!/usr/bin/env node
// Copy Anthropic's public status feed into data/status.json so the timeline
// can mark official incidents next to our own readings. This is optional:
// any failure here is logged and the reading carries on without it.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOSTS = (process.env.SUNDIAL_STATUS_HOSTS || 'https://status.claude.com,https://status.anthropic.com').split(',');
const KEEP_DAYS = 120;

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

export function shapeStatus(host, summary, incidents, now = new Date()) {
  const since = now.getTime() - KEEP_DAYS * 24 * 3600 * 1000;
  return {
    fetchedAt: now.toISOString(),
    url: summary?.page?.url || host,
    indicator: summary?.status?.indicator ?? null,
    description: summary?.status?.description ?? null,
    components: (summary?.components ?? [])
      .filter((c) => !c.group)
      .slice(0, 12)
      .map((c) => ({ name: String(c.name ?? '').slice(0, 60), status: c.status ?? 'unknown' })),
    incidents: (incidents?.incidents ?? [])
      .filter((i) => new Date(i.started_at || i.created_at).getTime() >= since)
      .map((i) => ({
        name: String(i.name ?? 'Incident').slice(0, 140),
        impact: i.impact ?? 'none',
        start: i.started_at || i.created_at,
        end: i.resolved_at || null,
        url: i.shortlink || null,
      })),
  };
}

async function main() {
  for (const host of HOSTS) {
    try {
      const [summary, incidents] = await Promise.all([
        getJson(`${host}/api/v2/summary.json`),
        getJson(`${host}/api/v2/incidents.json`),
      ]);
      const shaped = shapeStatus(host, summary, incidents);
      const target = join(ROOT, 'data', 'status.json');
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, JSON.stringify(shaped, null, 1));
      console.log(`Status feed: "${shaped.description}", ${shaped.incidents.length} incident(s) in the last ${KEEP_DAYS} days.`);
      return;
    } catch (err) {
      console.warn(`Status feed not read from ${host}: ${err.message}`);
    }
  }
  console.warn('No status feed reached. The site will show readings without official incidents.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => console.warn(`Status feed skipped: ${err.message}`));
}
