// Where live runs are remembered between requests.
// Production: Upstash Redis over REST (no extra package). Local/tests: a JSON file or plain memory.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

class Memory {
  constructor(file) { this.file = file; this.d = { kv: {}, sets: {}, locks: {}, inbound: [] }; this.persistent = !!file; if (file) try { this.d = { ...this.d, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* first run */ } }
  save() { if (!this.file) return; mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify(this.d)); }
  async get(k) { const v = this.d.kv[k]; return v === undefined ? null : JSON.parse(v); }
  async set(k, v) { this.d.kv[k] = JSON.stringify(v); this.save(); }
  async add(set, m) { (this.d.sets[set] ??= []); if (!this.d.sets[set].includes(m)) this.d.sets[set].push(m); this.save(); }
  async remove(set, m) { this.d.sets[set] = (this.d.sets[set] ?? []).filter((x) => x !== m); this.save(); }
  async members(set) { return [...(this.d.sets[set] ?? [])]; }
  async lock(name, seconds) { const now = Date.now(); if ((this.d.locks[name] ?? 0) > now) return false; this.d.locks[name] = now + seconds * 1000; this.save(); return true; }
  async unlock(name) { delete this.d.locks[name]; this.save(); }
  async push(list, v, cap = 500) { (this.d[list] ??= []).push(v); this.d[list] = this.d[list].slice(-cap); this.save(); }
  async drain(list) { const out = this.d[list] ?? []; this.d[list] = []; this.save(); return out; }
}

class Redis {
  constructor(url, token) { this.url = url; this.token = token; this.persistent = true; }
  async cmd(...args) {
    const r = await fetch(this.url, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify(args), signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    if (!r.ok || j.error) throw new Error(`Redis: ${j.error ?? r.status}`);
    return j.result;
  }
  async get(k) { const v = await this.cmd('GET', `bb:${k}`); return v == null ? null : JSON.parse(v); }
  async set(k, v) { await this.cmd('SET', `bb:${k}`, JSON.stringify(v)); }
  async add(set, m) { await this.cmd('SADD', `bb:set:${set}`, m); }
  async remove(set, m) { await this.cmd('SREM', `bb:set:${set}`, m); }
  async members(set) { return this.cmd('SMEMBERS', `bb:set:${set}`); }
  async lock(name, seconds) { return (await this.cmd('SET', `bb:lock:${name}`, '1', 'NX', 'EX', String(seconds))) === 'OK'; }
  async unlock(name) { await this.cmd('DEL', `bb:lock:${name}`); }
  async push(list, v, cap = 500) { await this.cmd('RPUSH', `bb:list:${list}`, JSON.stringify(v)); await this.cmd('LTRIM', `bb:list:${list}`, String(-cap), '-1'); }
  async drain(list) {
    const key = `bb:list:${list}`; const items = (await this.cmd('LRANGE', key, '0', '-1')) ?? [];
    if (items.length) await this.cmd('LTRIM', key, String(items.length), '-1'); // keep anything pushed meanwhile
    return items.map((x) => JSON.parse(x));
  }
}

let shared;
/** Picks Redis if configured, else a file (local) or plain memory (Vercel without Redis: runs will not survive). */
export function getStore(env = process.env) {
  if (shared) return shared;
  const url = env.UPSTASH_REDIS_REST_URL ?? env.KV_REST_API_URL; const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN;
  shared = url && token ? new Redis(url, token) : new Memory(env.VERCEL ? null : env.STORE_FILE ?? new URL('../.data/store.json', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
  return shared;
}
export const memoryStore = () => new Memory(null);
export const resetStore = () => { shared = undefined; };
