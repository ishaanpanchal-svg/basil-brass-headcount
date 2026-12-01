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

// ---- Self-ticking: no outside scheduler needed. One invocation ticks every few seconds for ~50 s,
// then calls the endpoint again to carry on, until no run is active. Only one such chain lives at a time.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Keep ticking for `seconds`, then (if runs are still active) hand over to a fresh invocation via `spawn`. */
export async function loop({ store, transport, spawn, seconds = 30, everyMs = 15000, classify }) {
  if (!(await store.lock('chain', Math.ceil(seconds) + 25))) return { skipped: 'another chain is running' };
  const end = Date.now() + seconds * 1000; let ticks = 0;
  try {
    for (;;) {
      const began = Date.now();
      try { await withTimeout(tick({ store, transport, ...(classify ? { classify } : {}) }), 25000, 'tick'); } catch { /* the next tick retries; the hand-over below must still happen */ }
      ticks++;
      // Stay well inside the 60 s function limit: leave room for one more tick and the hand-over.
      if (Date.now() + (Date.now() - began) + everyMs >= end) break;
      await sleep(everyMs);
    }
  } finally { await store.unlock('chain'); }
  const more = (await store.members('active')).length > 0;
  if (more) await spawn();
  return { ok: true, ticks, continuing: more };
}

/** If runs are active but no chain is alive (e.g. a hand-over failed), start one. */
export async function ensureChain({ store, spawn }) {
  if (!(await store.members('active')).length) return false;
  if (!(await store.lock('chain', 1))) return false; // a chain is alive
  await store.unlock('chain');
  await spawn();
  return true;
}
