// Email sign-up for the "best hours" panel. One row per address in the
// project's own Postgres database (the Vercel-connected Neon store
// monitor-signups). Nothing is sent from here.
//
// Files in api/ whose names start with an underscore are not served as
// functions on Vercel; this one holds the logic so it can be tested.

import { createHmac, randomUUID } from 'node:crypto';

export const ALLOWED_ORIGINS = new Set([
  'https://monitor.symbai.studio',
  'https://monitor-sand-ten.vercel.app',
  'https://monitor-samus-projects-29c16fec.vercel.app',
]);
const BODY_LIMIT = 2048;
// Ten tries from one network address in ten minutes.
const WINDOW = 600;
const LIMIT = 10;

const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers });
const refuse = (status, error) => reply(status, { ok: false, error });

export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length < 6 || email.length > 254 || /[\s\x00-\x1f\x7f"(),:;<>[\\\]]/u.test(email)) return null;
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (at < 1 || local.length > 64 || local.includes('@') || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u.test(domain)) return null;
  return email;
}

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

export async function ensureTables(sql) {
  await sql`CREATE TABLE IF NOT EXISTS monitor_subscribers (
    email text PRIMARY KEY,
    timezone text,
    offset_minutes integer,
    model text,
    source text,
    consent text NOT NULL,
    unsubscribe_id uuid NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    unsubscribed_at timestamptz
  )`;
  await sql`CREATE TABLE IF NOT EXISTS monitor_signup_attempts (
    key text PRIMARY KEY,
    count integer NOT NULL,
    window_start bigint NOT NULL
  )`;
}

// `sql` is a tagged-template query function (the Neon driver, or a fake in tests).
export async function handleSubscribe(request, { sql, secret = 'monitor', now = Date.now(), ready = Promise.resolve() } = {}) {
  if (request.method !== 'POST') return refuse(405, 'Send a POST request.');
  const origin = request.headers.get('origin');
  if (!ALLOWED_ORIGINS.has(origin)) return refuse(403, 'Sign up on monitor.symbai.studio.');

  if (Number(request.headers.get('content-length')) > BODY_LIMIT) return refuse(413, 'That request is too large.');
  const raw = await request.text();
  if (raw.length > BODY_LIMIT) return refuse(413, 'That request is too large.');
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return refuse(400, 'That request could not be read.');
  }
  if (!body || typeof body !== 'object') return refuse(400, 'That request could not be read.');
  // A filled hidden field means a script, not a person: answer as if saved, keep nothing.
  if (typeof body.website === 'string' && body.website.trim()) return reply(200, { ok: true });

  const email = normalizeEmail(body.email);
  if (!email) return refuse(400, 'That address doesn’t look right. Check it and try again.');

  await ready;

  // The network address is kept only as a keyed digest, and only for the window.
  const caller = (request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown').split(',')[0].trim();
  const key = createHmac('sha256', secret).update(`signup:${caller}`).digest('hex').slice(0, 32);
  const nowSec = Math.floor(now / 1000);
  const expired = nowSec - WINDOW;
  const [attempt] = await sql`INSERT INTO monitor_signup_attempts (key, count, window_start) VALUES (${key}, 1, ${nowSec})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN monitor_signup_attempts.window_start <= ${expired} THEN 1 ELSE monitor_signup_attempts.count + 1 END,
      window_start = CASE WHEN monitor_signup_attempts.window_start <= ${expired} THEN ${nowSec} ELSE monitor_signup_attempts.window_start END
    RETURNING count`;
  await sql`DELETE FROM monitor_signup_attempts WHERE window_start <= ${expired} AND key <> ${key}`;
  if (attempt && Number(attempt.count) > LIMIT) return refuse(429, 'Too many tries from here. Wait ten minutes and try again.');

  const timezone = /^[A-Za-z0-9_+\-/]{1,64}$/.test(body.timezone ?? '') ? body.timezone : null;
  const offset = Number(body.offsetMinutes);
  const offsetMinutes = Number.isInteger(offset) && Math.abs(offset) <= 900 ? offset : null;
  const consent = text(body.consent, 300);
  if (!consent) return refuse(400, 'That request could not be read.');

  // Signing up again keeps the first date and the unsubscribe link, updates
  // the details, and resubscribes someone who had left.
  await sql`INSERT INTO monitor_subscribers (email, timezone, offset_minutes, model, source, consent, unsubscribe_id)
    VALUES (${email}, ${timezone}, ${offsetMinutes}, ${text(body.model, 64)}, ${text(body.source, 120)}, ${consent}, ${randomUUID()})
    ON CONFLICT (email) DO UPDATE SET
      timezone = EXCLUDED.timezone,
      offset_minutes = EXCLUDED.offset_minutes,
      model = EXCLUDED.model,
      source = EXCLUDED.source,
      consent = EXCLUDED.consent,
      updated_at = now(),
      unsubscribed_at = NULL`;
  return reply(200, { ok: true });
}

const page = (status, title, line) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>` +
      `<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#070706;color:#f5f1e8;font:16px/1.5 system-ui,sans-serif">` +
      `<main style="max-width:32rem;padding:24px"><h1 style="font-size:1.4rem;margin:0 0 8px">${title}</h1><p style="margin:0 0 16px;color:#b0aa9e">${line}</p>` +
      `<a href="https://monitor.symbai.studio" style="color:#ffd68a">Back to Monitor</a></main></body>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );

// Each email carries a link with the subscriber's unsubscribe_id.
export async function handleUnsubscribe(request, { sql, ready = Promise.resolve() } = {}) {
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return page(400, 'That link is not complete', 'Open the unsubscribe link from the email again, or copy all of it.');
  }
  await ready;
  await sql`UPDATE monitor_subscribers SET unsubscribed_at = now(), updated_at = now() WHERE unsubscribe_id = ${id} AND unsubscribed_at IS NULL`;
  // The same answer whether or not the link matched anyone.
  return page(200, 'You are unsubscribed', 'You will not get any more emails from Monitor. Signing up again turns them back on.');
}
