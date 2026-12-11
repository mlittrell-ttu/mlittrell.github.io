// Teach Apps contact form.
// Receives the form from teachapps.org/contact.html and emails it to Michael.
// The destination address is set on the EMAIL binding in Cloudflare, not here,
// so it never appears in the site or this code.
// Each request logs one line (sent, dropped or refused) without the message text.

// raw.githack.com is allowed while testing branches; remove it after launch.
const ALLOWED_ORIGINS = ['https://teachapps.org', 'https://www.teachapps.org', 'null', 'https://raw.githack.com'];
const TOPICS = { problem: 'A problem', idea: 'An app idea', other: 'Something else' };
const MIN_SECONDS = 3;        // people take longer than this to write a message
const WAIT_SECONDS = 60;      // one message per visitor per minute

function reply(status, body, origin) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  if (ALLOWED_ORIGINS.includes(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(JSON.stringify(body), { status, headers });
}
const clean = (v, max) => String(v || '').replace(/\r/g, '').trim().slice(0, max);
const looksLikeEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return reply(204, {}, origin);
    if (request.method !== 'POST') return reply(405, { ok: false, error: 'Use the form on teachapps.org/contact.html.' }, origin);
    if (!ALLOWED_ORIGINS.includes(origin)) { console.log('refused: wrong origin', origin); return reply(403, { ok: false, error: 'Please send this from teachapps.org.' }, origin); }

    let form;
    try { form = await request.formData(); } catch { return reply(400, { ok: false, error: 'That message could not be read.' }, origin); }

    // Spam checks. Bots fill in the hidden "website" field and submit instantly.
    if (clean(form.get('website'), 200)) { console.log('dropped: hidden field filled (bot)'); return reply(200, { ok: true }, origin); }
    const started = Number(form.get('started')) || 0;
    if (!started || Date.now() - started < MIN_SECONDS * 1000) { console.log('dropped: sent too fast', Date.now() - started, 'ms'); return reply(200, { ok: true }, origin); }

    const topic = TOPICS[clean(form.get('topic'), 20)] || TOPICS.other;
    const app = clean(form.get('app'), 100);
    const message = clean(form.get('message'), 5000);
    const email = clean(form.get('email'), 200);
    if (message.length < 5) { console.log('refused: empty message'); return reply(400, { ok: false, error: 'Please write a message first.' }, origin); }
    if (email && !looksLikeEmail(email)) return reply(400, { ok: false, error: 'That email address does not look right.' }, origin);

    // One message per visitor per minute, tracked in the edge cache.
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const key = new Request('https://contact-limit.teachapps.org/' + encodeURIComponent(ip));
    const cache = caches.default;
    if (await cache.match(key)) { console.log('refused: rate limit'); return reply(429, { ok: false, error: 'Thanks! Please wait a minute before sending another message.' }, origin); }

    const subject = `Teach Apps: ${topic}${app ? ' (' + app + ')' : ''}`;
    const text = [
      `Topic: ${topic}`,
      `App: ${app || 'not given'}`,
      `Reply to: ${email || 'no email given'}`,
      '',
      message,
      '',
      '-- Sent from the contact form on teachapps.org',
    ].join('\n');

    let result;
    try {
      result = await env.EMAIL.send({
        from: { email: 'contact-form@teachapps.org', name: 'Teach Apps contact form' },
        to: env.TO_ADDRESS,
        replyTo: email || undefined,
        subject,
        text,
      });
    } catch (e) {
      console.log('send failed', e && e.code, e && e.message);
      return reply(502, { ok: false, error: 'The message could not be sent. Please try again later.' }, origin);
    }

    console.log('sent', topic, app || '-', email ? 'with reply email' : 'no reply email', result && result.messageId);
    ctx.waitUntil(cache.put(key, new Response('1', { headers: { 'Cache-Control': `max-age=${WAIT_SECONDS}` } })));
    return reply(200, { ok: true }, origin);
  },
};
