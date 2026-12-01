// Upload in, result out. One function used by the API, the tests and the dev server.
import { parseRoster, EMAIL_RE } from './roster.js';
import { runEvent } from './engine.js';
import { classifyBatch } from './classify.js';
import { personaReplies } from './persona.js';
import { mail } from './mail.js';

export async function processRoster({ buffer, replies, simulate = false, seed = 1, classify = classifyBatch }) {
  const roster = await parseRoster(buffer);

  if (!roster.ok) {
    // Tell the host what is wrong (if we know who the host is). Never email a guest.
    const emails = [];
    const hostOk = roster.hostEmail && EMAIL_RE.test(roster.hostEmail);
    if (hostOk) emails.push({ t: 0, ...mail.rosterProblem(roster.eventId, roster.hostEmail, roster.errors) });
    return { ok: false, code: 'INVALID_ROSTER', errors: roster.errors, warnings: roster.warnings, emails, stats: { guestEmails: 0, emailsSent: emails.length } };
  }

  const scripted = replies ?? roster.replies;
  const source = scripted ? (replies ? 'request' : 'replies-sheet') : simulate ? 'simulated' : 'none';
  const used = scripted ?? (simulate ? personaReplies(roster.event, roster.guests, seed).replies : []);
  const wrapped = async (items) => classify(items);
  const result = await runEvent({ event: roster.event, guests: roster.guests, replies: used, classify: wrapped });

  const readers = {};
  result.timeline.filter((x) => x.type === 'reply').forEach((x) => { readers[x.parsed.source] = (readers[x.parsed.source] ?? 0) + 1; });
  return { ok: true, ...result, warnings: [...roster.warnings, ...result.warnings], repliesSource: source, repliesRead: readers };
}
