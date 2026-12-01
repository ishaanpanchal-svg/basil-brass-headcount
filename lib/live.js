// A real-time run: the same rules as the simulation, driven by the wall clock and real inbound email.
// Everything is a pure-ish function over a plain JSON state, so it can be saved between serverless calls.
import { randomBytes } from 'node:crypto';
import { mail } from './mail.js';
import { applyReply, finalize, newGuestState, MAX_REMINDERS } from './engine.js';
import { isUndeliverable, topReply } from './transport.js';

const MAX_ATTEMPTS = 3;
const STATUS_LABEL = { invited: 'INVITED', attending: 'ATTENDING', declined: 'DECLINED', unclear: 'CLARIFYING' };

export function newRun({ event, guests, now, mode }) {
  const runId = `${event.id}-${randomBytes(3).toString('hex')}`;
  const s = { v: 1, runId, createdAt: now, event, mode, phase: 'running', rounds: 0, ctx: { seq: 0 }, order: guests.map((g) => g.id), guests: {}, outbox: [], replies: [], seen: [], log: [] };
  guests.forEach((g, i) => { s.guests[g.id] = newGuestState(g, i); });
  for (const g of guests) enqueue(s, `invite:${g.id}`, mail.invite(event, g), g.id, now);
  return s;
}

/** Queue an email once. The key makes every send idempotent, so a retried tick can never double-send. */
export function enqueue(s, key, m, guestId, now) {
  if (s.outbox.some((o) => o.key === key)) return false;
  s.outbox.push({ key, to: m.to, subject: m.subject, body: m.body, kind: m.kind, guestId, status: 'pending', attempts: 0, queuedAt: now });
  return true;
}

const note = (s, now, msg) => { s.log.push({ t: now, msg }); if (s.log.length > 200) s.log.shift(); };

/** Send what is queued. Stops at the deadline; whatever is left goes on the next tick. */
export async function flush(s, transport, { deadline = Infinity, now = Date.now() } = {}) {
  for (const o of s.outbox) {
    if (Date.now() > deadline) break;
    if (!(o.status === 'pending' || (o.status === 'failed' && o.attempts < MAX_ATTEMPTS))) continue;
    if (isUndeliverable(o.to)) { Object.assign(o, { status: 'skipped', error: 'reserved/demo domain: cannot receive mail', sentAt: now }); note(s, now, `Skipped ${o.kind} to ${o.to}: demo address`); continue; }
    o.attempts++;
    try { const r = await transport.send(o); Object.assign(o, { status: 'sent', sentAt: Date.now(), messageId: r.messageId, error: undefined }); }
    catch (e) { Object.assign(o, { status: 'failed', error: String(e.message ?? e).slice(0, 200) }); note(s, now, `Send failed (${o.kind} to ${o.to}), attempt ${o.attempts}`); }
  }
}
export const drained = (s) => s.outbox.every((o) => o.status === 'sent' || o.status === 'skipped' || (o.status === 'failed' && o.attempts >= MAX_ATTEMPTS));

/**
 * Move a run forward to `now`.
 * @param inbound replies already matched to this run: [{guestId, text, date, messageId}]
 */
export async function advance(s, { now, inbound = [], classify }) {
  const ev = s.event; const W = ev.windowMinutes; const min = (t) => (t - s.createdAt) / 60000;

  // 1. Replies, oldest first. A reply dated after the window is late and changes nothing.
  const fresh = inbound.filter((m) => !s.seen.includes(m.messageId)).sort((a, b) => a.date - b.date);
  const read = fresh.length ? await classify(fresh.map((m, i) => ({ key: String(i), text: m.text }))) : new Map();
  for (const [i, m] of fresh.entries()) {
    s.seen.push(m.messageId); if (s.seen.length > 1000) s.seen.shift();
    const g = s.guests[m.guestId]; const c = read.get(String(i)); const late = s.phase === 'closed' || min(m.date) > W;
    s.replies.push({ t: m.date, guestId: m.guestId, text: m.text.slice(0, 600), parsed: c, late: late || undefined });
    if (late) { note(s, now, `Late reply from ${m.guestId} ignored`); continue; }
    const r = applyReply(g, c, s.ctx);
    if (r.action === 'clarify') enqueue(s, `clarify:${m.guestId}`, mail.clarify(ev, g.g), m.guestId, now);
  }
  if (s.phase === 'closed') return s;

  // 2. One reminder round at a time, however late the tick is. Only guests who never replied are chased.
  const k = s.rounds + 1;
  if (k <= MAX_REMINDERS && k * ev.reminderMinutes < W && min(now) >= k * ev.reminderMinutes && min(now) < W) {
    s.rounds = k;
    for (const g of Object.values(s.guests)) if (g.status === 'invited' && g.reminders === k - 1) { g.reminders++; enqueue(s, `reminder${k}:${g.g.id}`, mail.reminder(ev, g.g, k), g.g.id, now); }
  }

  // 3. The window closes: seat everyone, tell everyone, send the final headcount to the host.
  if (min(now) >= W) {
    const out = finalize(ev, Object.values(s.guests));
    for (const { guestId, mail: m } of out.mails) enqueue(s, guestId ? `${m.kind}:${guestId}` : 'final', m, guestId, now);
    Object.assign(s, { phase: 'closed', closedAt: now, final: out.final, rows: out.rows, counts: out.counts, total: out.total });
  }
  return s;
}

