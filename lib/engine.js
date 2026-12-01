// The deterministic core: reply handling, seating, tally. Shared by the simulated run (below)
// and the live run (lib/live.js), so both follow exactly the same rules.
import { mail } from './mail.js';

// A guest still unclear after the clarifying email is "counted as not attending". We report that as DECLINED.
export const UNCLEAR_FINAL = 'DECLINED';
export const MAX_REMINDERS = 2;

export const newGuestState = (g, idx) => ({ g, idx, status: 'invited', plus: 0, diet: [], seq: null, reminders: 0, clarified: false, optout: false, unresolved: false, replyCount: 0 });

/**
 * Apply one classified reply to a guest. Mutates `s`; `ctx.seq` orders first "yes" replies.
 * @returns {{action:'clarify'|null, label:string|null}} label = status shown to the UI, action = email to send back
 */
export function applyReply(s, c, ctx) {
  if (s.optout) return { action: null, label: null }; // asked to be left alone: nothing changes, nothing is sent
  s.replyCount++;
  if (c.intent === 'optout') { Object.assign(s, { optout: true, status: 'declined', unresolved: false, plus: 0, diet: [] }); return { action: null, label: 'DECLINED' }; }
  if (c.intent === 'declined') { Object.assign(s, { status: 'declined', unresolved: false, plus: 0, diet: [] }); return { action: null, label: 'DECLINED' }; }
  if (c.intent === 'attending') {
    if (s.status !== 'attending') s.seq = ctx.seq++; // reply order = order of the first "yes"
    Object.assign(s, { status: 'attending', unresolved: false, plus: c.plus_ones, diet: c.dietary });
    return { action: null, label: 'ATTENDING', party: 1 + s.plus };
  }
  if (s.status === 'invited') { s.status = 'unclear'; s.clarified = true; return { action: 'clarify', label: 'CLARIFYING' }; }
  if (s.status === 'unclear') { s.status = 'declined'; s.unresolved = true; return { action: null, label: UNCLEAR_FINAL }; } // still unclear after the clarifying email
  return { action: null, label: null }; // unclear reply from someone who already answered clearly: keep their earlier answer
}

/**
 * The window has closed. Settle everyone and build the emails that follow.
 * @param {object} ev event
 * @param {Iterable<object>} states per-guest states
 */
export function finalize(ev, states) {
  const all = [...states];
  for (const s of all) if (s.status === 'unclear') { s.status = 'declined'; s.unresolved = true; }
  const seated = new Set(); const waitlisted = new Set(); let used = 0;
  // VIPs first, then by order of first "yes". A party that does not fit is waitlisted; a smaller later one may still fit.
  const order = all.filter((s) => s.status === 'attending').sort((a, b) => Number(b.g.vip) - Number(a.g.vip) || a.seq - b.seq);
  for (const s of order) { const party = 1 + s.plus; if (used + party <= ev.capacity) { used += party; seated.add(s.g.id); } else waitlisted.add(s.g.id); }

  const rows = all.map((s) => {
    const status = seated.has(s.g.id) ? 'ATTENDING' : waitlisted.has(s.g.id) ? 'WAITLISTED' : s.status === 'declined' ? 'DECLINED' : 'NO_REPLY';
    return { id: s.g.id, name: s.g.name, email: s.g.email, vip: s.g.vip, status, party: status === 'ATTENDING' ? 1 + s.plus : 0, requestedParty: s.status === 'attending' ? 1 + s.plus : 0, dietary: status === 'ATTENDING' ? s.diet : [], reminders: s.reminders, clarified: s.clarified, optedOut: s.optout, unresolved: s.unresolved };
  });
  const counts = { ATTENDING: 0, WAITLISTED: 0, DECLINED: 0, NO_REPLY: 0 };
  rows.forEach((r) => counts[r.status]++);
  const total = rows.reduce((n, r) => n + r.party, 0);
  const tally = new Map();
  rows.forEach((r) => r.dietary.forEach((d) => tally.set(d.item, (tally.get(d.item) ?? 0) + d.count)));
  const dietary = [...tally].map(([item, count]) => ({ item, count })).sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));
  const lines = rows.map((r) => `${r.id} | ${r.status} | ${r.party}`);
  const finalMail = mail.final(ev, lines, total, dietary, counts);

  // Order matters: the host hears about silent VIPs first, then guests are told, then the final headcount.
  const mails = [];
  for (const r of rows) if (r.vip && r.status === 'NO_REPLY') mails.push({ guestId: r.id, mail: mail.escalation(ev, { ...r }) });
  for (const r of rows) {
    if (r.status === 'ATTENDING') mails.push({ guestId: r.id, mail: mail.confirm(ev, r, r.party) });
    if (r.status === 'WAITLISTED') mails.push({ guestId: r.id, mail: mail.waitlist(ev, r, r.requestedParty) });
  }
  mails.push({ guestId: undefined, mail: finalMail });
  return { rows, counts, total, dietary, lines, mails, final: { subject: finalMail.subject, to: finalMail.to, body: finalMail.body, lines, total, dietary } };
}

