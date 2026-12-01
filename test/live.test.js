// Live runs, driven by a fake clock, a fake mail transport and a fake inbox. Nothing here touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWorkbook } from '../lib/xlsxOut.js';
import { parseRoster } from '../lib/roster.js';
import { memoryStore } from '../lib/store.js';
import { startRun, tick, status } from '../lib/tick.js';
import { classifyRules } from '../lib/classify.js';
import { topReply } from '../lib/transport.js';
import { handleRun, handleStatus, handleInbound, handleTick } from '../lib/http.js';

const T0 = 1_800_000_000_000; const MIN = 60000;
const classify = async (items) => new Map(items.map((i) => [i.key, classifyRules(i.text)]));
const BOT = 'bot@gmail.com'; const HOST = 'host@acme.in';

function lab({ failFor = new Set() } = {}) {
  const store = memoryStore(); const sent = []; const inbox = []; let n = 0; const attempts = new Map();
  const transport = {
    mode: 'live', from: BOT,
    async send(m) { attempts.set(m.to + m.subject, (attempts.get(m.to + m.subject) ?? 0) + 1); if (failFor.has(m.to)) throw new Error('SMTP 421 try again'); sent.push({ ...m }); return { messageId: `<m${n++}@x>` }; },
    async fetchNew() { const messages = inbox.splice(0); return { messages, markSeen: async () => {} }; },
  };
  const at = (min) => T0 + min * MIN;
  const run = async (buf, now = T0) => startRun({ roster: await parseRoster(buf), store, transport, now });
  const go = (min) => tick({ store, transport, classify, now: at(min) });
  const reply = (from, text, min, extra = {}) => inbox.push({ uid: inbox.length + 1, messageId: `<r${Math.random()}@g>`, inReplyTo: [], references: [], from, subject: 'Re: [EV-1] Hello', text, date: at(min), ...extra });
  const kinds = (to) => sent.filter((m) => m.to === to).map((m) => m.kind);
  return { store, sent, inbox, transport, run, go, reply, kinds, at, attempts };
}
const G = (id, name, vip = 'No') => [id, name, `${name.toLowerCase()}@acme.in`, vip];
const roster = (guests, cap = 10, gap = 10, win = 60, host = HOST) => buildWorkbook({ guests, event: ['EV-1', 'Dinner', cap, host, gap, win] });
const view = (lb, run) => status({ id: run.runId, store: lb.store, transport: lb.transport, now: lb.at(999), maybeTick: false });

test('invites go to the real addresses, every subject starts with the event id', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha'), G('G2', 'Ravi')]));
  assert.deepEqual(lb.sent.map((m) => m.to).sort(), ['asha@acme.in', 'ravi@acme.in']);
  lb.sent.forEach((m) => assert.match(m.subject, /^\[EV-1\] /));
});

test('full day: reminders, replies, clarifying email, opt-out, silent VIP, final headcount', async () => {
  const lb = lab();
  const r = await lb.run(await roster([G('G1', 'Asha', 'Yes'), G('G2', 'Ravi'), G('G3', 'Meera'), G('G4', 'Kiran'), G('G5', 'Neha'), G('G6', 'Omar', 'Yes')], 10));
  lb.reply('ravi@acme.in', "Sorry, can't make it.", 3);
  lb.reply('meera@acme.in', 'maybe, let me check', 4);
  lb.reply('kiran@acme.in', 'Yes! Bringing my wife. We are both vegetarian.', 5);
  lb.reply('neha@acme.in', 'Please stop emailing me.', 6);
  await lb.go(7);
  assert.deepEqual(lb.kinds('meera@acme.in'), ['invite', 'clarify']); // revert back, exactly one
  lb.reply('meera@acme.in', 'still not sure', 8);
  lb.reply('asha@acme.in', 'Count me in', 12);
  await lb.go(10); await lb.go(12); await lb.go(20); await lb.go(25); await lb.go(40);
  assert.deepEqual(lb.kinds('omar@acme.in'), ['invite', 'reminder1', 'reminder2']); // silent: two reminders, never a third
  assert.deepEqual(lb.kinds('ravi@acme.in'), ['invite']); // declined: never emailed again
  assert.deepEqual(lb.kinds('neha@acme.in'), ['invite']); // opted out: never emailed again
  assert.deepEqual(lb.kinds('meera@acme.in'), ['invite', 'clarify']); // unclear twice: counted out, silence
  await lb.go(60);
  const fin = lb.sent.filter((m) => m.to === HOST);
  assert.deepEqual(fin.map((m) => m.subject), ['[EV-1] ESCALATION [G6]', '[EV-1] Final headcount']); // escalation first
  assert.match(fin[1].body, /G1 \| ATTENDING \| 1\nG2 \| DECLINED \| 0\nG3 \| DECLINED \| 0\nG4 \| ATTENDING \| 2\nG5 \| DECLINED \| 0\nG6 \| NO_REPLY \| 0/);
  assert.match(fin[1].body, /Total headcount: 3/);
  assert.match(fin[1].body, /vegetarian: 2/);
  assert.equal((await view(lb, r)).phase, 'closed');
  assert.ok(!lb.sent.some((m) => /caterer/i.test(m.to)));
});

