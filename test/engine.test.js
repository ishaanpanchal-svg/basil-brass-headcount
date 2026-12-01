import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { processRoster } from '../lib/pipeline.js';
import { classifyRules } from '../lib/classify.js';
import { personaReplies } from '../lib/persona.js';
import { handleRun } from '../lib/http.js';
import { buildWorkbook } from '../lib/xlsxOut.js';
import { memoryStore } from '../lib/store.js';
import { makeTransport } from '../lib/transport.js';

const sample = (n) => readFileSync(new URL(`../public/samples/${n}.xlsx`, import.meta.url));
const classify = async (items) => new Map(items.map((i) => [i.key, classifyRules(i.text)])); // no network in tests

test('tiny example gives the exact expected headcount', async () => {
  const r = await processRoster({ buffer: sample('tiny-example'), classify });
  assert.deepEqual(r.final.lines, ['G001 | ATTENDING | 2', 'G002 | DECLINED | 0', 'G003 | ATTENDING | 3', 'G004 | NO_REPLY | 0', 'G005 | DECLINED | 0', 'G006 | ATTENDING | 1', 'G007 | WAITLISTED | 0', 'G008 | DECLINED | 0']);
  assert.equal(r.final.total, 6);
  assert.deepEqual(r.final.dietary, [{ item: 'vegetarian', count: 2 }, { item: 'nut allergy', count: 1 }]);
  assert.equal(r.final.subject, '[EV-02] Final headcount');
  assert.deepEqual(r.emails.filter((e) => e.kind === 'escalation').map((e) => e.subject), ['[EV-02] ESCALATION [G004]']);
});

test('broken files are refused, the host is told, no guest is emailed', async () => {
  for (const [name, hostMail] of [['invalid-missing-sheet', false], ['invalid-empty-guest-list', true], ['invalid-guest-no-email', true], ['invalid-no-host-email', false], ['invalid-bad-capacity', true], ['invalid-not-excel', false]]) {
    const r = await processRoster({ buffer: sample(name), classify });
    assert.equal(r.ok, false, name);
    assert.ok(r.errors.length > 0, name);
    assert.equal(r.stats.guestEmails, 0, name);
    assert.equal(r.emails.length, hostMail ? 1 : 0, name);
    r.emails.forEach((e) => assert.equal(e.to, 'host@basilbrass.example'));
  }
});

test('invariants hold across 150 simulated events', async () => {
  const base = sample('sample-roster');
  for (let seed = 1; seed <= 150; seed++) {
    const r = await processRoster({ buffer: base, simulate: true, seed, classify });
    assert.ok(r.ok);
    const ev = r.event.id;
    assert.ok(r.final.total <= r.event.capacity, `capacity, seed ${seed}`);
    assert.equal(r.final.total, r.guests.reduce((n, g) => n + g.party, 0));
    assert.equal(r.emails.filter((e) => e.kind === 'final').length, 1);
    r.emails.forEach((e) => { assert.ok(e.subject.startsWith(`[${ev}] `)); assert.ok(!/caterer/i.test(e.to)); });
    for (const g of r.guests) {
      const mine = r.emails.filter((e) => e.guestId === g.id && !['escalation'].includes(e.kind));
      assert.ok(mine.filter((e) => e.kind.startsWith('reminder')).length <= 2, 'max two reminders');
      assert.ok(mine.filter((e) => e.kind === 'clarify').length <= 1, 'one clarifying email');
      assert.equal(mine.filter((e) => e.kind === 'invite').length, 1);
      if (g.status === 'DECLINED' || g.status === 'NO_REPLY') assert.ok(!mine.some((e) => e.kind === 'confirm' || e.kind === 'waitlist'));
      if (g.optedOut) { const stop = r.timeline.find((x) => x.type === 'reply' && x.guestId === g.id && x.parsed.intent === 'optout').t; assert.ok(!mine.some((e) => e.t > stop), 'nothing after opt-out'); }
      if (g.vip && g.status === 'NO_REPLY') assert.ok(r.emails.some((e) => e.kind === 'escalation' && e.subject === `[${ev}] ESCALATION [${g.id}]`));
    }
    // VIP priority: nobody waitlisted while a smaller-or-equal later non-VIP party was seated ahead of a VIP.
    const vipWait = r.guests.filter((g) => g.vip && g.status === 'WAITLISTED');
    for (const v of vipWait) assert.ok(r.final.total + v.requestedParty > r.event.capacity, 'a waitlisted VIP must truly not fit');
  }
});

