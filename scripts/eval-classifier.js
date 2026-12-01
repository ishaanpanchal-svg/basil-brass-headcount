// Scores the reply readers against replies whose truth is known. Run: GEMINI_API_KEY=... npm run eval
import { classifyBatch, classifyRules } from '../lib/classify.js';
import { personaReplies } from '../lib/persona.js';

const guests = Array.from({ length: 40 }, (_, i) => ({ id: `G${i}`, vip: i % 5 === 0 }));
const items = [];
for (let seed = 1; seed <= 4; seed++) personaReplies({ windowMinutes: 90 }, guests, seed).replies.forEach((r) => items.push(r));
const list = items.map((r, i) => ({ key: String(i), text: r.text, truth: r.truth }));
const diet = (d) => JSON.stringify([...(d ?? [])].map((x) => `${x.item}x${x.count}`).sort());
const ok = (c, t) => c.intent === t.intent && (t.intent !== 'attending' || (c.plus_ones === t.plus_ones && diet(c.dietary) === diet(t.dietary)));

const rules = list.filter((l) => ok(classifyRules(l.text), l.truth)).length;
console.log(`rules : ${rules}/${list.length} fully right (${((rules / list.length) * 100).toFixed(1)}%)`);
if (process.env.GEMINI_API_KEY) {
  const got = await classifyBatch(list.map(({ key, text }) => ({ key, text })));
  const used = [...got.values()].filter((v) => v.source === 'gemini').length;
  const right = list.filter((l) => ok(got.get(l.key), l.truth)).length;
  console.log(`gemini: ${right}/${list.length} fully right (${((right / list.length) * 100).toFixed(1)}%), ${used} read by Gemini, rest fell back`);
  list.filter((l) => !ok(got.get(l.key), l.truth)).slice(0, 8).forEach((l) => console.log('  miss:', JSON.stringify(l.text), '→', JSON.stringify(got.get(l.key)), 'truth', JSON.stringify(l.truth)));
}