test('a tick that runs twice, or a message delivered twice, changes nothing the second time', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')]));
  lb.reply('asha@acme.in', 'Yes plus 1', 2, { messageId: '<same@g>' });
  await lb.go(3); const n = lb.sent.length;
  lb.reply('asha@acme.in', 'Yes plus 1', 2, { messageId: '<same@g>' });
  await lb.go(3); await lb.go(3);
  assert.equal(lb.sent.length, n);
  await lb.go(60); await lb.go(60); await lb.go(61);
  assert.equal(lb.sent.filter((m) => m.kind === 'final').length, 1);
  assert.equal(lb.sent.filter((m) => m.kind === 'confirm').length, 1);
});

test('a late tick never sends reminders after the window, and still counts replies sent in time', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha'), G('G2', 'Ravi')]));
  lb.reply('asha@acme.in', 'Yes', 30);
  lb.reply('ravi@acme.in', 'Yes', 61); // after the window: ignored
  await lb.go(90); // nobody ticked in between
  assert.ok(!lb.sent.some((m) => m.kind.startsWith('reminder')));
  assert.match(lb.sent.find((m) => m.kind === 'final').body, /G1 \| ATTENDING \| 1\nG2 \| NO_REPLY \| 0/);
});

test('reminders go out one round per gap, only to guests who never replied', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha'), G('G2', 'Ravi')], 10, 15, 60));
  lb.reply('asha@acme.in', 'Yes', 5);
  await lb.go(14); assert.deepEqual(lb.kinds('ravi@acme.in'), ['invite']);
  await lb.go(16); assert.deepEqual(lb.kinds('ravi@acme.in'), ['invite', 'reminder1']);
  await lb.go(31); assert.deepEqual(lb.kinds('ravi@acme.in'), ['invite', 'reminder1', 'reminder2']);
  await lb.go(46); await lb.go(50); assert.deepEqual(lb.kinds('ravi@acme.in'), ['invite', 'reminder1', 'reminder2']);
  assert.deepEqual(lb.kinds('asha@acme.in'), ['invite']);
});

test('reminder gap longer than the window means no reminders at all', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')], 10, 90, 60));
  await lb.go(30); await lb.go(59);
  assert.deepEqual(lb.kinds('asha@acme.in'), ['invite']);
});

test('replies are matched by In-Reply-To, by subject tag + sender, case-insensitively; strangers are ignored', async () => {
  const lb = lab(); const run = await lb.run(await roster([G('G1', 'Asha'), G('G2', 'Ravi')]));
  const asha = run.outbox.find((o) => o.guestId === 'G1');
  const saved = await lb.store.get(`run:${run.runId}`); const mid = saved.outbox.find((o) => o.guestId === 'G1').messageId;
  lb.reply('some.other.address@x.com', 'Yes', 2, { inReplyTo: [mid], subject: 'no tag at all' }); // threading wins over address
  lb.reply('RAVI@ACME.IN', 'Yes', 3);
  lb.reply('stranger@nowhere.com', 'Yes please', 4);
  const out = await lb.go(5);
  assert.equal(out.matched, 2); assert.equal(out.unmatched, 1);
  const v = await view(lb, run);
  assert.equal(v.guests.find((g) => g.id === 'G1').status, 'ATTENDING');
  assert.equal(v.guests.find((g) => g.id === 'G2').status, 'ATTENDING');
  assert.ok(asha);
});

