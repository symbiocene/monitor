// POST /api/subscribe: save an email for "best hours" updates.
import { neon } from '@neondatabase/serverless';
import { ensureTables, handleSubscribe } from './_signup.js';

let ready = null;

export async function POST(request) {
  const sql = neon(process.env.DATABASE_URL);
  ready ||= ensureTables(sql).catch((err) => {
    ready = null;
    throw err;
  });
  ready.catch(() => {}); // awaited inside the handler; this only keeps an early refusal quiet
  try {
    return await handleSubscribe(request, { sql, ready, secret: process.env.PGPASSWORD || 'monitor' });
  } catch (err) {
    console.error('subscribe failed', err);
    return new Response(JSON.stringify({ ok: false, error: 'We could not save your address. Try again in a minute.' }), {
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
}

export function GET() {
  return new Response(JSON.stringify({ ok: false, error: 'Send a POST request.' }), {
    status: 405,
    headers: { 'content-type': 'application/json; charset=utf-8', allow: 'POST' },
  });
}
