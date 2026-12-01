// Reads the roster workbook and checks it. Nothing here talks to guests.
import ExcelJS from 'exceljs';

export const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function cellText(v) {
  if (v == null) return '';
  if (typeof v !== 'object') return String(v).trim();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v.richText)) return v.richText.map((r) => r.text).join('').trim();
  if ('result' in v) return cellText(v.result); // formula cell
  if ('text' in v) return cellText(v.text); // hyperlink cell (mailto links)
  return '';
}

// First matching rule wins, so order matters ("reminder minutes" must not become the window).
const GUEST_COLS = [['id', /^(guest)?id$|^ref$/], ['email', /mail/], ['vip', /vip/], ['name', /name/]];
const EVENT_COLS = [
  ['reminderMinutes', /remind/], ['windowMinutes', /window|close|deadline|rsvp/],
  ['capacity', /capacity|seats/], ['hostEmail', /host|report/],
  ['eventId', /^(event)?id$/], ['eventName', /name|title/],
];
const REPLY_COLS = [['at', /min|time|offset|^at$/], ['email', /mail/],['text', /reply|text|message|body|response/], ['id', /id|guest/]];

function readTable(ws, cols) {
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const cells = [];
    row.eachCell({ includeEmpty: true }, (c, i) => { cells[i] = cellText(c.value); });
    if (cells.some(Boolean)) rows.push({ n, cells });
  });
  if (!rows.length) return { header: {}, rows: [] };
  const header = {};
  rows[0].cells.forEach((h, i) => {
    const key = norm(h);
    const hit = key && cols.find(([f, re]) => header[f] === undefined && re.test(key));
    if (hit) header[hit[0]] = i;
  });
  const data = rows.slice(1).map((r) => {
    const rec = { _row: r.n };
    for (const [f, i] of Object.entries(header)) rec[f] = r.cells[i] ?? '';
    return rec;
  });
  return { header, rows: data };
}

const pickSheet = (wb, nameRe, needed, exclude) =>
  wb.worksheets.find((w) => w !== exclude && nameRe.test(w.name)) ??
  wb.worksheets.find((w) => {
    if (w === exclude) return false;
    const first = [];
    w.getRow(1).eachCell((c) => first.push(norm(cellText(c.value))));
    return needed.every((re) => first.some((h) => re.test(h)));
  });

/** "Asha <asha@x.com>", "mailto:asha@x.com" and stray punctuation all become a plain address. */
const cleanEmail = (s) => { const t = String(s ?? '').trim(); const m = /<([^>]+)>/.exec(t); return (m ? m[1] : t).replace(/^mailto:/i, '').replace(/[;,.\s]+$/, '').trim(); };
const wholeNumber = (s) => (/^\d+(\.0+)?$/.test(String(s).trim()) ? Number(s) : NaN);
const isYes = (s) => /^(y|yes|true|1|vip|x|✓)$/i.test(String(s).trim());
const isNo = (s) => /^(|n|no|false|0|-|none|regular|standard)$/i.test(String(s).trim());

