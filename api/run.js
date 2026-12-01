import { handleRun, json, CORS } from '../lib/http.js';

export const config = { maxDuration: 60 };

export const POST = (request) => handleRun(request);
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
export const GET = () =>
  json({
    service: 'Basil & Brass headcount',
    usage: 'POST the roster .xlsx to this URL as multipart field "file" (or as a raw body, or JSON {file_base64}). Optional: replies (JSON array of {guest_id, at, text}), simulate=true, seed=<number>.',
    template: '/api/template',
  });
