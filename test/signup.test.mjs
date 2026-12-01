import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSubscribe, handleUnsubscribe, normalizeEmail } from '../api/_signup.js';

const SITE = 'https://monitor.symbai.studio';
const CONSENT = 'We keep your email and time zone to email you when the best hours change.';

// A stand-in for the database that records each query and plays back the
// rows a real database would return for this handler's statements.
function fakeSql() {
  const attempts = new Map();
  const subscribers = new Map();
  const queries = [];
  const sql = async (strings, ...values) => {
    const q = strings.join('?').replace(/\s+/g, ' ').trim();
    queries.push({ q, values });
    if (q.startsWith('INSERT INTO monitor_signup_attempts')) {
      const [key, nowSec, expired] = values;
      const a = attempts.get(key);
      const count = !a || a.window_start <= expired ? 1 : a.count + 1;
      attempts.set(key, { count, window_start: !a || a.window_start <= expired ? nowSec : a.window_start });
      return [{ count }];
    }
    if (q.startsWith('INSERT INTO monitor_subscribers')) {
      const [email, timezone, offset, model, source, consent, id] = values;
      const before = subscribers.get(email);
      subscribers.set(email, { email, timezone, offset, model, source, consent, id: before ? before.id : id, created: before ? before.created : queries.length, unsubscribed: false });
      return [];
    }
    if (q.startsWith('UPDATE monitor_subscribers')) {
      for (const s of subscribers.values()) if (s.id === values[0]) s.unsubscribed = true;
      return [];
    }
    return [];
  };
  return { sql, attempts, subscribers, queries };
}

const post = (body, { origin = SITE, ip = '203.0.113.9' } = {}) =>
  new Request('https://monitor.symbai.studio/api/subscribe', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': `${ip}, 10.0.0.1` },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const good = { email: '  Ada@Example.COM ', timezone: 'Europe/Ljubljana', offsetMinutes: 60, model: 'claude-fable-5-2', source: 'monitor.symbai.studio/', consent: CONSENT };

test('addresses are trimmed, lowercased and checked', () => {
  assert.equal(normalizeEmail('  Ada@Example.COM '), 'ada@example.com');
  for (const bad of ['no-at-sign', 'a@b', 'a@@b.com', '.a@b.com', 'a..b@c.com', 'a b@c.com', `${'x'.repeat(65)}@c.com`, null, 42]) assert.equal(normalizeEmail(bad), null, String(bad));
});

test('a sign-up from the site is saved once, with the wording the person saw', async () => {
  const db = fakeSql();
  const res = await handleSubscribe(post(good), { sql: db.sql, now: Date.UTC(2026, 11, 1, 9) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  const row = db.subscribers.get('ada@example.com');
  assert.equal(row.timezone, 'Europe/Ljubljana');
  assert.equal(row.offset, 60);
  assert.equal(row.consent, CONSENT);
  assert.match(row.id, /^[0-9a-f-]{36}$/);

  await handleSubscribe(post({ ...good, timezone: 'UTC' }), { sql: db.sql });
  assert.equal(db.subscribers.size, 1);
  assert.equal(db.subscribers.get('ada@example.com').timezone, 'UTC');
  // Values travel as parameters, never inside the query text.
  assert.ok(db.queries.every((q) => !q.q.includes('ada@example.com')));
  // The caller's network address is never stored in the clear.
  assert.ok(![...db.attempts.keys()].some((k) => k.includes('203.0.113.9')));
});

test('other sites, other methods, bad input and scripts are refused or ignored', async () => {
  const db = fakeSql();
  assert.equal((await handleSubscribe(post(good, { origin: 'https://evil.example' }), { sql: db.sql })).status, 403);
  assert.equal((await handleSubscribe(new Request('https://monitor.symbai.studio/api/subscribe', { headers: { origin: SITE } }), { sql: db.sql })).status, 405);
  assert.equal((await handleSubscribe(post({ ...good, email: 'nope' }), { sql: db.sql })).status, 400);
  assert.equal((await handleSubscribe(post('{broken'), { sql: db.sql })).status, 400);
  assert.equal((await handleSubscribe(post({ ...good, pad: 'x'.repeat(3000) }), { sql: db.sql })).status, 413);
  assert.equal((await handleSubscribe(post({ ...good, consent: '' }), { sql: db.sql })).status, 400);
  const bot = await handleSubscribe(post({ ...good, website: 'http://spam.example' }), { sql: db.sql });
  assert.equal(bot.status, 200);
  assert.equal(db.subscribers.size, 0, 'nothing was stored for any of these');
});

test('odd time zones and offsets are dropped, not stored', async () => {
  const db = fakeSql();
  await handleSubscribe(post({ ...good, timezone: '<script>', offsetMinutes: 99999 }), { sql: db.sql });
  const row = db.subscribers.get('ada@example.com');
  assert.equal(row.timezone, null);
  assert.equal(row.offset, null);
});

test('ten tries in ten minutes from one address, then a pause', async () => {
  const db = fakeSql();
  const now = Date.UTC(2026, 11, 1, 9);
  for (let i = 0; i < 10; i++) assert.equal((await handleSubscribe(post({ ...good, email: `p${i}@example.com` }), { sql: db.sql, now })).status, 200);
  assert.equal((await handleSubscribe(post({ ...good, email: 'p10@example.com' }), { sql: db.sql, now })).status, 429);
  assert.equal((await handleSubscribe(post({ ...good, email: 'p10@example.com' }, { ip: '198.51.100.7' }), { sql: db.sql, now })).status, 200);
  assert.equal((await handleSubscribe(post({ ...good, email: 'p11@example.com' }), { sql: db.sql, now: now + 601000 })).status, 200);
});

test('unsubscribe links stop emails and never reveal who is on the list', async () => {
  const db = fakeSql();
  await handleSubscribe(post(good), { sql: db.sql });
  const { id } = db.subscribers.get('ada@example.com');
  const ok = await handleUnsubscribe(new Request(`https://monitor.symbai.studio/api/unsubscribe?id=${id}`), { sql: db.sql });
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /You are unsubscribed/);
  assert.equal(db.subscribers.get('ada@example.com').unsubscribed, true);
  const unknown = await handleUnsubscribe(new Request('https://monitor.symbai.studio/api/unsubscribe?id=00000000-0000-4000-8000-000000000000'), { sql: db.sql });
  assert.equal(unknown.status, 200);
  const broken = await handleUnsubscribe(new Request('https://monitor.symbai.studio/api/unsubscribe?id=abc'), { sql: db.sql });
  assert.equal(broken.status, 400);
});