/** @returns {{ok:boolean, errors:string[], warnings:string[], event?:object, guests?:object[], replies?:object[], hostEmail?:string, eventId?:string}} */
export async function parseRoster(buffer) {
  const errors = [];
  const warnings = [];
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer);
  } catch {
    return { ok: false, errors: ['The file could not be read as an Excel workbook. Please upload the .xlsx template (older .xls and CSV files are not supported).'], warnings };
  }

  const guestWs = pickSheet(wb, /guest|roster|invitee/i, [/^(guest)?id$/, /mail/]);
  const eventWs = pickSheet(wb, /event|detail/i, [/capacity/], guestWs);
  if (!guestWs) errors.push('Missing sheet: the guest list sheet ("Guests") was not found.');
  if (!eventWs) errors.push('Missing sheet: the event details sheet ("Event") was not found.');

  // ---- Event sheet
  let event = { id: '', name: '', capacity: NaN, hostEmail: '', reminderMinutes: NaN, windowMinutes: NaN };
  if (eventWs) {
    const { header, rows } = readTable(eventWs, EVENT_COLS);
    if (!rows.length) errors.push('The Event sheet has no event row under the headings.');
    else {
      if (rows.length > 1) warnings.push('The Event sheet has more than one row; only the first row is used.');
      const r = rows[0];
      const need = { eventId: 'event ID', capacity: 'venue capacity', hostEmail: 'host email', reminderMinutes: 'reminder gap (minutes)', windowMinutes: 'RSVP window (minutes)' };
      for (const [f, label] of Object.entries(need)) if (header[f] === undefined) errors.push(`The Event sheet has no "${label}" column.`);
      event = {
        id: String(r.eventId ?? '').trim(),
        name: String(r.eventName ?? '').trim(),
        capacity: wholeNumber(r.capacity),
        hostEmail: cleanEmail(r.hostEmail),
        reminderMinutes: wholeNumber(r.reminderMinutes),
        windowMinutes: wholeNumber(r.windowMinutes),
      };
      if (header.eventId !== undefined && !event.id) errors.push('The event has no event ID.');
      if (/[\s\[\]]/.test(event.id)) errors.push(`The event ID "${event.id}" must not contain spaces or brackets.`);
      if (header.hostEmail !== undefined) {
        if (!event.hostEmail) errors.push('The event has no host email, so there is nobody to report the headcount to.');
        else if (!EMAIL_RE.test(event.hostEmail)) errors.push(`The host email "${event.hostEmail}" is not a valid email address.`);
      }
      if (header.capacity !== undefined && !(event.capacity >= 1)) errors.push(`Venue capacity must be a whole number of 1 or more (found "${r.capacity}").`);
      if (header.reminderMinutes !== undefined && !(event.reminderMinutes >= 1)) errors.push(`Reminder gap must be a whole number of minutes, 1 or more (found "${r.reminderMinutes}").`);
      if (header.windowMinutes !== undefined && !(event.windowMinutes >= 1)) errors.push(`RSVP window must be a whole number of minutes, 1 or more (found "${r.windowMinutes}").`);
      if (!event.name) { event.name = event.id; if (event.id) warnings.push('The event has no name; the event ID is used instead.'); }
      if (event.windowMinutes > 120) warnings.push('The RSVP window is longer than 120 minutes, but the owner expects the final headcount within two hours of the upload.');
      if (event.reminderMinutes >= event.windowMinutes) warnings.push('The reminder gap is not shorter than the RSVP window, so no reminders will be sent.');
    }
  }

  // ---- Guest sheet
  const guests = [];
  if (guestWs) {
    const { header, rows } = readTable(guestWs, GUEST_COLS);
    for (const [f, label] of [['id', 'ID'], ['email', 'email']]) if (header[f] === undefined) errors.push(`The Guests sheet has no "${label}" column.`);
    if (!rows.length) errors.push('The guest list is empty: no guests were found under the headings.');
    const ids = new Set();
    const emails = new Map();
    rows.forEach((r) => {
      const id = String(r.id ?? '').trim();
      const email = cleanEmail(r.email);
      const label = id || `row ${r._row}`;
      let bad = false;
      if (!id) { errors.push(`Guests sheet row ${r._row} has no guest ID.`); bad = true; }
      else if (ids.has(id)) { errors.push(`Guest ID ${id} appears more than once (row ${r._row}).`); bad = true; }
      ids.add(id);
      if (!email) { errors.push(`Guest ${label} (row ${r._row}) has no email address.`); bad = true; }
      else if (!EMAIL_RE.test(email)) { errors.push(`Guest ${label} (row ${r._row}) has an invalid email address: "${email}".`); bad = true; }
      else if (emails.has(email.toLowerCase())) warnings.push(`${label} shares the email ${email} with ${emails.get(email.toLowerCase())}; both will be emailed at that address.`);
      else emails.set(email.toLowerCase(), label);
      const vipRaw = String(r.vip ?? '').trim();
      if (!isYes(vipRaw) && !isNo(vipRaw)) warnings.push(`Guest ${label}: VIP value "${vipRaw}" is not Yes/No, so they are treated as not a VIP.`);
      if (!bad) guests.push({ id, name: String(r.name ?? '').trim() || id, email, vip: isYes(vipRaw) });
    });
  }

  // ---- Optional Replies sheet (lets one file carry a scripted scenario for testing)
  let replies;
  const repWs = wb.worksheets.find((w) => /repl/i.test(w.name));
  if (repWs) {
    replies = [];
    readTable(repWs, REPLY_COLS).rows.forEach((r) => {
      const at = Number(r.at);
      if (!r.text || !Number.isFinite(at) || at < 0 || !(r.id || r.email)) {
        warnings.push(`Replies sheet row ${r._row} was skipped (it needs a guest ID or email, a time in minutes and the reply text).`);
        return;
      }
      replies.push({ guest_id: r.id || undefined, email: r.email || undefined, at, text: String(r.text) });
    });
  }

  const ok = errors.length === 0;
  return { ok, errors, warnings, event, guests, replies, hostEmail: event.hostEmail, eventId: event.id };
}