test('the same event uploaded twice: a reply lands in the newest run', async () => {
  const lb = lab(); const buf = await roster([G('G1', 'Asha')]);
  const a = await lb.run(buf, T0); const b = await lb.run(buf, T0 + MIN);
  lb.reply('asha@acme.in', 'Yes', 2);
  await lb.go(3);
  assert.equal((await view(lb, b)).guests[0].status, 'ATTENDING');
  assert.equal((await view(lb, a)).guests[0].status, 'INVITED');
});

test('quoted threads and signatures are stripped before the reply is read', () => {
  const quoted = 'Yes, will bring my wife.\n\nOn Tue, 1 Dec 2026 at 10:00, Basil & Brass Events <bot@gmail.com> wrote:\n> Please reply: are you coming?\n> Are you bringing anyone?';
  assert.equal(topReply(quoted), 'Yes, will bring my wife.');
  assert.equal(topReply('No can do\n\n-----Original Message-----\nFrom: x\nAre you coming?'), 'No can do');
  assert.equal(topReply('Maybe\n\nFrom: Basil <bot@gmail.com>\nSent: Tuesday\nTo: me\nSubject: hi\nare you coming?'), 'Maybe');
  assert.equal(topReply('Count me in\nSent from my iPhone'), 'Count me in');
  assert.equal(topReply('Yes\n-- \nAsha Rao\nCEO'), 'Yes');
  assert.equal(topReply('> only quoted'), '');
  assert.equal(topReply('Yes\r\n\r\nOn Tue, Dec 1, 2026 at 10:00 AM Basil & Brass Events\r\n<bot@gmail.com> wrote:\r\n> hi'), 'Yes');
});

test('empty or quote-only replies count as unclear and get one clarifying email', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')]));
  lb.reply('asha@acme.in', '> Are you coming?\n> original text only', 2);
  await lb.go(3);
  assert.deepEqual(lb.kinds('asha@acme.in'), ['invite', 'clarify']);
});

test('a guest who declined and then changes their mind is counted in', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')]));
  lb.reply('asha@acme.in', "Sorry can't make it", 2); await lb.go(3);
  lb.reply('asha@acme.in', 'Actually yes, I can come after all', 6); await lb.go(7);
  await lb.go(60);
  assert.match(lb.sent.find((m) => m.kind === 'final').body, /G1 \| ATTENDING \| 1/);
  assert.deepEqual(lb.kinds('asha@acme.in'), ['invite', 'reminder1', 'reminder2', 'confirm'].filter((k) => k !== 'reminder1' && k !== 'reminder2'));
});

test('capacity, plus-ones, VIP priority and waitlist notices in a live run', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha'), G('G2', 'Ravi'), G('G3', 'Meera', 'Yes')], 4));
  lb.reply('asha@acme.in', 'Yes, bringing my wife and a friend', 2); // party 3, first to reply
  lb.reply('ravi@acme.in', 'Yes', 3);
  lb.reply('meera@acme.in', 'Yes plus 1', 40); // VIP replied last but is seated first
  await lb.go(41); await lb.go(60);
  const f = lb.sent.find((m) => m.kind === 'final');
  assert.match(f.body, /G1 \| WAITLISTED \| 0\nG2 \| ATTENDING \| 1\nG3 \| ATTENDING \| 2/);
  assert.match(f.body, /Total headcount: 3/);
  assert.deepEqual(lb.kinds('asha@acme.in').slice(-1), ['waitlist']);
  assert.match(lb.sent.find((m) => m.to === 'asha@acme.in' && m.kind === 'waitlist').body, /WAITLIST/);
});

