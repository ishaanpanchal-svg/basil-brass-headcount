import { handleStatus, CORS } from '../lib/http.js';

export const config = { maxDuration: 60 };
export const GET = (request) => handleStatus(request);
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
