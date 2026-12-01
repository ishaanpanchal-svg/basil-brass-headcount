// Basil & Brass Headcount Desk: upload, run, replay the window, review the final email.
// All guest text is untrusted, so the page only ever sets textContent (never innerHTML).
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};
const svg = (markup) => { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstChild; };
const stage = $('#stage');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

let file = null; let player = null; let lastResult = null;
const KIND = { invite: 'Invitation', reminder1: 'Reminder 1', reminder2: 'Reminder 2', clarify: 'Clarifying question', confirm: 'Seat confirmed', waitlist: 'Waitlist notice', escalation: 'VIP escalation', final: 'Final headcount', roster_problem: 'Roster problem' };
const LABEL = { ATTENDING: 'Attending', DECLINED: 'Declined', WAITLISTED: 'Waitlisted', NO_REPLY: 'No reply', CLARIFYING: 'Clarifying', INVITED: 'Invited' };
const fmt = (m) => `${Math.floor(m)}`;

// ---------- file selection ----------
function setFile(f, label) {
  file = f;
  $('#drop').classList.toggle('has', !!f);
  $('#dropTitle').textContent = f ? label || f.name : 'Drop the .xlsx here';
  $('#dropSub').textContent = f ? 'Click to choose a different file' : 'or click to choose a file';
  $('#run').disabled = !f;
}
const drop = $('#drop'); const input = $('#file');
input.addEventListener('change', () => input.files[0] && setFile(input.files[0]));
drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => e.dataTransfer.files[0] && setFile(e.dataTransfer.files[0]));
$('#run').addEventListener('click', () => run(false));
const syncMode = () => { const demo = $('#sim').checked; $('#run').textContent = demo ? 'Run demo' : 'Start live event'; $('#run').classList.toggle('live', !demo); $('#seedRow').hidden = !demo; };
$('#sim').addEventListener('change', syncMode); syncMode();
document.querySelectorAll('[data-s]').forEach((b) => b.addEventListener('click', async () => {
  try {
    const r = await fetch(`/samples/${b.dataset.s}.xlsx`); if (!r.ok) throw new Error();
    setFile(new File([await r.blob()], `${b.dataset.s}.xlsx`), `${b.textContent} (${b.dataset.s}.xlsx)`); run(true); // examples always run as a demo
  } catch { showError(['Could not load that example file.']); }
}));

// ---------- run ----------
let poll = 0; let token = 0; let liveHandle = null;
async function run(forceDemo = false) {
  if (!file) return;
  const demo = forceDemo === true || $('#sim').checked;
  if (!demo && !confirm('This will send REAL emails to every guest listed in the file, and the final headcount to the host. Continue?')) return;
  clearTimeout(poll); token++; liveHandle = null; player?.stop();
  $('#run').disabled = true;
  stage.replaceChildren(el('div', { class: 'card spin' }, el('i'), el('div', {}, el('b', {}, demo ? 'Sending invitations and reading replies…' : 'Checking the roster and sending the invitations…'), el('div', {}, demo ? 'The first run can take a few seconds while Gemini reads the guests’ replies.' : 'Large rosters can take up to a minute.'))));
  const fd = new FormData();
  fd.set('file', file, file.name); fd.set('simulate', demo ? 'true' : 'false'); fd.set('seed', $('#seed').value || '1');
  try {
    const res = await fetch('/api/run', { method: 'POST', body: fd });
    let data; try { data = await res.json(); } catch { data = { ok: false, errors: [`The server answered with an unexpected response (${res.status}).`], emails: [], stats: { guestEmails: 0 } }; }
    lastResult = data;
    if (data.ok && data.run_id) return watchLive(data);
    data.ok ? showResult(data) : showError(data.errors, data);
  } catch {
    showError(['Could not reach the server. Check your connection and try again. Nothing was sent to guests.']);
  } finally { $('#run').disabled = !file; }
}

