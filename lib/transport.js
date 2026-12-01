// Sending and receiving real email through one Gmail account (SMTP out, IMAP in).
// Without credentials, or with MAIL_MODE=log, nothing leaves the machine: emails are only recorded.
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { randomBytes } from 'node:crypto';

const RESERVED = /(^|\.)(example\.(com|org|net)|localhost|test|invalid|example)$/i;
/** Reserved/demo domains can never receive mail, so we never try. */
export const isUndeliverable = (email) => RESERVED.test(String(email).split('@').pop().trim());

/** Cut a reply down to what the guest actually wrote: no quoted thread, no signature. */
export function topReply(raw) {
  const lines = String(raw ?? '').replace(/\r/g, '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const wrapped = `${l} ${lines[i + 1] ?? ''}`.trim(); // clients often wrap the "On ... wrote:" line
    if (/^\s*On .{5,200}wrote:\s*$/i.test(l) || (/^\s*On .{5,}/i.test(l) && /wrote:\s*$/i.test(wrapped))) break;
    if (/^\s*-{2,}\s*(Original Message|Forwarded message)/i.test(l) || /^\s*_{5,}\s*$/.test(l)) break;
    if (/^\s*From:\s.+/i.test(l) && /^\s*(Sent|Date|To):/i.test(lines[i + 1] ?? '')) break;
    if (/^--\s*$/.test(l)) break; // signature delimiter
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/^\s*Sent from my .+$/gim, '').trim();
}

const addr = (v) => String(v?.value?.[0]?.address ?? '').toLowerCase().trim();
const ids = (s) => String(s ?? '').match(/<[^>]+>/g) ?? [];

export function makeTransport(env = process.env) {
  const user = env.GMAIL_USER; const pass = env.GMAIL_APP_PASSWORD;
  const live = env.MAIL_MODE === 'live' && !!user && !!pass;
  if (!live) {
    let n = 0;
    return { mode: 'log', from: 'log-only', async send() { return { messageId: `<log-${Date.now()}-${n++}@localhost>` }; }, async fetchNew() { return { messages: [], markSeen: async () => {} }; } };
  }
  const smtp = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass }, pool: true, maxConnections: 2, connectionTimeout: 10000, socketTimeout: 20000 });
  const imap = () => new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 });
  return {
    mode: 'live', from: user.toLowerCase(),
    async send({ to, subject, body }) {
      const messageId = `<${randomBytes(12).toString('hex')}@${user.split('@')[1]}>`;
      const info = await smtp.sendMail({ from: { name: 'Basil & Brass Events', address: user }, to, subject, text: body, messageId });
      return { messageId: info.messageId ?? messageId };
    },
    /** New (unseen) mail in the inbox. Call markSeen(uids) only after the replies were safely processed. */
    async fetchNew(tags = [], limit = 100) {
      if (!tags.length) return { messages: [], markSeen: async () => {} }; // nothing running: do not even open the inbox
      const c = imap(); const messages = [];
      await c.connect();
      try {
        const lock = await c.getMailboxLock('INBOX');
        try {
          // Only our own threads (subject carries the [EVENT-ID]) and bounces, so a personal inbox is never touched.
          const since = new Date(Date.now() - 3 * 864e5);
          const uids = ((await c.search({ seen: false, since, or: [...tags.map((t) => ({ subject: `[${t}]` })), { from: 'mailer-daemon' }] }, { uid: true })) || []).slice(-limit);
          for (const uid of uids) {
            const m = await c.fetchOne(uid, { source: true, internalDate: true }, { uid: true });
            const p = await simpleParser(m.source);
            messages.push({ uid, messageId: p.messageId ?? `<uid-${uid}>`, inReplyTo: ids(p.inReplyTo), references: ids(p.references), from: addr(p.from), subject: p.subject ?? '', text: p.text ?? '', date: +new Date(m.internalDate ?? p.date ?? Date.now()), auto: /auto/i.test(String(p.headers.get('auto-submitted') ?? '')) });
          }
        } finally { lock.release(); }
      } finally { await c.logout().catch(() => {}); }
      return {
        messages,
        async markSeen(done) {
          if (!done.length) return;
          const c2 = imap(); await c2.connect();
          try { const l = await c2.getMailboxLock('INBOX'); try { await c2.messageFlagsAdd(done, ['\\Seen'], { uid: true }); } finally { l.release(); } } finally { await c2.logout().catch(() => {}); }
        },
      };
    },
  };
}
