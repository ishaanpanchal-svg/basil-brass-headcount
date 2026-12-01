// The heartbeat. Something calls tick() every minute: it reads new mail, moves every running event forward,
// sends what is queued, and saves. Starting a run and reading its status live here too.
import { randomBytes } from 'node:crypto';
import { newRun, advance, flush, drained, matchMessage, readableReply, isBounce, view } from './live.js';
import { classifyBatch } from './classify.js';

const key = (id) => `run:${id}`;
/** Never let one slow call (a hung mail server) eat the whole 60 s function limit. */
const withTimeout = (p, ms, label) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${label} timed out`)), ms); })]).finally(() => clearTimeout(t)); };

/** Begin a live run: save it and send the first invitations. Returns the status view. */
export async function startRun({ roster, store, transport, now = Date.now() }) {
  const run = newRun({ event: roster.event, guests: roster.guests, now, mode: transport.mode });
  await store.set(key(run.runId), run);
  await store.add('active', run.runId);
  await flush(run, transport, { deadline: Date.now() + 30000, now });
  await store.set(key(run.runId), run);
  return run;
}

const norm = (m) => ({
  uid: m.uid, messageId: m.messageId ?? `<inj-${randomBytes(6).toString('hex')}@local>`, inReplyTo: [].concat(m.inReplyTo ?? []), references: [].concat(m.references ?? []),
  from: String(m.from ?? '').toLowerCase().trim(), subject: String(m.subject ?? ''), text: String(m.text ?? ''), date: Number(m.date) || Date.now(),
});

export async function tick({ store, transport, classify = (items) => classifyBatch(items, { timeoutMs: 8000 }), now = Date.now(), budgetMs = 40000 }) {
  if (!(await store.lock('tick', 55))) return { ok: true, skipped: 'busy' };
  const deadline = Date.now() + budgetMs; const summary = { ok: true, runs: 0, messages: 0, matched: 0, unmatched: 0, bounces: 0, errors: [] };
  try {
    const runs = (await Promise.all((await store.members('active')).map((id) => store.get(key(id))))).filter(Boolean);
    summary.runs = runs.length;
    const inbox = await withTimeout(transport.fetchNew([...new Set(runs.map((r) => r.event.id))]), 15000, 'inbox').catch((e) => { summary.errors.push(`inbox: ${e.message}`); return { messages: [], markSeen: async () => {} }; });
    const msgs = [...inbox.messages, ...(await store.drain('inbound'))].map(norm);
    summary.messages = msgs.length;

    const byRun = new Map();
    for (const m of msgs) {
      if (m.from === transport.from) continue; // our own sent mail
      if (isBounce(m)) { // a guest address that bounced: remember it so the host can see it
        summary.bounces++;
        for (const r of runs) for (const g of Object.values(r.guests)) if (m.text.toLowerCase().includes(g.g.email.toLowerCase())) { g.bounced = true; r.log.push({ t: now, msg: `Email to ${g.g.email} bounced` }); }
        continue;
      }
      const hit = matchMessage(m, runs);
      if (!hit) { summary.unmatched++; await store.push('unmatched', { t: now, from: m.from, subject: m.subject }, 50); continue; }
      summary.matched++;
      if (!byRun.has(hit.run.runId)) byRun.set(hit.run.runId, []);
      byRun.get(hit.run.runId).push({ guestId: hit.guestId, text: readableReply(m.text), date: m.date, messageId: m.messageId });
    }

    for (const run of runs) {
      try {
        await advance(run, { now, inbound: byRun.get(run.runId) ?? [], classify });
        await store.set(key(run.runId), run); // save before sending: at most once beats twice
        await flush(run, transport, { deadline, now });
        if (run.phase === 'closed' && drained(run)) await store.remove('active', run.runId);
      } catch (e) { summary.errors.push(`${run.runId}: ${e.message}`); run.log.push({ t: now, msg: `Error: ${e.message}` }); }
      await store.set(key(run.runId), run);
    }
    await withTimeout(inbox.markSeen(inbox.messages.map((m) => m.uid)), 10000, 'markSeen').catch((e) => summary.errors.push(`markSeen: ${e.message}`));
    await store.set('lastTick', Date.now());
  } finally { await store.unlock('tick'); }
  return summary;
}

/** Status for one run. If nobody has ticked for a while, tick first so a watched run never stalls. */
export async function status({ id, store, transport, now = Date.now(), maybeTick = true }) {
  if (maybeTick && now - ((await store.get('lastTick')) ?? 0) > 20000) await tick({ store, transport, now }).catch(() => {});
  const run = await store.get(key(id));
  return run ? view(run, Date.now()) : null;
}

export const listRuns = async (store) => (await Promise.all((await store.members('active')).map((id) => store.get(key(id))))).filter(Boolean).map((r) => ({ run_id: r.runId, event: r.event.id, phase: r.phase }));

// ---- Keeping the clock going without a cron job. After each tick, while any event is running, we ask a
// free delayed-message service (Upstash QStash) to call /api/tick again in ~45 s. It retries on failure,
// so the chain survives slow or failed calls. Without QStash credentials the app calls itself instead.
const CHAIN_MS = 150000; // a chain with no heartbeat for this long is presumed dead and restarted

/** Seconds until something is due (a reminder round or a window close), so the next call lands on time. */
export function nextDelay(runs, now = Date.now()) {
  let best = 45;
  for (const r of runs) {
    if (r.phase === 'closed') { best = Math.min(best, 5); continue; } // emails still draining
    const W = r.event.windowMinutes * 60000; const gap = r.event.reminderMinutes * 60000; const el = now - r.createdAt;
    for (const t of [W, gap, 2 * gap]) if (t < W + 1 && t > el) best = Math.min(best, Math.ceil((t - el) / 1000) + 1);
  }
  return Math.max(5, best);
}

/** One tick, then (if runs are still active) schedule the next call via `spawn`. */
export async function loop({ store, transport, spawn, classify }) {
  try { await withTimeout(tick({ store, transport, ...(classify ? { classify } : {}) }), 40000, 'tick'); } catch { /* the next tick retries */ }
  const ids = await store.members('active'); const more = ids.length > 0;
  if (more) {
    const runs = (await Promise.all(ids.map((id) => store.get(key(id))))).filter(Boolean);
    await store.set('chainUntil', Date.now() + CHAIN_MS); await spawn(nextDelay(runs));
  }
  return { ok: true, continuing: more };
}

/** If runs are active but nobody is going to call us again, start the chain. */
export async function ensureChain({ store, spawn }) {
  if (!(await store.members('active')).length) return false;
  if (((await store.get('chainUntil')) ?? 0) > Date.now()) return false; // a chain is alive
  await store.set('chainUntil', Date.now() + CHAIN_MS);
  await spawn();
  return true;
}