// ---------------------------------------------------------------------------------------------
// Simulated run: a whole event on a fake clock (minutes since upload). Used for the demo and tests.
/**
 * @param {{event:object, guests:object[], replies?:{guest_id?:string,email?:string,at:number,text:string}[], classify:Function}} p
 */
export async function runEvent({ event, guests, replies = [], classify }) {
  const W = event.windowMinutes;
  const ev = event;
  const warnings = [];
  const emails = [];
  const timeline = []; // everything the UI animates: emails, replies, status changes
  const send = (t, m, guestId) => { const e = { t, guestId, ...m }; emails.push(e); timeline.push({ type: 'email', ...e }); };

  const st = new Map(guests.map((g, idx) => [g.id, newGuestState(g, idx)]));
  const byEmail = new Map(guests.map((g) => [g.email.toLowerCase(), g.id]));
  const setStatus = (t, id, label, party) => timeline.push({ type: 'status', t, guestId: id, status: label, party: party ?? 0 });

  for (const g of guests) send(0, mail.invite(ev, g), g.id); // everyone is emailed once at t=0

  const inbox = [];
  replies.forEach((r, i) => {
    const id = st.has(String(r.guest_id ?? '').trim()) ? String(r.guest_id).trim() : byEmail.get(String(r.email ?? '').trim().toLowerCase());
    const at = Number(r.at);
    if (!id) return void warnings.push(`Reply ${i + 1} ignored: no guest matches "${r.guest_id ?? r.email ?? ''}".`);
    if (!Number.isFinite(at) || at < 0 || typeof r.text !== 'string' || !r.text.trim()) return void warnings.push(`Reply ${i + 1} from ${id} ignored: it needs a time in minutes and some text.`);
    inbox.push({ key: String(i), id, at, text: r.text, order: i });
  });
  inbox.sort((a, b) => a.at - b.at || a.order - b.order);
  const read = await classify(inbox.map((m) => ({ key: m.key, text: m.text })));

  // Replies come before reminders that fall on the same minute.
  const steps = inbox.map((m) => ({ t: m.at, kind: 'reply', m }));
  for (let k = 1; k <= MAX_REMINDERS; k++) if (k * ev.reminderMinutes < W) steps.push({ t: k * ev.reminderMinutes, kind: 'tick', k });
  steps.sort((a, b) => a.t - b.t || (a.kind === 'reply' ? -1 : 1) - (b.kind === 'reply' ? -1 : 1));

  const ctx = { seq: 0 };
  for (const step of steps) {
    if (step.kind === 'tick') {
      for (const s of st.values()) {
        // Only guests who have never replied are chased; declined, opted-out and clarifying guests are not.
        if (s.status === 'invited' && s.reminders === step.k - 1) { s.reminders++; send(step.t, mail.reminder(ev, s.g, step.k), s.g.id); }
      }
      continue;
    }
    const { m } = step; const s = st.get(m.id); const c = read.get(m.key);
    if (m.at > W) { timeline.push({ type: 'reply', t: m.at, guestId: m.id, text: m.text, parsed: c, late: true }); continue; }
    timeline.push({ type: 'reply', t: m.at, guestId: m.id, text: m.text, parsed: c });
    const r = applyReply(s, c, ctx);
    if (r.action === 'clarify') send(m.at, mail.clarify(ev, s.g), s.g.id);
    if (r.label) setStatus(m.at, s.g.id, r.label, r.party);
  }

  const out = finalize(ev, st.values());
  for (const { guestId, mail: m } of out.mails) send(W, m, guestId);
  for (const r of out.rows) setStatus(W, r.id, r.status, r.party);

  return {
    event: ev, guests: out.rows, emails, timeline, warnings, final: out.final,
    stats: { ...out.counts, total: out.total, capacity: ev.capacity, emailsSent: emails.length, guestEmails: emails.filter((e) => e.guestId).length, escalations: emails.filter((e) => e.kind === 'escalation').length },
  };
}
