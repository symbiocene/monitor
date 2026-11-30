// Email sign-up for the monitor's "best hours" panel. A Cloudflare Worker
// that keeps one record per address in a Workers KV namespace. Nothing is
// sent from here: export the list and write to it with your own mail tool.
//
// Bindings (see wrangler.toml.example):
//   SUBSCRIBERS      a KV namespace
//   ALLOWED_ORIGINS  comma-separated sites that may post, e.g. https://monitor.symbai.studio

const MAX_BODY = 2048;
const WINDOW_SECONDS = 3600;
const MAX_PER_WINDOW = 8;

export function allowedOrigin(request, env) {
  const origin = request.headers.get('origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : null;
}

export function cleanEmail(raw) {
  const email = String(raw ?? '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null;
}

const cors = (origin) => (origin ? { 'access-control-allow-origin': origin, vary: 'origin' } : {});
const reply = (status, body, origin) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...cors(origin) } });

async function sha256(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function handle(request, env, now = Date.now()) {
  const origin = allowedOrigin(request, env);
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: origin ? 204 : 403,
      headers: origin ? { ...cors(origin), 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' } : {},
    });
  }
  if (request.method !== 'POST') return reply(405, { ok: false, error: 'Send a POST request.' }, origin);
  if (!origin) return reply(403, { ok: false, error: 'This site may not sign people up here.' });

  const text = await request.text();
  if (text.length > MAX_BODY) return reply(413, { ok: false, error: 'The request is too large.' }, origin);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return reply(400, { ok: false, error: 'Send JSON.' }, origin);
  }
  const email = cleanEmail(body && body.email);
  if (!email) return reply(400, { ok: false, error: 'That is not a full email address.' }, origin);

  // At most a few sign-ups an hour from one caller. The caller's address is
  // hashed with a salt and never stored in the clear.
  const caller = request.headers.get('cf-connecting-ip') || 'unknown';
  const bucket = Math.floor(now / 1000 / WINDOW_SECONDS);
  const limitKey = `rl:${(await sha256(`${env.RATE_SALT || 'monitor'}:${caller}`)).slice(0, 24)}:${bucket}`;
  const count = Number((await env.SUBSCRIBERS.get(limitKey)) || 0);
  if (count >= MAX_PER_WINDOW) return reply(429, { ok: false, error: 'Too many sign-ups from here. Try again in an hour.' }, origin);
  await env.SUBSCRIBERS.put(limitKey, String(count + 1), { expirationTtl: WINDOW_SECONDS * 2 });

  const key = `sub:${email}`;
  const earlier = await env.SUBSCRIBERS.get(key);
  const first = earlier ? JSON.parse(earlier).createdAt : null;
  const timezone = String(body.timezone ?? '');
  const record = {
    email,
    timezone: /^[A-Za-z0-9_+\-/]{1,64}$/.test(timezone) ? timezone : null,
    offsetMinutes: Number.isFinite(Number(body.offsetMinutes)) && Math.abs(Number(body.offsetMinutes)) <= 900 ? Number(body.offsetMinutes) : null,
    model: String(body.model ?? '').slice(0, 64),
    source: String(body.source ?? '').slice(0, 120),
    // The wording shown beside the form when this person signed up.
    consent: String(body.consent ?? '').slice(0, 300),
    createdAt: first || new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  await env.SUBSCRIBERS.put(key, JSON.stringify(record));
  return reply(200, { ok: true }, origin);
}

export default { fetch: (request, env) => handle(request, env) };