test('capacity is shared by guests and plus-ones, VIPs seated before others', async () => {
  const buf = await buildWorkbook({
    guests: [['A', 'Early Regular', 'a@x.com', 'No'], ['B', 'Late VIP', 'b@x.com', 'Yes'], ['C', 'Another', 'c@x.com', 'No']],
    event: ['EV-9', 'Test', 4, 'h@x.com', 10, 60],
    replies: [['A', 1, 'Yes, bringing my wife and a friend'], ['B', 30, 'Count me in, plus 1'], ['C', 5, 'Yes']],
  });
  const r = await processRoster({ buffer: buf, classify });
  assert.deepEqual(r.final.lines, ['A | WAITLISTED | 0', 'B | ATTENDING | 2', 'C | ATTENDING | 1']);
  assert.equal(r.final.total, 3);
});

test('a guest who is still unclear after the clarifying email counts as not attending', async () => {
  const buf = await buildWorkbook({ guests: [['A', 'A', 'a@x.com', 'No']], event: ['EV-9', 'T', 4, 'h@x.com', 10, 60], replies: [['A', 3, 'maybe'], ['A', 9, 'not sure yet']] });
  const r = await processRoster({ buffer: buf, classify });
  assert.equal(r.guests[0].status, 'DECLINED');
  assert.equal(r.emails.filter((e) => e.kind === 'clarify').length, 1);
});

test('rule reader understands typical replies', () => {
  const cases = [
    ['Yes, will bring my wife.', 'attending', 1], ['maybe, let me check', 'unclear', 0], ["Sorry, can't make it", 'declined', 0],
    ['Please remove me from your list', 'optout', 0], ['Count me in, plus 2 colleagues', 'attending', 2], ['Yes, 4 of us in the family', 'attending', 3],
    ['No nuts please. Yes I will be there', 'attending', 0], ["Can't wait, see you there!", 'attending', 0],
  ];
  for (const [text, intent, plus] of cases) { const c = classifyRules(text); assert.equal(c.intent, intent, text); assert.equal(c.plus_ones, plus, text); }
});

test('rule reader scores well on every persona template', () => {
  let right = 0; let n = 0;
  for (let seed = 1; seed <= 40; seed++) {
    for (const r of personaReplies({ windowMinutes: 90 }, Array.from({ length: 25 }, (_, i) => ({ id: `G${i}`, vip: i % 5 === 0 })), seed).replies) {
      const c = classifyRules(r.text); n++;
      const t = r.truth;
      const diet = (d) => JSON.stringify([...(d ?? [])].map((x) => x.item).sort());
      if (c.intent === t.intent && (t.intent !== 'attending' || (c.plus_ones === t.plus_ones && diet(c.dietary) === diet(t.dietary)))) right++;
    }
  }
  assert.ok(right / n >= 0.97, `rule reader accuracy ${right}/${n}`);
});

test('HTTP: multipart, raw body, and every bad request is a clean error', async () => {
  const run = (init) => handleRun(new Request('http://x/api/run?simulate=true', { method: 'POST', ...init }), { classify, store: memoryStore(), transport: makeTransport({}) });
  const fd = new FormData(); fd.set('file', new File([sample('tiny-example')], 'r.xlsx'));
  let res = await run({ body: fd }); let b = await res.json();
  assert.equal(res.status, 200); assert.equal(b.final.total, 6);
  res = await run({ body: sample('sample-roster') }); b = await res.json();
  assert.equal(res.status, 200); assert.ok(b.stats.total <= 45); assert.equal(b.mode, 'simulation');
  res = await run({ body: sample('invalid-empty-guest-list') }); assert.equal(res.status, 422);
  res = await run({ body: new Uint8Array() }); assert.equal(res.status, 400);
  res = await run({ body: 'hello' }); assert.equal(res.status, 415);
  res = await run({ body: new FormData() }); assert.equal(res.status, 400);
  const fd2 = new FormData(); fd2.set('file', new File([sample('tiny-example')], 'r.xlsx')); fd2.set('replies', '{oops');
  res = await run({ body: fd2 }); assert.equal(res.status, 400);
  res = await run({ body: Buffer.from(JSON.stringify({ file_base64: sample('tiny-example').toString('base64') })), headers: { 'content-type': 'application/json' } });
  assert.equal(res.status, 200);
});