/** A real run: poll its status until the window has closed and every email is out. */
async function watchLive(start) {
  const id = start.run_id; const mine = ++token;
  const step = async () => {
    if (mine !== token) return;
    try {
      const s = await (await fetch(`/api/status?id=${encodeURIComponent(id)}`)).json();
      if (s.ok === false) return showError(s.errors ?? ['Lost track of this run.']);
      const r = liveToResult(s, start.warnings ?? []);
      lastResult = s;
      if (liveHandle) liveHandle.update(r); else liveHandle = showResult(r, true);
      if (!(s.phase === 'closed' && s.stats.pending === 0)) poll = setTimeout(step, 5000);
    } catch { poll = setTimeout(step, 8000); }
  };
  step();
}

/** Shape a live status like a finished simulation so the same screen can show it. */
function liveToResult(s, warnings) {
  const t = s.elapsed_minutes; const readers = {};
  s.replies.forEach((x) => { const k = x.parsed?.source ?? 'rules'; readers[k] = (readers[k] ?? 0) + 1; });
  const timeline = [
    ...s.emails.map((e) => ({ type: 'email', ...e })),
    ...s.replies.map((x) => ({ type: 'reply', t: x.t, guestId: x.guestId, text: x.text, late: x.late, parsed: x.parsed ?? { intent: 'unclear', plus_ones: 0, dietary: [], source: 'rules' } })),
    ...s.guests.map((g) => ({ type: 'status', t: Math.max(t, ...s.emails.map((e) => e.t), 0), guestId: g.id, status: g.status, party: g.party })),
  ];
  const c = s.stats;
  return { ok: true, live: true, mode: s.mode, phase: s.phase, minutes_left: s.minutes_left, elapsed_minutes: Math.max(t, ...s.emails.map((e) => e.t), 0), event: s.event, guests: s.guests, timeline, warnings, repliesSource: 'live', final: s.final, emails: s.emails, repliesRead: readers,
    stats: { ATTENDING: c.ATTENDING ?? 0, WAITLISTED: c.WAITLISTED ?? 0, DECLINED: c.DECLINED ?? 0, NO_REPLY: c.NO_REPLY ?? 0, total: c.total ?? 0, pending: c.pending, emailsSent: c.sent, guestEmails: s.emails.filter((e) => e.guestId && e.kind !== 'escalation').length } };
}

function showError(errors, data = {}) {
  const host = (data.emails ?? [])[0];
  stage.replaceChildren(el('section', { class: 'card err' },
    el('h2', {}, 'This roster can’t be used'),
    el('ul', {}, errors.map((e) => el('li', {}, e))),
    el('div', {}, el('span', { class: 'zero' }, '✓ 0 emails sent to guests')),
    host ? el('div', { class: 'warn' }, el('b', {}, 'The host was told instead: '), el('pre', { class: 'mail', style: 'margin-top:8px' }, `To: ${host.to}\nSubject: ${host.subject}\n\n${host.body}`))
      : el('div', { class: 'warn' }, 'There is no usable host email in this file, so nobody was emailed. Fix the file and upload it again.')));
}

