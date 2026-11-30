import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEmail, handle } from '../worker/subscribe.mjs';

const SITE = 'https://monitor.symbai.studio';
function fakeEnv() {
  const store = new Map();
  return { ALLOWED_ORIGINS: SITE, store, SUBSCRIBERS: { get: async (k) => store.get(k) ?? null, put: async (k, v) => void store.set(k, v) } };
}
const post = (body, { origin = SITE, ip = '203.0.113.9' } = {}) =>
  new Request('https://signup.example/', { method: 'POST', headers: { origin, 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('email addresses are trimmed, lowercased and checked', () => {
  assert.equal(cleanEmail('  Ada@Example.COM '), 'ada@example.com');
  assert.equal(cleanEmail('no-at-sign'), null);
  assert.equal(cleanEmail('a@b'), null);
  assert.equal(cleanEmail(`${'x'.repeat(250)}@example.com`), null);
  assert.equal(cleanEmail(undefined), null);
});

test('a sign-up from the site is stored once, with the wording the person saw', async () => {
  const env = fakeEnv();
  const body = { email: 'Ada@Example.com', timezone: 'Europe/Ljubljana', offsetMinutes: 60, model: 'claude-fable-5-2', source: 'monitor.symbai.studio/', consent: 'We keep your email.' };
  const res = await handle(post(body), env, Date.UTC(2026, 10, 30, 9));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), SITE);
  assert.deepEqual(await res.json(), { ok: true });
  const saved = JSON.parse(env.store.get('sub:ada@example.com'));
  assert.equal(saved.email, 'ada@example.com');
  assert.equal(saved.timezone, 'Europe/Ljubljana');
  assert.equal(saved.offsetMinutes, 60);
  assert.equal(saved.consent, 'We keep your email.');
  assert.equal(saved.createdAt, '2026-11-30T09:00:00.000Z');

  // Signing up again keeps the first date and does not add a second record.
  await handle(post({ ...body, timezone: 'UTC' }), env, Date.UTC(2026, 11, 1, 9));
  const again = JSON.parse(env.store.get('sub:ada@example.com'));
  assert.equal(again.createdAt, '2026-11-30T09:00:00.000Z');
  assert.equal(again.timezone, 'UTC');
  assert.equal([...env.store.keys()].filter((k) => k.startsWith('sub:')).length, 1);
  // The caller's address is never stored in the clear.
  assert.ok(![...env.store.keys(), ...env.store.values()].some((v) => String(v).includes('203.0.113.9')));
});

test('other sites, other methods, bad input and floods are refused', async () => {
  const env = fakeEnv();
  assert.equal((await handle(post({ email: 'a@example.com' }, { origin: 'https://evil.example' }), env)).status, 403);
  assert.equal((await handle(new Request('https://signup.example/', { headers: { origin: SITE } }), env)).status, 405);
  assert.equal((await handle(post({ email: 'not-an-email' }), env)).status, 400);
  assert.equal((await handle(post('{broken'), env)).status, 400);
  assert.equal((await handle(post({ email: 'a@example.com', pad: 'x'.repeat(3000) }), env)).status, 413);
  assert.equal(env.store.size, 0, 'nothing was stored for any refused request');

  const pre = await handle(new Request('https://signup.example/', { method: 'OPTIONS', headers: { origin: SITE } }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-methods'), 'POST');

  const now = Date.UTC(2026, 10, 30, 9);
  for (let i = 0; i < 8; i++) assert.equal((await handle(post({ email: `p${i}@example.com` }), env, now)).status, 200);
  assert.equal((await handle(post({ email: 'p9@example.com' }), env, now)).status, 429);
  assert.equal((await handle(post({ email: 'p9@example.com' }, { ip: '198.51.100.7' }), env, now)).status, 200); // another caller is fine
});

test('odd time zones and offsets are dropped, not stored', async () => {
  const env = fakeEnv();
  await handle(post({ email: 'z@example.com', timezone: '<script>', offsetMinutes: 99999 }), env);
  const saved = JSON.parse(env.store.get('sub:z@example.com'));
  assert.equal(saved.timezone, null);
  assert.equal(saved.offsetMinutes, null);
});
