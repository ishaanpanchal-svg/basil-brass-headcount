// Edge cases for the roster file: what is accepted, what is refused, and what only earns a warning.
import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { parseRoster } from '../lib/roster.js';
import { buildWorkbook } from '../lib/xlsxOut.js';

const EV = ['EV-1', 'Dinner', 50, 'host@acme.in', 15, 60];
const ok = (a, b = 'a@acme.in') => [a, 'Guest ' + a, b, 'No'];
const parse = (o) => buildWorkbook(o).then(parseRoster);
const has = (r, re) => assert.ok(r.errors.some((e) => re.test(e)), `expected an error like ${re}, got ${JSON.stringify(r.errors)}`);

test('a clean roster parses', async () => {
  const r = await parse({ guests: [ok('G1'), ok('G2', 'b@acme.in')], event: EV });
  assert.ok(r.ok); assert.equal(r.guests.length, 2); assert.equal(r.event.capacity, 50);
});

test('emails are cleaned: Name <addr>, mailto:, spaces, trailing punctuation, hyperlink cells', async () => {
  const wb = new ExcelJS.Workbook();
  const g = wb.addWorksheet('Guests'); g.addRow(['Guest ID', 'Name', 'Email', 'VIP']);
  g.addRow(['G1', 'A', 'Asha Rao <asha@acme.in>', 'No']); g.addRow(['G2', 'B', 'mailto:b@acme.in', 'No']);
  g.addRow(['G3', 'C', '  c@acme.in;  ', 'No']); g.addRow(['G4', 'D', { text: 'd@acme.in', hyperlink: 'mailto:d@acme.in' }, 'No']);
  const e = wb.addWorksheet('Event'); e.addRow(['Event ID', 'Event Name', 'Venue Capacity', 'Host Email', 'Reminder Gap (minutes)', 'RSVP Window (minutes)']); e.addRow(['EV-1', 'D', 5, 'Host <host@acme.in>', 5, 30]);
  const r = await parseRoster(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.ok(r.ok, r.errors.join()); assert.deepEqual(r.guests.map((x) => x.email), ['asha@acme.in', 'b@acme.in', 'c@acme.in', 'd@acme.in']); assert.equal(r.event.hostEmail, 'host@acme.in');
});

test('an address that ends in the letter s is left alone', async () => {
  const r = await parse({ guests: [ok('G1', 'chris@mail.us'), ok('G2', 'ross@acme.ins')], event: EV });
  assert.deepEqual(r.guests.map((g) => g.email), ['chris@mail.us', 'ross@acme.ins']);
});

test('guest list problems are all reported at once', async () => {
  const r = await parse({ guests: [ok('G1'), ok('G1', 'x@acme.in'), ['G3', 'No Mail', '', 'No'], ['G4', 'Bad', 'asha@', 'No'], ['', 'No ID', 'n@acme.in', 'No'], ['G6', 'Spaces', '   ', 'No']], event: EV });
  assert.equal(r.ok, false);
  has(r, /G1 appears more than once/); has(r, /G3 \(row 4\) has no email/); has(r, /G4 \(row 5\) has an invalid email/); has(r, /row 6 has no guest ID/); has(r, /G6 \(row 7\) has no email/);
});

test('empty guest list, header only, and blank rows between guests', async () => {
  has(await parse({ guests: [], event: EV }), /guest list is empty/);
  has(await parse({ guests: [[null, null, null, null]], event: EV }), /guest list is empty/);
  const r = await parse({ guests: [ok('G1'), [null, null, null, null], ok('G2', 'b@acme.in')], event: EV });
  assert.ok(r.ok); assert.equal(r.guests.length, 2);
});

test('VIP flag accepts the usual spellings; anything odd is a warning, not a failure', async () => {
  const r = await parse({ guests: ['Yes', 'Y', 'TRUE', true, 1, 'vip', 'No', 'N', '', false, 0, 'maybe'].map((v, i) => ['G' + i, 'g', `g${i}@acme.in`, v]), event: EV });
  assert.ok(r.ok); assert.deepEqual(r.guests.map((g) => g.vip), [true, true, true, true, true, true, false, false, false, false, false, false]);
  assert.ok(r.warnings.some((w) => /"maybe"/.test(w)));
});

test('venue capacity, reminder gap and window must be whole numbers of 1 or more', async () => {
  for (const [bad, re] of [[0, /capacity/], [-5, /capacity/], [12.5, /capacity/], ['abc', /capacity/]]) has(await parse({ guests: [ok('G1')], event: ['EV-1', 'D', bad, 'h@acme.in', 5, 30] }), re);
  has(await parse({ guests: [ok('G1')], event: ['EV-1', 'D', 5, 'h@acme.in', 0, 30] }), /Reminder gap/);
  has(await parse({ guests: [ok('G1')], event: ['EV-1', 'D', 5, 'h@acme.in', 5, 0] }), /RSVP window/);
  const r = await parse({ guests: [ok('G1')], event: ['EV-1', 'D', '45', 'h@acme.in', '5', '30.0'] }); // numbers typed as text are fine
  assert.ok(r.ok); assert.equal(r.event.capacity, 45); assert.equal(r.event.windowMinutes, 30);
});

test('event details: missing host, bad host, missing id, spaces in id, no row, two rows', async () => {
  has(await parse({ guests: [ok('G1')], event: ['EV-1', 'D', 5, '', 5, 30] }), /no host email/);
  has(await parse({ guests: [ok('G1')], event: ['EV-1', 'D', 5, 'not-an-email', 5, 30] }), /not a valid email/);
  has(await parse({ guests: [ok('G1')], event: ['', 'D', 5, 'h@acme.in', 5, 30] }), /no event ID/);
  has(await parse({ guests: [ok('G1')], event: ['EV 1', 'D', 5, 'h@acme.in', 5, 30] }), /must not contain spaces/);
  has(await parse({ guests: [ok('G1')], event: null }), /no event row/);
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('Guests').addRows([['Guest ID', 'Name', 'Email', 'VIP'], ok('G1')]);
  const e = wb.addWorksheet('Event'); e.addRows([['Event ID', 'Event Name', 'Venue Capacity', 'Host Email', 'Reminder Gap', 'RSVP Window'], EV, ['EV-2', 'Other', 9, 'z@acme.in', 5, 30]]);
  const r = await parseRoster(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.ok(r.ok); assert.equal(r.event.id, 'EV-1'); assert.ok(r.warnings.some((w) => /more than one row/.test(w)));
});

test('missing sheets, swapped order, odd sheet names, extra sheets', async () => {
  has(await parse({ guests: [ok('G1')], eventSheet: false }), /Missing sheet.*Event/);
  has(await parse({ guests: [], event: EV, guestsSheet: false }), /Missing sheet.*Guests/);
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Notes').addRow(['nothing here']);
  const e = wb.addWorksheet('Details'); e.addRows([['event_id', 'event_name', 'venue_capacity', 'host_email', 'reminder_minutes', 'window_minutes'], EV]);
  wb.addWorksheet('Invitees').addRows([['ID', 'Name', 'Email', 'VIP'], ok('G1')]);
  const r = await parseRoster(Buffer.from(await wb.xlsx.writeBuffer()));
  assert.ok(r.ok, r.errors.join()); assert.equal(r.guests.length, 1);
});

test('warnings: duplicate email, window over two hours, reminder gap not shorter than the window', async () => {
  const r = await parse({ guests: [ok('G1', 'same@acme.in'), ok('G2', 'same@acme.in')], event: ['EV-1', 'D', 5, 'h@acme.in', 200, 150] });
  assert.ok(r.ok); assert.equal(r.warnings.length, 3);
});

test('not a workbook at all', async () => {
  for (const bytes of ['hello', 'PK\u0003\u0004 not really', '']) { const r = await parseRoster(Buffer.from(bytes)); assert.equal(r.ok, false); assert.match(r.errors[0], /could not be read/); }
});

test('unicode names, 120 guests, and a Replies sheet', async () => {
  const guests = Array.from({ length: 120 }, (_, i) => [`G${i + 1}`, i === 0 ? 'Ananya Ö 日本' : `Guest ${i}`, `g${i}@acme.in`, i % 10 === 0 ? 'Yes' : 'No']);
  const t = Date.now(); const r = await parse({ guests, event: EV, replies: [['G1', 5, 'Yes']] });
  assert.ok(r.ok); assert.equal(r.guests.length, 120); assert.equal(r.guests[0].name, 'Ananya Ö 日本'); assert.equal(r.replies.length, 1); assert.ok(Date.now() - t < 3000);
});
