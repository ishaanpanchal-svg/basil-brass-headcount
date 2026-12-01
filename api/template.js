import { templateBuffer } from '../lib/xlsxOut.js';
import { CORS } from '../lib/http.js';

export const GET = async () =>
  new Response(await templateBuffer(), {
    headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': 'attachment; filename="roster-template.xlsx"', ...CORS },
  });
