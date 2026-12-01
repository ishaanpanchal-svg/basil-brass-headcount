// The deterministic core: timers, reminders, clarifications, seating, tally.
// It runs on a simulated clock (minutes since upload), so a two-hour event can be replayed in a second.
// The only non-deterministic input is the classifier, which is injected.
import { mail } from './mail.js';

// A guest still unclear after the clarifying email is "counted as not attending". We report that as DECLINED.
export const UNCLEAR_FINAL = 'DECLINED';
const MAX_REMINDERS = 2;

/**
 * @param {{event:object, guests:object[], replies?:{guest_id?:string,email?:string,at:number,text:string}[], classify:Function}} p
 */
export async function runEvent({ event, guests, replies = [], classify }) {
  const W = event.windowMinutes;
  const ev = event;
  const warnings = [];
  const emails = [];
  const timeline = []; // everything the UI animates: emails, replies, status changes
  const send = (t, m, guestId) => {
    const e = { t, guestId, ...m };
    emails.push(e);
    timeline.push({ type: 'email', ...e });
  };

  const st = new Map(guests.map((g, idx) => [g.id, { g, idx, status: 'invited', plus: 0, diet: [], seq: null, reminders: 0, clarified: false, optout: false, unresolved: false, replyCount: 0 }]));
  const byEmail = new Map(guests.map((g) => [g.email.toLowerCase(), g.id]));
  const setStatus = (t, s, label, party) => timeline.push({ type: 'status', t, guestId: s.g.id, status: label, party: party ?? 0 });

  // 1. Everyone is emailed once at t=0.
  for (const g of guests) send(0, mail.invite(ev, g), g.id);

  // 2. Resolve who each scripted reply belongs to, then read them all in one batch.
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

  // 3. Walk the clock. Replies come before reminders that fall on the same minute.
  const steps = inbox.map((m) => ({ t: m.at, kind: 'reply', m }));
  for (let k = 1; k <= MAX_REMINDERS; k++) if (k * ev.reminderMinutes < W) steps.push({ t: k * ev.reminderMinutes, kind: 'tick', k });
  steps.sort((a, b) => a.t - b.t || (a.kind === 'reply' ? -1 : 1) - (b.kind === 'reply' ? -1 : 1));

  let seq = 0;
  for (const step of steps) {
    if (step.kind === 'tick') {
      for (const s of st.values()) {
        // Only guests who have never replied are chased; declined, opted-out and clarifying guests are not.
        if (s.status === 'invited' && s.reminders === step.k - 1) { s.reminders++; send(step.t, mail.reminder(ev, s.g, step.k), s.g.id); }
      }
      continue;
    }
    const { m } = step;
    const s = st.get(m.id);
    const c = read.get(m.key);
    if (m.at > W) { timeline.push({ type: 'reply', t: m.at, guestId: m.id, text: m.text, parsed: c, late: true }); continue; }
    timeline.push({ type: 'reply', t: m.at, guestId: m.id, text: m.text, parsed: c });
    if (s.optout) continue; // asked to be left alone: nothing changes, nothing is sent
    s.replyCount++;
    if (c.intent === 'optout') {
      s.optout = true; s.status = 'declined'; s.unresolved = false; s.plus = 0; s.diet = [];
      setStatus(m.at, s, 'DECLINED');
    } else if (c.intent === 'declined') {
      s.status = 'declined'; s.unresolved = false; s.plus = 0; s.diet = [];
      setStatus(m.at, s, 'DECLINED');
    } else if (c.intent === 'attending') {
      if (s.status !== 'attending') s.seq = seq++; // reply order = order of the first "yes"
      s.status = 'attending'; s.unresolved = false; s.plus = c.plus_ones; s.diet = c.dietary;
      setStatus(m.at, s, 'ATTENDING', 1 + s.plus);
    } else if (s.status === 'invited') {
      s.status = 'unclear'; s.clarified = true;
      send(m.at, mail.clarify(ev, s.g), s.g.id);
      setStatus(m.at, s, 'CLARIFYING');
    } else if (s.status === 'unclear') {
      s.status = 'declined'; s.unresolved = true; // still unclear after the clarifying email
      setStatus(m.at, s, UNCLEAR_FINAL);
    } // unclear reply from someone who already answered clearly: keep their earlier answer
  }

  // 4. The window closes. Settle everyone.
  for (const s of st.values()) if (s.status === 'unclear') { s.status = 'declined'; s.unresolved = true; }
  const seated = new Set();
  const waitlisted = new Set();
  let used = 0;
  const order = [...st.values()].filter((s) => s.status === 'attending').sort((a, b) => Number(b.g.vip) - Number(a.g.vip) || a.seq - b.seq);
  for (const s of order) {
    const party = 1 + s.plus;
    if (used + party <= ev.capacity) { used += party; seated.add(s.g.id); } else waitlisted.add(s.g.id);
  }

  const labelOf = (s) => (seated.has(s.g.id) ? 'ATTENDING' : waitlisted.has(s.g.id) ? 'WAITLISTED' : s.status === 'declined' ? 'DECLINED' : 'NO_REPLY');
  const rows = [...st.values()].map((s) => {
    const status = labelOf(s);
    return { id: s.g.id, name: s.g.name, email: s.g.email, vip: s.g.vip, status, party: status === 'ATTENDING' ? 1 + s.plus : 0, requestedParty: s.status === 'attending' ? 1 + s.plus : 0, dietary: status === 'ATTENDING' ? s.diet : [], reminders: s.reminders, clarified: s.clarified, optedOut: s.optout, unresolved: s.unresolved };
  });

  // Host hears about silent VIPs first.
  for (const r of rows) {
    if (r.vip && r.status === 'NO_REPLY') send(W, mail.escalation(ev, { ...r, reminders: r.reminders }), r.id);
  }
  // Guests who are in or on the waitlist are told so; declined and opted-out guests get nothing further.
  for (const r of rows) {
    if (r.status === 'ATTENDING') send(W, mail.confirm(ev, r, r.party), r.id);
    if (r.status === 'WAITLISTED') send(W, mail.waitlist(ev, r, r.requestedParty), r.id);
  }
  for (const r of rows) setStatus(W, { g: { id: r.id } }, r.status, r.party);

  const counts = { ATTENDING: 0, WAITLISTED: 0, DECLINED: 0, NO_REPLY: 0 };
  rows.forEach((r) => counts[r.status]++);
  const total = rows.reduce((n, r) => n + r.party, 0);
  const tally = new Map();
  rows.forEach((r) => r.dietary.forEach((d) => tally.set(d.item, (tally.get(d.item) ?? 0) + d.count)));
  const dietary = [...tally].map(([item, count]) => ({ item, count })).sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));
  const lines = rows.map((r) => `${r.id} | ${r.status} | ${r.party}`);
  const finalMail = mail.final(ev, lines, total, dietary, counts);
  send(W, finalMail);

  return {
    event: ev, guests: rows, emails, timeline, warnings,
    final: { subject: finalMail.subject, to: finalMail.to, body: finalMail.body, lines, total, dietary },
    stats: { ...counts, total, capacity: ev.capacity, emailsSent: emails.length, guestEmails: emails.filter((e) => e.guestId).length, escalations: emails.filter((e) => e.kind === 'escalation').length },
  };
}
