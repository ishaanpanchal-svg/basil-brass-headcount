// Every email the system can send. Every subject starts with the event ID, e.g. "[EV-01] ...".
// There is deliberately no template addressed to a caterer.

const sub = (ev, s) => `[${ev.id}] ${s}`;
const ask = (ev) =>
  `Please reply to this email in your own words and tell us:\n` +
  `  1. Are you coming?\n  2. Are you bringing anyone (and how many)?\n  3. Do you have any dietary requirements?\n\n` +
  `We need your answer within ${ev.windowMinutes} minutes of the first invitation.`;
const sign = 'Warm regards,\nBasil & Brass Events';

export const mail = {
  invite: (ev, g) => ({
    kind: 'invite', to: g.email, subject: sub(ev, `You're invited: ${ev.name}`),
    body: `Hello ${g.name},\n\nYou are invited to ${ev.name}.\n\n${ask(ev)}\n\n${sign}`,
  }),
  reminder: (ev, g, n) => ({
    kind: `reminder${n}`, to: g.email, subject: sub(ev, `Reminder ${n} of 2: ${ev.name}`),
    body: `Hello ${g.name},\n\nWe have not heard from you yet about ${ev.name}.\n\n${ask(ev)}\n\n${sign}`,
  }),
  clarify: (ev, g) => ({
    kind: 'clarify', to: g.email, subject: sub(ev, `Quick question: ${ev.name}`),
    body: `Hello ${g.name},\n\nThanks for your reply, but we could not tell whether you are coming to ${ev.name}.\n\nCould you answer with a clear yes or no, and tell us how many people you are bringing, if any?\n\n${sign}`,
  }),
  confirm: (ev, g, party) => ({
    kind: 'confirm', to: g.email, subject: sub(ev, `Confirmed: ${ev.name}`),
    body: `Hello ${g.name},\n\nYour seat${party > 1 ? 's are' : ' is'} confirmed for ${ev.name}: ${party} ${party > 1 ? 'people' : 'person'} in total, including you.\n\n${sign}`,
  }),
  waitlist: (ev, g, party) => ({
    kind: 'waitlist', to: g.email, subject: sub(ev, `You are on the waitlist: ${ev.name}`),
    body: `Hello ${g.name},\n\nThank you for replying. ${ev.name} is full, and your party of ${party} is on the WAITLIST. We have not been able to reserve your seat${party > 1 ? 's' : ''}. If space opens up, the host will be in touch.\n\n${sign}`,
  }),
  escalation: (ev, g) => ({
    kind: 'escalation', to: ev.hostEmail, subject: sub(ev, `ESCALATION [${g.id}]`),
    body: `VIP guest ${g.name} (${g.id}, ${g.email}) did not reply to ${ev.name} before the RSVP window closed, even after ${g.reminders} reminder${g.reminders === 1 ? '' : 's'}.\n\nThey are NOT counted in the headcount. This is your call: contact them directly, and if they confirm, reserve their seat yourself.`,
  }),
  final: (ev, lines, total, dietary, counts) => ({
    kind: 'final', to: ev.hostEmail, subject: sub(ev, 'Final headcount'),
    body:
      `${lines.join('\n')}\n\n` +
      `Total headcount: ${total}\n` +
      `Venue capacity: ${ev.capacity}\n\n` +
      `Dietary requirements:\n${dietary.length ? dietary.map((d) => `${d.item}: ${d.count}`).join('\n') : 'none reported'}\n\n` +
      `Summary: ${counts.ATTENDING} attending, ${counts.WAITLISTED} waitlisted, ${counts.DECLINED} declined, ${counts.NO_REPLY} no reply.\n` +
      `Please review before you pass the numbers on. This system never contacts the caterer.`,
  }),
  rosterProblem: (id, hostEmail, errors) => ({
    kind: 'roster_problem', to: hostEmail, subject: `[${id || 'NO-EVENT-ID'}] Roster problem: nothing was sent to guests`,
    body: `The roster you uploaded could not be used, so no emails were sent to any guest.\n\nPlease fix the following and upload it again:\n${errors.map((e) => `- ${e}`).join('\n')}`,
  }),
};
