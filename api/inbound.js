import { handleInbound, CORS } from '../lib/http.js';

export const POST = (request) => handleInbound(request);
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
