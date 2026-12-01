// Generates the template and sample rosters in public/samples. Run: npm run samples
import { writeFileSync, mkdirSync } from 'node:fs';
import { buildWorkbook, templateBuffer } from '../lib/xlsxOut.js';

const out = new URL('../public/samples/', import.meta.url);
mkdirSync(out, { recursive: true });
const save = (name, buf) => writeFileSync(new URL(name, out), buf);

const first = ['Asha', 'Vikram', 'Meera', 'Rohan', 'Neha', 'Arjun', 'Priya', 'Sanjay', 'Kavya', 'Rahul', 'Ananya', 'Karan', 'Divya', 'Nikhil', 'Isha', 'Aditya', 'Pooja', 'Manish', 'Sneha', 'Varun'];
const last = ['Rao', 'Shah', 'Iyer', 'Kulkarni', 'Mehta', 'Joshi', 'Nair', 'Desai', 'Patil', 'Kapoor'];
const people = Array.from({ length: 60 }, (_, i) => {
  const f = first[i % first.length]; const l = last[(i * 3 + Math.floor(i / 20)) % last.length];
  return [`G${String(i + 1).padStart(3, '0')}`, `${f} ${l}`, `${f}.${l}${i + 1}@example.com`.toLowerCase(), [0, 7, 14, 21, 28, 35, 42, 49].includes(i) ? 'Yes' : 'No'];
});
const EVENT = ['EV-01', 'Tata Motors Q4 Client Dinner', 45, 'host@basilbrass.example', 20, 90];

save('roster-template.xlsx', await templateBuffer());
save('sample-roster.xlsx', await buildWorkbook({ guests: people, event: EVENT }));

// Small deterministic scenario that carries its own replies (third sheet). Expected output is in README.
const tinyGuests = [
  ['G001', 'Asha Rao', 'asha@example.com', 'Yes'], ['G002', 'Vikram Shah', 'vikram@example.com', 'No'],
  ['G003', 'Meera Iyer', 'meera@example.com', 'No'], ['G004', 'Rohan Kulkarni', 'rohan@example.com', 'Yes'],
  ['G005', 'Neha Mehta', 'neha@example.com', 'No'], ['G006', 'Arjun Joshi', 'arjun@example.com', 'No'],
  ['G007', 'Priya Nair', 'priya@example.com', 'No'], ['G008', 'Sanjay Desai', 'sanjay@example.com', 'No'],
];
save('tiny-example.xlsx', await buildWorkbook({
  guests: tinyGuests,
  event: ['EV-02', 'Founders Offsite Dinner', 6, 'host@basilbrass.example', 10, 60],
  replies: [
    ['G001', 5, 'Yes, will bring my wife. We are both vegetarian.'], ['G002', 8, "Sorry, can't make it."],
    ['G003', 12, 'Count me in, plus 2 colleagues.'], ['G005', 15, 'Maybe, let me check.'],
    ['G008', 18, 'Please stop emailing me.'], ['G006', 20, 'Yes! No nuts please, severe allergy.'],
    ['G005', 25, 'Still not sure.'], ['G007', 30, 'Attending with my wife and two kids.'],
  ],
}));

// Broken files: each must be refused with a clear message and zero guest emails.
const ok = people.slice(0, 5);
save('invalid-missing-sheet.xlsx', await buildWorkbook({ guests: ok, eventSheet: false }));
save('invalid-empty-guest-list.xlsx', await buildWorkbook({ guests: [], event: EVENT }));
save('invalid-guest-no-email.xlsx', await buildWorkbook({ guests: [...ok.slice(0, 2), ['G003', 'No Email', '', 'No'], ...ok.slice(3)], event: EVENT }));
save('invalid-no-host-email.xlsx', await buildWorkbook({ guests: ok, event: ['EV-01', 'Dinner', 45, '', 20, 90] }));
save('invalid-bad-capacity.xlsx', await buildWorkbook({ guests: ok, event: ['EV-01', 'Dinner', 'lots', 'host@basilbrass.example', 20, 90] }));
save('invalid-not-excel.xlsx', Buffer.from('PK this is not really a workbook'));
console.log('Samples written to public/samples');
