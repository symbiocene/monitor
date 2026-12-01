#!/usr/bin/env node
// Deploy site/ to Vercel as a static production deployment and attach the
// custom domain. Live data does not need this: the page reads it from the
// repository's data branch. Run it only when the site itself changes.
//
//   VERCEL_TOKEN=... VERCEL_TEAM=team_... node scripts/deploy-vercel.mjs
//
// Optional: VERCEL_PROJECT (default "monitor"), MONITOR_DOMAIN (default
// "monitor.symbai.studio"). Behind a proxy, also set NODE_USE_ENV_PROXY=1.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');
const API = 'https://api.vercel.com';
const TOKEN = process.env.VERCEL_TOKEN;
const TEAM = process.env.VERCEL_TEAM || '';
const PROJECT = process.env.VERCEL_PROJECT || 'monitor';
const DOMAIN = process.env.MONITOR_DOMAIN || 'monitor.symbai.studio';
if (!TOKEN) {
  console.error('Set VERCEL_TOKEN (create one at https://vercel.com/account/tokens).');
  process.exit(2);
}

const headers = { Authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
async function call(method, path, body) {
  const url = `${API}${path}${TEAM ? `${path.includes('?') ? '&' : '?'}teamId=${TEAM}` : ''}`;
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const settings = { framework: null, buildCommand: null, installCommand: null, outputDirectory: null, devCommand: null };
const project = await call('GET', `/v9/projects/${PROJECT}`);
if (project.status === 404) {
  const made = await call('POST', '/v11/projects', { name: PROJECT, ...settings });
  if (!made.data.id) throw new Error(`Could not create the project: ${JSON.stringify(made.data.error)}`);
}

// The site's files go at the root; api/ holds the sign-up functions, which
// Vercel builds with the one dependency listed below.
const files = [];
function walk(dir, base, prefix = '') {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, base, prefix);
    else files.push({ file: prefix + relative(base, full), data: readFileSync(full, 'utf8'), encoding: 'utf-8' });
  }
}
walk(SITE, SITE);
walk(join(ROOT, 'api'), join(ROOT, 'api'), 'api/');
files.push({
  file: 'package.json',
  encoding: 'utf-8',
  data: JSON.stringify({ private: true, type: 'module', engines: { node: '22.x' }, dependencies: { '@neondatabase/serverless': '1.2.0' } }, null, 2),
});
files.push({ file: 'vercel.json', encoding: 'utf-8', data: JSON.stringify({ headers: [{ source: '/data/(.*)', headers: [{ key: 'cache-control', value: 'no-store' }] }] }) });

const dep = await call('POST', '/v13/deployments?forceNew=1', { name: PROJECT, project: PROJECT, target: 'production', files, projectSettings: settings });
if (!dep.data.id) throw new Error(`Deployment refused: ${JSON.stringify(dep.data.error)}`);
let state = 'QUEUED';
for (let i = 0; i < 60 && !['READY', 'ERROR', 'CANCELED'].includes(state); i++) {
  await new Promise((r) => setTimeout(r, 3000));
  state = (await call('GET', `/v13/deployments/${dep.data.id}`)).data.readyState || state;
}
console.log(`Deployment ${dep.data.id}: ${state}`);
if (state !== 'READY') process.exit(1);

const dom = await call('POST', `/v10/projects/${PROJECT}/domains`, { name: DOMAIN });
if (dom.status >= 400 && dom.data.error?.code !== 'domain_already_in_use') console.warn(`Domain: ${JSON.stringify(dom.data.error)}`);
console.log(`Live at https://${DOMAIN}`);
