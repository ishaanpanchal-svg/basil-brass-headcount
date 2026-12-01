// Shared request handling for the API. Never throws: every failure becomes a JSON error and the app keeps running.
import { processRoster } from './pipeline.js';
import { parseRoster, EMAIL_RE } from './roster.js';
import { mail } from './mail.js';
import { getStore } from './store.js';
import { makeTransport, isUndeliverable } from './transport.js';
import { startRun, tick, status, loop, ensureChain } from './tick.js';

const MAX_BYTES = 4 * 1024 * 1024; // Vercel's request body limit is 4.5 MB
/** Ask for the next /api/tick in ~45 s: via QStash if configured (reliable, with retries), else by calling ourselves. */
const spawnFor = (request) => async (seconds = 45) => {
  const origin = process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : new URL(request.url).origin;
  const dest = `${origin}/api/tick?loop=1`;
  try {
    if (process.env.QSTASH_TOKEN) await fetch(`${process.env.QSTASH_URL ?? 'https://qstash.upstash.io'}/v2/publish/${dest}`, { method: 'POST', headers: { authorization: `Bearer ${process.env.QSTASH_TOKEN}`, 'upstash-delay': `${seconds}s`, 'upstash-retries': '3' }, signal: AbortSignal.timeout(8000) });
    else await fetch(dest, { signal: AbortSignal.timeout(2500) });
  } catch { /* the next status poll or upload restarts the chain */ }
};
export const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': '*' };
export const json = (body, status = 200) => new Response(JSON.stringify(body, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
const fail = (status, ...errors) => json({ ok: false, code: 'BAD_REQUEST', errors, emails: [], stats: { guestEmails: 0, emailsSent: 0 } }, status);
const crash = () => json({ ok: false, code: 'SERVER_ERROR', errors: ['Something went wrong while processing the request. Nothing was sent to guests.'], emails: [], stats: { guestEmails: 0, emailsSent: 0 } }, 500);

const asBool = (v) => /^(1|true|yes|on)$/i.test(String(v ?? ''));
function parseReplies(raw) {
  if (raw == null || raw === '') return undefined;
  const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const list = Array.isArray(v) ? v : v?.replies;
  if (!Array.isArray(list)) throw new Error('"replies" must be a JSON array of {guest_id, at, text}.');
  return list;
}
const secretOk = (request, name, env) => {
  const want = env[name]; if (!want) return null; // not configured
  const got = new URL(request.url).searchParams.get('key') ?? request.headers.get('x-secret') ?? (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  return got === want;
};

/** POST /api/run: simulate=true replays a whole event on a fake clock; otherwise a real run starts. */
export async function handleRun(request, deps = {}) {
  try {
    const url = new URL(request.url);
    const type = request.headers.get('content-type') ?? '';
    let bytes; let repliesRaw = url.searchParams.get('replies'); let simulate = url.searchParams.get('simulate'); let seed = url.searchParams.get('seed');

    if (type.includes('multipart/form-data')) {
      const fd = await request.formData();
      const f = fd.get('file') ?? [...fd.values()].find((v) => typeof v !== 'string');
      if (!f || typeof f === 'string') return fail(400, 'No file was uploaded. Send the roster as a multipart field named "file".');
      bytes = Buffer.from(await f.arrayBuffer());
      repliesRaw = fd.get('replies') ?? repliesRaw; simulate = fd.get('simulate') ?? simulate; seed = fd.get('seed') ?? seed;
    } else if (type.includes('application/json')) {
      const b = await request.json();
      if (!b?.file_base64) return fail(400, 'JSON body must contain "file_base64" (the .xlsx file, base64-encoded).');
      bytes = Buffer.from(String(b.file_base64).replace(/^data:[^,]*,/, ''), 'base64');
      repliesRaw = b.replies ?? repliesRaw; simulate = b.simulate ?? simulate; seed = b.seed ?? seed;
    } else {
      bytes = Buffer.from(await request.arrayBuffer()); // raw .xlsx body
    }

    if (!bytes.length) return fail(400, 'The uploaded file is empty.');
    if (bytes.length > MAX_BYTES) return fail(413, 'The file is larger than 4 MB. A roster should be far smaller than this.');
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return fail(415, 'That is not an .xlsx file. Please upload the Excel roster template.');

    let replies;
    try { replies = parseReplies(repliesRaw); } catch (e) { return fail(400, `Could not read "replies": ${e.message}`); }

    // ---- Demo: whole event on a fake clock, nothing is sent.
    if (asBool(simulate)) {
      const n = Number(seed);
      const out = await processRoster({ buffer: bytes, replies, simulate: true, seed: Number.isFinite(n) ? n : 1, ...(deps.classify ? { classify: deps.classify } : {}) });
      return json({ ...out, mode: 'simulation' }, out.ok ? 200 : 422);
    }

    // ---- Real run (emails really go out in live mode; in log mode they are only recorded).
    const transport = deps.transport ?? makeTransport();
    const store = deps.store ?? getStore();
    const roster = await parseRoster(bytes);

    if (!roster.ok) {
      // Tell the host what is wrong, if we know who the host is. Never email a guest.
      const hostOk = roster.hostEmail && EMAIL_RE.test(roster.hostEmail);
      const emails = [];
      if (hostOk) {
        const m = mail.rosterProblem(roster.eventId, roster.hostEmail, roster.errors);
        let state = 'logged';
        if (isUndeliverable(m.to)) state = 'skipped';
        else if (transport.mode === 'live') { try { await transport.send(m); state = 'sent'; } catch { state = 'failed'; } }
        emails.push({ t: 0, to: m.to, subject: m.subject, body: m.body, kind: m.kind, status: state });
      }
      return json({ ok: false, code: 'INVALID_ROSTER', mode: transport.mode, errors: roster.errors, warnings: roster.warnings, emails, stats: { guestEmails: 0, emailsSent: emails.filter((e) => e.status === 'sent').length } }, 422);
    }

    const warnings = [...roster.warnings];
    if (replies || roster.replies) warnings.push('Scripted replies were ignored: a real run only uses replies that arrive by email.');
    if (transport.mode === 'log') warnings.push('LOG-ONLY mode: no email was sent. Set MAIL_MODE=live with Gmail credentials to send for real.');
    if (!store.persistent) warnings.push('No database is configured, so this run will not survive between requests.');
    const run = await startRun({ roster, store, transport });
    if (transport.mode === 'live' && !deps.noChain) await ensureChain({ store, spawn: spawnFor(request) });
    return json({
      ok: true, mode: transport.mode, run_id: run.runId, status_url: `/api/status?id=${encodeURIComponent(run.runId)}`,
      event: roster.event, guests: roster.guests.length,
      [transport.mode === 'live' ? 'emails_sent' : 'emails_logged']: run.outbox.filter((o) => o.status === 'sent').length, emails_queued: run.outbox.filter((o) => o.status === 'pending').length, emails_skipped: run.outbox.filter((o) => o.status === 'skipped').length,
      closes_in_minutes: roster.event.windowMinutes, warnings,
      message: 'Invitations are going out. Reminders, clarifying emails and the final headcount follow automatically on the clock.',
    }, 202);
  } catch (e) {
    return crash();
  }
}

/** GET /api/status?id=... */
export async function handleStatus(request, deps = {}) {
  try {
    const id = new URL(request.url).searchParams.get('id');
    if (!id) return fail(400, 'Add ?id=<run_id> to the URL.');
    const out = await status({ id, store: deps.store ?? getStore(), transport: deps.transport ?? makeTransport(), maybeTick: deps.maybeTick });
    return out ? json(out) : json({ ok: false, code: 'NOT_FOUND', errors: [`No run called "${id}". It may have been started before the last reset.`] }, 404);
  } catch { return crash(); }
}

/** GET|POST /api/tick: called every minute by a scheduler. */
export async function handleTick(request, deps = {}, env = process.env) {
  try {
    if (secretOk(request, 'TICK_SECRET', env) === false) return json({ ok: false, errors: ['Wrong or missing key.'] }, 401);
    const store = deps.store ?? getStore(); const transport = deps.transport ?? makeTransport();
    if (new URL(request.url).searchParams.has('loop')) return json(await loop({ store, transport, spawn: deps.spawn ?? spawnFor(request), ...(deps.classify ? { classify: deps.classify } : {}) }));
    const out = await tick({ store, transport, ...(deps.classify ? { classify: deps.classify } : {}), now: deps.now });
    if (transport.mode === 'live' && !deps.noChain) await ensureChain({ store, spawn: spawnFor(request) });
    return json(out);
  } catch { return crash(); }
}

/** POST /api/inbound: hand us a guest's reply directly (testing, or a mail service that posts webhooks). */
export async function handleInbound(request, deps = {}, env = process.env) {
  try {
    const transport = deps.transport ?? makeTransport();
    const ok = secretOk(request, 'INBOUND_SECRET', env);
    if (ok === false || (ok === null && transport.mode === 'live')) return json({ ok: false, errors: ['Wrong or missing key. In live mode INBOUND_SECRET must be set.'] }, 401);
    const b = await request.json().catch(() => null);
    if (!b || !b.from || typeof b.text !== 'string') return fail(400, 'Send JSON: {"from": "guest@email", "subject": "Re: [EV-01] ...", "text": "their reply"}.');
    await (deps.store ?? getStore()).push('inbound', { from: b.from, subject: b.subject ?? '', text: b.text, date: b.date, messageId: b.messageId, inReplyTo: b.inReplyTo });
    return json({ ok: true, queued: true, note: 'It is processed on the next tick (within a minute).' }, 202);
  } catch { return crash(); }
}