test('a failing mail server is retried, three times at most, and never blocks other emails', async () => {
  const lb = lab({ failFor: new Set(['ravi@acme.in']) }); const run = await lb.run(await roster([G('G1', 'Asha'), G('G2', 'Ravi')]));
  assert.deepEqual(lb.kinds('asha@acme.in'), ['invite']);
  await lb.go(1); await lb.go(2); await lb.go(3); await lb.go(4);
  const saved = await lb.store.get(`run:${run.runId}`);
  const o = saved.outbox.find((x) => x.to === 'ravi@acme.in' && x.kind === 'invite');
  assert.equal(o.status, 'failed'); assert.equal(o.attempts, 3);
});

test('demo and reserved domains are never emailed', async () => {
  const lb = lab(); const run = await lb.run(await buildWorkbook({ guests: [['G1', 'A', 'a@example.com', 'No'], ['G2', 'B', 'b@acme.in', 'No']], event: ['EV-1', 'D', 5, HOST, 10, 60] }));
  assert.deepEqual(lb.sent.map((m) => m.to), ['b@acme.in']);
  assert.equal((await lb.store.get(`run:${run.runId}`)).outbox.filter((o) => o.status === 'skipped').length, 1);
});

test('bounces are not replies', async () => {
  const lb = lab(); const run = await lb.run(await roster([G('G1', 'Asha')]));
  lb.reply('mailer-daemon@googlemail.com', 'Delivery to asha@acme.in failed. Address not found', 2, { subject: 'Delivery Status Notification (Failure)' });
  const out = await lb.go(3);
  assert.equal(out.bounces, 1);
  const v = await view(lb, run);
  assert.equal(v.guests[0].status, 'INVITED'); assert.equal(v.guests[0].bounced, true);
});

test('our own mail in the inbox is ignored', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')]));
  lb.reply(BOT, 'Yes', 2);
  const out = await lb.go(3); assert.equal(out.matched, 0);
});

test('once a run is closed and drained it stops being ticked; later replies change nothing', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')]));
  await lb.go(60);
  assert.deepEqual(await lb.store.members('active'), []);
  lb.reply('asha@acme.in', 'Yes', 70);
  const n = lb.sent.length; await lb.go(71);
  assert.equal(lb.sent.length, n);
});

test('two overlapping ticks: the second one backs off', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')]));
  const [a, b] = await Promise.all([lb.go(1), lb.go(1)]);
  assert.ok([a, b].some((x) => x.skipped === 'busy'));
});

test('HTTP: a real run starts with 202, bad rosters tell the host and send no guest mail', async () => {
  const lb = lab(); const deps = { store: lb.store, transport: lb.transport, classify };
  const post = (body, qs = '') => handleRun(new Request(`http://x/api/run${qs}`, { method: 'POST', body }), deps);
  let res = await post(await roster([G('G1', 'Asha'), G('G2', 'Ravi')])); let b = await res.json();
  assert.equal(res.status, 202); assert.equal(b.mode, 'live'); assert.equal(b.emails_sent, 2); assert.ok(b.run_id.startsWith('EV-1-'));
  res = await handleStatus(new Request(`http://x/api/status?id=${b.run_id}`), { ...deps, maybeTick: false }); const s = await res.json();
  assert.equal(s.phase, 'running'); assert.equal(s.guests.length, 2);
  assert.equal((await handleStatus(new Request('http://x/api/status?id=nope'), { ...deps, maybeTick: false })).status, 404);
  assert.equal((await handleStatus(new Request('http://x/api/status'), deps)).status, 400);

  const before = lb.sent.length;
  res = await post(await buildWorkbook({ guests: [G('G1', 'Asha'), ['G2', 'NoMail', '', 'No']], event: ['EV-1', 'D', 5, HOST, 10, 60] })); b = await res.json();
  assert.equal(res.status, 422); assert.equal(b.emails.length, 1); assert.equal(b.emails[0].to, HOST); assert.equal(b.emails[0].status, 'sent');
  assert.equal(lb.sent.length, before + 1); assert.match(lb.sent.at(-1).subject, /Roster problem/);
  const n = lb.sent.length;
  res = await post(await buildWorkbook({ guests: [G('G1', 'Asha')], event: ['EV-1', 'D', 5, '', 10, 60] })); b = await res.json();
  assert.equal(res.status, 422); assert.equal(b.emails.length, 0); assert.equal(lb.sent.length, n);
});

