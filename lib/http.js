// Shared request handling for /api/run. Never throws: every failure becomes a JSON error and the app keeps running.
import { processRoster } from './pipeline.js';

const MAX_BYTES = 4 * 1024 * 1024; // Vercel's request body limit is 4.5 MB
export const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': '*' };
export const json = (body, status = 200) => new Response(JSON.stringify(body, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS } });
const fail = (status, ...errors) => json({ ok: false, code: 'BAD_REQUEST', errors, emails: [], stats: { guestEmails: 0, emailsSent: 0 } }, status);

const asBool = (v) => /^(1|true|yes|on)$/i.test(String(v ?? ''));
function parseReplies(raw) {
  if (raw == null || raw === '') return undefined;
  const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const list = Array.isArray(v) ? v : v?.replies;
  if (!Array.isArray(list)) throw new Error('"replies" must be a JSON array of {guest_id, at, text}.');
  return list;
}

export async function handleRun(request, deps = {}) {
  try {
    const url = new URL(request.url);
    const type = request.headers.get('content-type') ?? '';
    let bytes; let repliesRaw = url.searchParams.get('replies'); let simulate = url.searchParams.get('simulate'); let seed = url.searchParams.get('seed');

    if (type.includes('multipart/form-data')) {
      const fd = await request.formData();
      const f = fd.get('file') ?? [...fd.values()].find((v) => typeof v !== 'string');
      if (!f || typeof f === 'string') return fail(400, 'No file was uploaded. Send the roster as a multipart field named "file".');
      bytes = Buffer.from(await f.arrayBuffer());
      repliesRaw = fd.get('replies') ?? repliesRaw; simulate = fd.get('simulate') ?? simulate; seed = fd.get('seed') ?? seed;
    } else if (type.includes('application/json')) {
      const b = await request.json();
      if (!b?.file_base64) return fail(400, 'JSON body must contain "file_base64" (the .xlsx file, base64-encoded).');
      bytes = Buffer.from(String(b.file_base64).replace(/^data:[^,]*,/, ''), 'base64');
      repliesRaw = b.replies ?? repliesRaw; simulate = b.simulate ?? simulate; seed = b.seed ?? seed;
    } else {
      bytes = Buffer.from(await request.arrayBuffer()); // raw .xlsx body
    }

    if (!bytes.length) return fail(400, 'The uploaded file is empty.');
    if (bytes.length > MAX_BYTES) return fail(413, 'The file is larger than 4 MB. A roster should be far smaller than this.');
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return fail(415, 'That is not an .xlsx file. Please upload the Excel roster template.');

    let replies;
    try { replies = parseReplies(repliesRaw); } catch (e) { return fail(400, `Could not read "replies": ${e.message}`); }
    const n = Number(seed);
    const out = await processRoster({ buffer: bytes, replies, simulate: asBool(simulate), seed: Number.isFinite(n) ? n : 1, ...deps });
    return json(out, out.ok ? 200 : 422);
  } catch (e) {
    return json({ ok: false, code: 'SERVER_ERROR', errors: ['Something went wrong while processing the file. Nothing was sent to guests.'], emails: [], stats: { guestEmails: 0, emailsSent: 0 } }, 500);
  }
}
