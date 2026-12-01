// GET /api/unsubscribe?id=<unsubscribe_id>: stop emails to one subscriber.
import { neon } from '@neondatabase/serverless';
import { ensureTables, handleUnsubscribe } from './_signup.js';

let ready = null;

export async function GET(request) {
  const sql = neon(process.env.DATABASE_URL);
  ready ||= ensureTables(sql).catch((err) => {
    ready = null;
    throw err;
  });
  ready.catch(() => {});
  try {
    return await handleUnsubscribe(request, { sql, ready });
  } catch (err) {
    console.error('unsubscribe failed', err);
    return new Response('We could not update your subscription. Try the link again in a minute.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
}