test('HTTP: inbound and tick endpoints are protected in live mode', async () => {
  const lb = lab(); const deps = { store: lb.store, transport: lb.transport, classify };
  const inb = (env, headers = {}) => handleInbound(new Request('http://x/api/inbound', { method: 'POST', headers, body: JSON.stringify({ from: 'asha@acme.in', text: 'Yes' }) }), deps, env);
  assert.equal((await inb({})).status, 401); // live mode and no secret configured
  assert.equal((await inb({ INBOUND_SECRET: 's' }, { 'x-secret': 'wrong' })).status, 401);
  assert.equal((await inb({ INBOUND_SECRET: 's' }, { 'x-secret': 's' })).status, 202);
  assert.equal((await handleTick(new Request('http://x/api/tick'), deps, { TICK_SECRET: 's' })).status, 401);
  assert.equal((await handleTick(new Request('http://x/api/tick?key=s'), deps, { TICK_SECRET: 's' })).status, 200);
});

test('log mode: nothing leaves the machine but the whole flow still works', async () => {
  const store = memoryStore(); const calls = []; const transport = { mode: 'log', from: 'log-only', send: async (m) => { calls.push(m); return { messageId: '<l@x>' }; }, fetchNew: async () => ({ messages: [], markSeen: async () => {} }) };
  const res = await handleRun(new Request('http://x/api/run', { method: 'POST', body: await roster([G('G1', 'Asha')]) }), { store, transport, classify });
  const b = await res.json(); assert.equal(res.status, 202); assert.equal(b.mode, 'log'); assert.ok(b.warnings.some((w) => /LOG-ONLY/.test(w)));
});

test('keeping the clock going: one tick, schedule the next while runs are active, stop when none are', async () => {
  const lb = lab(); await lb.run(await roster([G('G1', 'Asha')]));
  let spawns = 0; const spawn = async () => { spawns++; };
  const { loop, ensureChain } = await import('../lib/tick.js');
  assert.deepEqual(await loop({ store: lb.store, transport: lb.transport, spawn, classify }), { ok: true, continuing: true });
  assert.equal(spawns, 1);
  assert.equal(await ensureChain({ store: lb.store, spawn }), false); // a chain is alive: do not start a second one
  await lb.store.set('chainUntil', 0);
  assert.equal(await ensureChain({ store: lb.store, spawn }), true); assert.equal(spawns, 2); // dead chain restarted
  await lb.go(60); // window closes and drains: nothing active any more
  assert.equal((await loop({ store: lb.store, transport: lb.transport, spawn, classify })).continuing, false);
  await lb.store.set('chainUntil', 0);
  assert.equal(await ensureChain({ store: lb.store, spawn }), false); assert.equal(spawns, 2);
});

test('the next call is scheduled for when something is due, never later than 45 s', async () => {
  const { nextDelay } = await import('../lib/tick.js');
  const run = (extra = {}) => ({ createdAt: T0, phase: 'running', event: { windowMinutes: 5, reminderMinutes: 1 }, ...extra });
  assert.equal(nextDelay([run()], T0 + 50_000), 11); // reminder 1 due in 10 s
  assert.equal(nextDelay([run({ event: { windowMinutes: 90, reminderMinutes: 20 } })], T0 + 10_000), 45); // far away: cap
  assert.equal(nextDelay([run()], T0 + 4 * MIN + 55_000), 6); // window closes in 5 s
  assert.equal(nextDelay([run({ phase: 'closed' })], T0 + 9 * MIN), 5); // closed but emails still draining
});