// ---------- result ----------
function showResult(r, live = false) {
  const ev = r.event; const W = ev.windowMinutes; const G = ev.reminderMinutes;
  const names = new Map(r.guests.map((g) => [g.id, g]));
  let events = toEvents(r);
  const srcLabel = { simulated: 'Simulated crowd', 'replies-sheet': 'Replies sheet in file', request: 'Replies supplied by the request', none: 'No guest replies supplied', live: 'Real email replies' }[r.repliesSource];

  const timeEl = el('div', { class: 'time' }); const fill = el('div', { class: 'fill' }); const slider = el('input', { type: 'range', min: 0, max: W, step: 0.1, value: 0, disabled: live, 'aria-label': 'Scrub the RSVP window' });
  const markers = [];
  for (let k = 1; k <= 2; k++) if (k * G < W) markers.push([k * G, `Reminder ${k}`]);
  markers.push([W, 'Window closes']);
  const bar = el('div', { class: 'bar' }, fill, markers.map(([t, l]) => { const m = el('div', { class: 'mk', style: `left:${(t / W) * 100}%` }, el('span', {}, l)); if (t === W) m.style.left = 'calc(100% - 2px)'; return m; }), slider);
  const playBtn = el('button', { class: 'on' }, 'Pause');
  const speeds = [['Slow', 2], ['Normal', 6], ['Fast', 20]];
  const spBtns = speeds.map(([n, v]) => el('button', { 'data-v': v, onclick: () => { player.speed = v; paintSpeed(); player.play(); } }, n));
  const paintSpeed = () => spBtns.forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === player.speed));

  const gauge = el('div', { class: 'card gauge' }, el('h3', {}, 'Seats'));
  const outbox = el('div', { class: 'card' }, el('h3', {}, 'Outbox: emails sent'));
  const inbox = el('div', { class: 'card' }, el('h3', {}, 'Inbox: guest replies, as read'));
  const tableCard = el('div', { class: 'card' }, el('h2', {}, 'Guests'));
  const finalBox = el('div'); const escBox = el('div');

  stage.replaceChildren(
    el('section', { class: 'card' }, el('div', { class: 'event' },
      el('div', {}, el('div', { class: 'id' }, ev.id), el('h2', {}, ev.name)),
      el('ul', { class: 'facts' },
        el('li', {}, 'Guests ', el('b', {}, r.guests.length)), el('li', {}, 'Capacity ', el('b', {}, ev.capacity)),
        el('li', {}, 'Reminder every ', el('b', {}, `${G} min`)), el('li', {}, 'Window ', el('b', {}, `${W} min`)),
        el('li', {}, 'Host ', el('b', {}, ev.hostEmail)), el('li', {}, 'Replies: ', el('b', {}, srcLabel)))),
      r.warnings.length ? el('div', { class: 'warn' }, el('b', {}, 'Heads up'), el('ul', {}, r.warnings.slice(0, 6).map((w) => el('li', {}, w)), r.warnings.length > 6 ? el('li', {}, `…and ${r.warnings.length - 6} more`) : null)) : null),
    el('section', { class: 'card' },
      el('div', { class: 'clock' }, timeEl, live ? el('div', { class: 'ctrls' }, el('span', { class: 'tag attending' }, r.mode === 'live' ? 'LIVE · real emails' : 'LOG-ONLY · nothing is sent'), el('span', { class: 'fine', style: 'margin:0' }, 'Updates every few seconds')) : el('div', { class: 'ctrls' }, playBtn,
        el('button', { onclick: () => player.restart() }, 'Restart'), el('span', { class: 'sp' }, spBtns), el('button', { onclick: () => player.finish() }, 'Skip to end'))),
      bar, el('div', { class: 'bar-gap' })),
    el('div', { class: 'trio' }, gauge, outbox, inbox),
    finalBox, escBox, tableCard);

  // ---- renderers (rebuilt whenever a new event has happened)
  const diets = new Map();
  function paint(k, prev) {
    const status = new Map(r.guests.map((g) => [g.id, { s: 'INVITED', party: 0 }]));
    const mails = []; const replies = []; const rem = new Map(); const clar = new Set(); const optout = new Set();
    for (let i = 0; i < k; i++) {
      const e = events[i];
      if (e.type === 'status') status.set(e.guestId, { s: e.status, party: e.party });
      else if (e.type === 'email') { mails.push(e); if (e.kind?.startsWith('reminder')) rem.set(e.guestId, (rem.get(e.guestId) ?? 0) + 1); if (e.kind === 'clarify') clar.add(e.guestId); }
      else if (e.type === 'reply') { replies.push(e); if (e.parsed.intent === 'attending' && !e.late) diets.set(e.guestId, e.parsed.dietary); if (e.parsed.intent === 'optout') optout.add(e.guestId); }
    }
    const closed = live ? r.phase === 'closed' : k === events.length;
    // seats
    let req = 0; let wait = 0;
    status.forEach((v) => { if (v.s === 'ATTENDING') req += v.party; if (v.s === 'WAITLISTED') wait++; });
    const used = Math.min(req, ev.capacity); const circ = 2 * Math.PI * 70; const full = req >= ev.capacity;
    gauge.replaceChildren(el('h3', {}, 'Seats'),
      svg(`<svg viewBox="0 0 170 170"><circle cx="85" cy="85" r="70" fill="none" stroke="#ece5d2" stroke-width="14"/><circle cx="85" cy="85" r="70" fill="none" stroke="${full ? '#b8893b' : '#1d5c3f'}" stroke-width="14" stroke-linecap="round" stroke-dasharray="${(used / ev.capacity) * circ} ${circ}" transform="rotate(-90 85 85)" style="transition:stroke-dasharray .4s"/></svg>`),
      el('div', { class: 'big' }, closed ? r.stats.total : req), el('div', { class: 'cap' }, `${closed ? 'seated' : 'seats asked for'} of ${ev.capacity}`),
      el('div', { class: 'over' }, closed ? (wait ? `${wait} on the waitlist` : '') : req > ev.capacity ? `${req - ev.capacity} over: waitlist at close` : ''));
    // outbox
    const kinds = {}; mails.forEach((m) => { const g = m.kind.startsWith('reminder') ? 'reminders' : m.kind; kinds[g] = (kinds[g] ?? 0) + 1; });
    outbox.replaceChildren(el('h3', {}, 'Outbox: emails sent'),
      el('div', { class: 'counts' }, Object.entries(kinds).map(([n, v]) => el('span', {}, el('b', {}, v), ' ', n === 'reminders' ? 'reminders' : (KIND[n] ?? n).toLowerCase()))),
      el('ul', { class: 'feed' }, mails.length ? mails.slice(-30).reverse().map((m) => el('li', { class: m.kind === 'escalation' ? 'esc' : '' },
        el('div', { class: 'meta' }, el('span', {}, `T+${fmt(m.t)} min${m.status && m.status !== 'sent' ? ' · ' + m.status : ''}`), el('span', {}, KIND[m.kind] ?? m.kind)),
        el('div', {}, el('span', { class: 'who' }, m.guestId && m.kind !== 'escalation' ? names.get(m.guestId)?.name : 'Host'), live ? ` <${m.to}>` : '', ' · ', m.subject))) : el('li', { class: 'idle' }, 'Waiting to send…')));
    // inbox
    inbox.replaceChildren(el('h3', {}, 'Inbox: guest replies, as read'),
      el('ul', { class: 'feed' }, replies.length ? replies.slice(-25).reverse().map((e) => {
        const p = e.parsed;
        return el('li', {}, el('div', { class: 'meta' }, el('span', { class: 'who' }, names.get(e.guestId)?.name), el('span', {}, `T+${fmt(e.t)} min`)),
          el('q', {}, e.text),
          el('div', { class: 'tags' }, e.late ? el('span', { class: 'tag' }, 'late: window closed') : [el('span', { class: `tag ${p.intent}` }, p.intent === 'optout' ? 'asked to stop' : p.intent), p.plus_ones ? el('span', { class: 'tag' }, `+${p.plus_ones} guest${p.plus_ones > 1 ? 's' : ''}`) : null, (p.dietary ?? []).map((d) => el('span', { class: 'tag' }, `${d.item} ×${d.count}`))],
            el('span', { class: `tag ${p.source === 'gemini' ? 'ai' : 'rule'}` }, p.source === 'gemini' ? 'read by AI' : 'read by rules')));
      }) : el('li', { class: 'idle' }, 'No replies yet')));
    // table
    const rows = r.guests.map((g) => {
      const v = status.get(g.id); const changed = prev && prev.get(g.id)?.s !== v.s;
      const note = optout.has(g.id) ? 'Asked to be left alone' : clar.has(g.id) ? 'Asked to clarify' : '';
      return el('tr', { class: changed ? 'flash' : '' },
        el('td', { class: 'mono' }, g.id), el('td', {}, g.name, g.vip ? el('span', { class: 'vip' }, 'VIP') : null),
        el('td', {}, el('span', { class: `st ${v.s}` }, LABEL[v.s] ?? v.s)), el('td', { class: 'mono' }, v.party || '–'),
        el('td', {}, v.s === 'ATTENDING' ? (diets.get(g.id) ?? []).map((d) => `${d.item} ×${d.count}`).join(', ') : ''),
        el('td', {}, el('span', { class: 'dots', title: 'Reminders sent' }, '●'.repeat(rem.get(g.id) ?? 0)), note ? ` ${note}` : ''));
    });
    tableCard.replaceChildren(el('h2', {}, 'Guests'), el('div', { class: 'tablewrap' }, el('table', {}, el('thead', {}, el('tr', {}, ['ID', 'Guest', 'Status', 'Seats', 'Dietary', 'Reminders / notes'].map((h) => el('th', {}, h)))), el('tbody', {}, rows))),
      el('div', { class: 'legend' }, el('span', {}, '● = one reminder sent (two at most)'), el('span', {}, 'Seats = guest + plus-ones'), el('span', {}, 'Declined and opted-out guests are never emailed again')));
    return status;
  }

  function reveal() {
    if (finalBox.dataset.done) return;
    finalBox.dataset.done = '1';
    const f = r.final; const max = Math.max(1, ...f.dietary.map((d) => d.count));
    const escs = r.emails.filter((e) => e.kind === 'escalation');
    const copy = el('button', { class: 'btn2', onclick: async () => { try { await navigator.clipboard.writeText(`Subject: ${f.subject}\n\n${f.body}`); copy.textContent = 'Copied ✓'; } catch { copy.textContent = 'Select the text to copy'; } } }, 'Copy email');
    finalBox.append(el('section', { class: 'card final' },
      el('div', { class: 'hd' }, el('h2', {}, 'Final headcount'), el('div', {}, copy, ' ', el('button', { class: 'btn2', onclick: () => { const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(lastResult, null, 2)], { type: 'application/json' })), download: `${ev.id}-result.json` }); a.click(); } }, 'Download JSON'))),
      el('div', { class: 'mailhead' }, el('div', {}, el('b', {}, 'To: '), f.to), el('div', {}, el('b', {}, 'Subject: '), f.subject)),
      el('div', { class: 'totals' },
        el('div', { class: 'tot' }, el('b', {}, f.total), el('span', {}, 'Total headcount, with plus-ones')),
        el('div', { class: 'tot' }, el('b', {}, r.stats.ATTENDING), el('span', {}, 'Guests attending')),
        el('div', { class: 'tot' }, el('b', {}, r.stats.WAITLISTED), el('span', {}, 'Waitlisted')),
        el('div', { class: 'tot' }, el('b', {}, r.stats.DECLINED), el('span', {}, 'Declined')),
        el('div', { class: 'tot' }, el('b', {}, r.stats.NO_REPLY), el('span', {}, 'No reply'))),
      el('pre', { class: 'mail' }, f.body),
      f.dietary.length ? el('div', { class: 'diet' }, el('h3', {}, 'Dietary summary'), f.dietary.map((d) => el('div', {}, el('span', {}, d.item), el('i', { style: `width:${(d.count / max) * 100}%` }), el('b', {}, d.count)))) : null,
      el('div', { class: 'gate' }, svg('<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/></svg>'),
        el('div', {}, el('b', {}, 'Host review gate. '), 'This email goes to the host only. You check it, then pass the numbers to the caterer yourself: this system never contacts the caterer.'))));
    if (escs.length) escBox.append(el('section', { class: 'card' }, el('h2', {}, `${escs.length} VIP escalation${escs.length > 1 ? 's' : ''}`), el('p', { style: 'margin:0 0 4px;color:var(--muted)' }, 'These VIPs never replied. They are not counted. Sent to the host straight away, as separate emails.'),
      el('div', { class: 'esc-list' }, escs.map((e) => el('div', { class: 'escard' }, el('b', {}, e.subject), el('div', {}, e.body))))));
    const s = r.repliesRead; const parts = Object.entries(s).map(([k, v]) => `${v} replies read by ${k === 'gemini' ? 'Gemini' : 'rules'}`);
    escBox.append(el('p', { class: 'fine', style: 'text-align:center;margin:0' }, `${r.stats.emailsSent} emails in total (${r.stats.guestEmails} to guests, ${r.stats.emailsSent - r.stats.guestEmails} to the host, 0 to the caterer)${parts.length ? ' · ' + parts.join(', ') : ''}`));
    finalBox.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
  }

  // ---- player
  let prevStatus = null; let lastK = -1; let lastSig = '';
  player = {
    cur: 0, speed: reduced ? 1e6 : 6, playing: false, raf: 0, last: 0,
    update() {
      let k = 0; while (k < events.length && events[k].t <= this.cur) k++;
      const tail = live ? (r.phase === 'closed' ? ' · window closed' : ` · closes in ${Math.ceil(r.minutes_left)} min`) : '';
      timeEl.replaceChildren(`T+ ${fmt(this.cur)}`, el('small', {}, ` of ${W} min${tail}`));
      fill.style.width = `${Math.min(100, (this.cur / W) * 100)}%`; slider.value = Math.min(this.cur, W);
      const sig = live ? `${events.length}|${r.phase}|${r.stats.pending}` : '';
      if (k !== lastK || sig !== lastSig) { prevStatus = paint(k, lastK < k ? prevStatus : null); lastK = k; lastSig = sig; }
      if (live ? r.phase === 'closed' : k === events.length) reveal();
    },
    tick(ts) {
      if (!this.playing) return;
      this.cur = Math.min(W, this.cur + ((ts - this.last) / 1000) * this.speed); this.last = ts; this.update();
      if (this.cur >= W) { this.playing = false; playBtn.textContent = 'Replay'; playBtn.classList.remove('on'); return; }
      this.raf = requestAnimationFrame((t) => this.tick(t));
    },
    play() { cancelAnimationFrame(this.raf); if (this.cur >= W) this.cur = 0; this.playing = true; playBtn.textContent = 'Pause'; playBtn.classList.add('on'); this.last = performance.now(); this.raf = requestAnimationFrame((t) => this.tick(t)); },
    pause() { this.playing = false; playBtn.textContent = 'Play'; playBtn.classList.remove('on'); },
    stop() { this.playing = false; cancelAnimationFrame(this.raf); },
    restart() { this.stop(); this.cur = 0; lastK = -1; prevStatus = null; diets.clear(); this.update(); this.play(); },
    finish() { this.stop(); this.cur = W; this.update(); playBtn.textContent = 'Replay'; playBtn.classList.remove('on'); },
  };
  playBtn.addEventListener('click', () => (player.playing ? player.pause() : player.play()));
  slider.addEventListener('input', () => { player.stop(); playBtn.textContent = 'Play'; playBtn.classList.remove('on'); const t = Number(slider.value); if (t < player.cur) { lastK = -1; diets.clear(); } player.cur = t; player.update(); });
  paintSpeed();
  if (live) {
    player.cur = r.elapsed_minutes; player.update();
    return { update(nr) { r = nr; events = toEvents(nr); player.cur = nr.elapsed_minutes; player.update(); } };
  }
  player.update();
  reduced ? player.finish() : player.play();
}

function toEvents(r) { return r.timeline.map((e, i) => ({ ...e, i })).sort((a, b) => a.t - b.t || a.i - b.i); }

// ?demo=1 auto-loads the 60-guest example, handy for a one-take screen recording.
if (new URLSearchParams(location.search).has('demo')) document.querySelector('[data-s=sample-roster]').click();
