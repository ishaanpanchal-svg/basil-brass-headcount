// A seeded "pretend guests" generator, so the demo (and the tests) can run without real inboxes.
// Each generated reply carries the truth it was written from, so classifiers can be scored.

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const YES = ['Yes, count me in!', 'Happy to attend. See you there.', 'Confirmed from my side, thanks for the invite.', 'Yes, definitely coming.', "I'll be there. Just me."];
// [text, plus_ones]
const PLUS = [['Yes, will bring my wife.', 1], ['Count me in, plus my husband.', 1], ['Coming, and bringing 2 colleagues along.', 2], ["I'll be there with a friend.", 1], ["We'll be 3 of us: me, my wife and our son.", 2], ['Yes! Bringing my partner.', 1], ['Attending with my wife and two kids.', 3]];
// [suffix, item, everyone?]
const DIET = [[" I'm vegetarian.", 'vegetarian'], [' No nuts please, I have a severe allergy.', 'nut allergy'], [' Jain food please.', 'jain'], [' I am vegan.', 'vegan'], [' Gluten-free for me.', 'gluten-free'], [' Halal only please.', 'halal']];
const NO = ["Sorry, can't make it this time.", "Unfortunately I won't be able to attend.", "I'm travelling that week, will have to pass.", 'Thanks but no, I am unavailable.'];
const MAYBE = ['Maybe, let me check my calendar.', 'Not sure yet, will let you know.', 'Might be able to come, depends on a client call.', "Tentative, I'll try."];
const MAYBE_YES = ['Checked, yes I can make it.', "Confirmed, I'll be there."];
const MAYBE_NO = ["Checked, sadly can't make it."];
const STUCK = ['Still not sure, sorry.', "Will try but can't promise.", 'Automatic reply: I am out of office until Monday.'];
const OPTOUT = ['Please stop emailing me about this.', "Remove me from your list, don't contact me again.", "Leave me alone, I'm not interested. Unsubscribe."];

const WEIGHTS = {
  vip: [['yes', 22], ['plus', 25], ['diet', 10], ['no', 7], ['silent', 14], ['maybeYes', 8], ['maybeNo', 4], ['stuck', 6], ['optout', 2], ['plusDiet', 2]],
  guest: [['yes', 26], ['plus', 16], ['diet', 12], ['plusDiet', 8], ['no', 12], ['maybeYes', 5], ['maybeNo', 3], ['stuck', 4], ['optout', 3], ['silent', 11]],
};

/** @returns {{replies:{guest_id:string,at:number,text:string,truth:object}[]}} */
export function personaReplies(event, guests, seed = 1) {
  const rnd = rng(seed);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const weighted = (list) => { let r = rnd() * list.reduce((n, [, w]) => n + w, 0); for (const [k, w] of list) if ((r -= w) < 0) return k; return list[0][0]; };
  const W = event.windowMinutes;
  const when = () => Math.max(1, Math.min(W - 1, Math.round(W * (0.03 + rnd() * 0.9))));
  const replies = [];
  for (const g of guests) {
    const kind = weighted(g.vip ? WEIGHTS.vip : WEIGHTS.guest);
    const at = when();
    const add = (text, atAt, truth) => replies.push({ guest_id: g.id, at: atAt, text, truth });
    const diet = () => pick(DIET);
    switch (kind) {
      case 'yes': add(pick(YES), at, { intent: 'attending', plus_ones: 0, dietary: [] }); break;
      case 'plus': { const [t, p] = pick(PLUS); add(t, at, { intent: 'attending', plus_ones: p, dietary: [] }); break; }
      case 'diet': { const [s, item] = diet(); add(pick(YES).replace(' Just me.', '') + s, at, { intent: 'attending', plus_ones: 0, dietary: [{ item, count: 1 }] }); break; }
      case 'plusDiet': { const [t, p] = pick(PLUS); const [s, item] = diet(); add(t + s, at, { intent: 'attending', plus_ones: p, dietary: [{ item, count: 1 }] }); break; }
      case 'no': add(pick(NO), at, { intent: 'declined', plus_ones: 0, dietary: [] }); break;
      case 'optout': add(pick(OPTOUT), at, { intent: 'optout', plus_ones: 0, dietary: [] }); break;
      case 'maybeYes': add(pick(MAYBE), at, { intent: 'unclear' }); add(pick(MAYBE_YES), Math.min(W - 1, at + 2 + Math.floor(rnd() * 8)), { intent: 'attending', plus_ones: 0, dietary: [] }); break;
      case 'maybeNo': add(pick(MAYBE), at, { intent: 'unclear' }); add(pick(MAYBE_NO), Math.min(W - 1, at + 2 + Math.floor(rnd() * 8)), { intent: 'declined', plus_ones: 0, dietary: [] }); break;
      case 'stuck': add(pick(MAYBE), at, { intent: 'unclear' }); add(pick(STUCK), Math.min(W - 1, at + 2 + Math.floor(rnd() * 8)), { intent: 'unclear' }); break;
      default: break; // silent
    }
  }
  return { replies };
}