/**
 * Find which run and guest an incoming email belongs to.
 * 1) it answers one of our Message-IDs, 2) otherwise sender address + [EVENT-ID] in the subject, newest run first.
 */
export function matchMessage(msg, runs) {
  const refs = new Set([...(msg.inReplyTo ?? []), ...(msg.references ?? [])]);
  if (refs.size) for (const r of runs) for (const o of r.outbox) if (o.messageId && refs.has(o.messageId) && o.guestId) return { run: r, guestId: o.guestId };
  const tag = /\[([^\]]+)\]/.exec(msg.subject ?? '')?.[1];
  const sorted = [...runs].sort((a, b) => b.createdAt - a.createdAt);
  const pick = (list) => { for (const r of list) { const g = Object.values(r.guests).find((x) => x.g.email.toLowerCase() === msg.from); if (g) return { run: r, guestId: g.g.id }; } return null; };
  return (tag && pick(sorted.filter((r) => r.event.id === tag))) || pick(sorted);
}

/** Prepare a raw email as a reply: strip the quoted thread. */
export const readableReply = (text) => topReply(text) || '(empty reply)';

const BOUNCE = /mailer-daemon|postmaster|mail delivery subsystem/i;
export const isBounce = (m) => BOUNCE.test(m.from ?? '') || /delivery status notification|undeliverable|delivery failure|returned mail|mail delivery failed/i.test(m.subject ?? '');

/** What the status page and API show. */
export function view(s, now = Date.now()) {
  const W = s.event.windowMinutes; const t = Math.max(0, (now - s.createdAt) / 60000);
  const rows = s.phase === 'closed' ? s.rows : s.order.map((id) => { const g = s.guests[id]; const p = g.status === 'attending' ? 1 + g.plus : 0; return { id, name: g.g.name, email: g.g.email, vip: g.g.vip, status: STATUS_LABEL[g.status], party: p, dietary: g.status === 'attending' ? g.diet : [], reminders: g.reminders, clarified: g.clarified, optedOut: g.optout, bounced: g.bounced || undefined }; });
  const by = (st) => s.outbox.filter((o) => o.status === st).length;
  return {
    ok: true, run_id: s.runId, mode: s.mode, phase: s.phase, event: s.event, started_at: s.createdAt,
    elapsed_minutes: +t.toFixed(1), minutes_left: s.phase === 'closed' ? 0 : +Math.max(0, W - t).toFixed(1), closes_at: s.createdAt + W * 60000,
    guests: rows, final: s.final ?? null,
    emails: s.outbox.map((o) => ({ t: +(((o.sentAt ?? o.queuedAt) - s.createdAt) / 60000).toFixed(1), to: o.to, subject: o.subject, kind: o.kind, guestId: o.guestId, status: o.status, error: o.error, body: ['escalation', 'final'].includes(o.kind) ? o.body : undefined })),
    replies: s.replies.map((r) => ({ t: +((r.t - s.createdAt) / 60000).toFixed(1), guestId: r.guestId, text: r.text, parsed: r.parsed, late: r.late })),
    stats: { sent: by('sent'), pending: by('pending'), failed: by('failed'), skipped: by('skipped'), ...(s.counts ?? {}), total: s.total ?? rows.reduce((n, r) => n + (r.party || 0), 0), capacity: s.event.capacity },
    log: s.log.slice(-30),
  };
}
