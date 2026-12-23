// netlify/functions/auth.js — the passcode lock
//
// Env: LOG_PASSCODE. While it isn't set, the API is open (as it was before Dec 2026), so a
// missing setting can't lock you out. Netlify applies env changes on the next deploy.
//
//   GET  /api/auth               → { required, ok }
//   POST /api/auth { passcode }  → sets a long-lived HttpOnly cookie on this device
//
// Every data endpoint ends with: exports.handler = require('./auth').guard(exports.handler);
// Changing LOG_PASSCODE signs every device out.
const crypto = require('crypto');

const COOKIE = 'log_auth';
const YEAR = 365 * 24 * 3600;
const passcode = () => (process.env.LOG_PASSCODE || '').trim();
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
// Keyed with the server-only Supabase key, so a leaked cookie can't be used to guess the passcode
const token = () => crypto.createHmac('sha256', process.env.SUPABASE_SERVICE_KEY || 'log').update('log-auth-v1:' + passcode()).digest('hex');
const cookie = () => `${COOKIE}=${token()}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Strict`;

function hasAccess(event) {
  if (!passcode()) return true;
  const h = event.headers || {}, raw = h.cookie || h.Cookie || '';
  const m = raw.match(new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)'));
  return !!m && same(m[1], token());
}
const reply = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers }, body: JSON.stringify(body) });

function guard(handler) {
  const locked = async (event, context) => {
    if (event.httpMethod !== 'OPTIONS' && !hasAccess(event)) return reply(401, { error: 'Passcode needed' }, { 'X-Log-Auth': 'required' });
    const res = await handler(event, context);
    // Opening the app renews the cookie, so a device in use never has to ask again
    if (passcode() && res && /bootstrap/.test(event.path || '')) res.headers = { ...(res.headers || {}), 'Set-Cookie': cookie() };
    return res;
  };
  locked.inner = handler; // for endpoints that call each other on the server, after their own check
  return locked;
}

exports.guard = guard;
exports.handler = async (event) => {
  if (event.httpMethod === 'GET') return reply(200, { required: !!passcode(), ok: hasAccess(event) });
  if (event.httpMethod !== 'POST') return reply(405, { error: 'Method not allowed' });
  if (!passcode()) return reply(200, { ok: true, required: false });
  let tried = '';
  try { tried = String(JSON.parse(event.body || '{}').passcode || '').trim().slice(0, 200); } catch (_) {}
  if (!tried || !same(tried, passcode())) {
    await new Promise(r => setTimeout(r, 1000)); // slows down guessing
    return reply(401, { error: "That's not it. Try again." });
  }
  return reply(200, { ok: true }, { 'Set-Cookie': cookie() });
};
