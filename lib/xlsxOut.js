// Builds the roster template and the sample files.
import ExcelJS from 'exceljs';

export const GUEST_HEAD = ['Guest ID', 'Name', 'Email', 'VIP'];
export const EVENT_HEAD = ['Event ID', 'Event Name', 'Venue Capacity', 'Host Email', 'Reminder Gap (minutes)', 'RSVP Window (minutes)'];

function style(ws, widths) {
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F5A3D' } };
  ws.columns.forEach((c, i) => { c.width = widths[i]; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

/** @param {{guests?:any[][], event?:any[]|null, replies?:any[][]|null, guestsSheet?:boolean, eventSheet?:boolean}} o */
export async function buildWorkbook({ guests = [], event = null, replies = null, guestsSheet = true, eventSheet = true } = {}) {
  const wb = new ExcelJS.Workbook();
  if (guestsSheet) { const ws = wb.addWorksheet('Guests'); ws.addRow(GUEST_HEAD); guests.forEach((g) => ws.addRow(g)); style(ws, [12, 28, 34, 8]); }
  if (eventSheet) { const ws = wb.addWorksheet('Event'); ws.addRow(EVENT_HEAD); if (event) ws.addRow(event); style(ws, [12, 36, 16, 30, 22, 22]); }
  if (replies) { const ws = wb.addWorksheet('Replies'); ws.addRow(['Guest ID', 'Minutes after first email', 'Reply']); replies.forEach((r) => ws.addRow(r)); style(ws, [12, 24, 70]); }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const templateBuffer = () =>
  buildWorkbook({
    guests: [['G001', 'Asha Rao', 'asha@example.com', 'Yes'], ['G002', 'Vikram Shah', 'vikram@example.com', 'No']],
    event: ['EV-01', 'Client Dinner', 50, 'host@example.com', 20, 90],
  });
