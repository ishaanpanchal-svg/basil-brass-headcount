# Basil & Brass: Headcount Desk

Mesa AI mid-term build. Upload a guest roster (`.xlsx`) and the system **really emails every guest**, chases the silent ones (twice at most), reads the replies that come back in their own words, seats plus-ones against the venue capacity (VIPs first, waitlist for the rest) and sends the host one `Final headcount` email with a dietary summary. VIPs who never reply are escalated to the host. **The system never contacts the caterer.**

| | |
|---|---|
| Live app | https://basil-brass-headcount-brown.vercel.app |
| GitHub | https://github.com/ishaanpanchal-svg/basil-brass-headcount |
| Component map | `/component-map` (table version: [docs/COMPONENT_MAP.md](docs/COMPONENT_MAP.md)) |
| Demo video script | [docs/VIDEO_SCRIPT.md](docs/VIDEO_SCRIPT.md) |

## How it works

1. **Validate** the roster. Anything wrong (missing sheet, empty guest list, guest with no email, no host email, bad numbers) and the host gets one email saying exactly what, and **no guest is emailed**.
2. **Invite** every guest once, from one Gmail account, subject `[EV-01] ...`.
3. **Chase**: a reminder after each reminder gap, never more than two, only to guests who have not replied. Declined guests and anyone who asked to be left alone are never emailed again.
4. **Read replies.** A guest simply replies to the email. The app picks the reply up from the Gmail inbox, matches it to the guest, cuts away the quoted thread, and reads it (Gemini, with a rule-based fallback and an opt-out safety net): `intent`, `plus_ones`, `dietary`. An unclear reply gets **one** clarifying email back; still unclear after that, the guest counts as not attending (reported `DECLINED`).
5. **Window closes.** VIPs get seats first, then others in the order they first said yes. Plus-ones take seats. A party that does not fit is `WAITLISTED` and told so. A VIP who never replied is `NO_REPLY` and the host gets `ESCALATION [G004]` first.
6. **Final headcount** goes to the host only. The host reviews it and passes it on by hand.

### The pieces

| Piece | What it does |
|---|---|
| Gmail (SMTP + IMAP) | Sends every email, reads every reply |
| Upstash Redis | Remembers each run between calls (serverless has no memory) |
| Scheduler (Upstash QStash, free) | While any event is running, each tick asks QStash to call `/api/tick` again in 45 s: read inbox, send due reminders, close the window. No cron job to set up |
| Gemini | Reads one reply at a time into `{intent, plus_ones, dietary}` |
| Rules engine | Plain code: who is chased, seating, tally. Shared by live and demo runs (`lib/engine.js`) |

## Three modes

| Mode | When | What happens |
|---|---|---|
| **Live** | `MAIL_MODE=live` + Gmail credentials set | Real emails out, real replies in, real clock |
| **Log-only** | no Gmail credentials (the default), or `MAIL_MODE=log` | The whole flow runs but nothing leaves the machine. Used for testing |
| **Demo** | `simulate=true`, or "Demo mode" in the UI | A whole event on a fast fake clock with pretend guests, nothing sent. Used for the screen recording |

Addresses on reserved demo domains (`example.com`, `*.test`, `*.invalid`, …) can never receive mail, so they are skipped, even in live mode.

## Setup (live)

1. **A Gmail account** (a dedicated one is best; a personal one works because the app only opens mail whose subject carries the `[EVENT-ID]` and never touches anything else). Turn on 2-Step Verification, then create an **App password** (Google Account → Security → App passwords). IMAP must be on (it is by default).
2. **Redis**: Vercel project → Storage → Create → Upstash Redis → connect to the project. This adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. **Environment variables** (Vercel → Settings → Environment Variables, Production):

| Name | Value |
|---|---|
| `MAIL_MODE` | `live` |
| `GMAIL_USER` | the Gmail address |
| `GMAIL_APP_PASSWORD` | the 16-letter app password |
| `GEMINI_API_KEY` | your Gemini key (optional: without it the rule reader is used) |
| `TICK_SECRET` | optional; if set, `/api/tick` needs `?key=...` |

4. **Scheduler**: nothing to set up. Add the free Upstash QStash integration in Vercel (Storage) so `QSTASH_TOKEN` exists; starting a run then keeps itself ticking every ~45 s until every event has closed (without QStash the app calls itself, which is less reliable).
5. Redeploy. Upload a roster with **your own** address as a guest first.

## API

`POST /api/run` with the roster as multipart field `file`, a raw `.xlsx` body, or JSON `{file_base64}`.

```bash
curl -X POST https://basil-brass-headcount-brown.vercel.app/api/run -F file=@roster.xlsx
```

Valid roster → **`202`**:

```json
{ "ok": true, "mode": "live", "run_id": "EV-01-3fa9c1", "status_url": "/api/status?id=EV-01-3fa9c1",
  "guests": 60, "emails_sent": 60, "emails_queued": 0, "closes_in_minutes": 90, "warnings": [] }
```

Invalid roster → **`422`** `{ "ok": false, "errors": [...], "emails": [<the one email to the host>], "stats": {"guestEmails": 0} }`. Other errors: `400` (no/empty file), `413` (over 4 MB), `415` (not an xlsx), `500`. The app keeps running after every one of them.

| Endpoint | Purpose |
|---|---|
| `POST /api/run` | Start a run (`?simulate=true&seed=2` for a demo) |
| `GET /api/status?id=` | Phase, minutes left, every guest's status, every email and reply, final result |
| `GET /api/tick` | The heartbeat; safe to call any time, overlapping calls back off |
| `POST /api/inbound` | Hand in a reply directly: `{from, subject, text}` (log mode, tests; needs `INBOUND_SECRET` in live mode) |
| `GET /api/template` | Blank roster workbook |

The `Final headcount` email body:

```
G001 | ATTENDING | 2
G002 | DECLINED | 0
G003 | WAITLISTED | 0
G004 | NO_REPLY | 0

Total headcount: 57
Venue capacity: 60

Dietary requirements:
vegetarian: 5
```

### Roster format

`Guests` sheet: `Guest ID, Name, Email, VIP (Yes/No)`. `Event` sheet, one row: `Event ID, Event Name, Venue Capacity, Host Email, Reminder Gap (minutes), RSVP Window (minutes)`. Sheets are found by name or headings; headings are matched loosely. Emails may be written `Name <a@b.com>`, `mailto:` links or hyperlinks. Template at `/api/template`.

## Decisions where the brief is silent

| Question | Decision |
|---|---|
| Still unclear after the clarifying email | Not attending, reported **DECLINED** (`UNCLEAR_FINAL` in `lib/engine.js`) |
| Someone asks to be left alone | **DECLINED**, nothing sent afterwards |
| Party does not fit but a smaller later one does | The smaller party is seated (greedy in priority order) |
| "Reply order" | Time of the guest's first clear yes |
| A declined guest changes their mind by email | Counted in, and sent a confirmation at close |
| Dietary counts | Seated guests only; "we are both vegetarian" counts for everyone it covers |
| Confirmation emails | At close, to seated and waitlisted guests only; decliners get nothing |
| Reply after the window | Ignored |
| Same event uploaded twice | Two separate runs; a reply is matched to the newest |
| Duplicate guest email | Warning; duplicate guest ID is an error |
| Window over 120 minutes | Warning |

## Edge cases covered by tests (`npm test`, 90+ tests)

- **Roster**: header variants, swapped/odd sheet names, extra sheets, blank rows, `Name <email>`, `mailto:` and hyperlink cells, emails ending in `s`, duplicate IDs/emails, missing/invalid emails, VIP spellings, capacity/gap/window as 0, negative, decimal, text or numbers typed as text, two event rows, no event row, spaces in the event ID, empty and not-an-Excel files, 120 guests, Unicode names.
- **Replies**: yes/no/maybe/opt-out phrasings, plus-ones in words and numbers, negations ("can't bring my wife"), dietary needs and "we are both vegetarian", out-of-office, empty, emoji-only, quote-only, prompt-injection text, quoted threads (Gmail, Outlook, iPhone, signatures).
- **Clock**: reminders one round per gap, never after the window, never to repliers; a late tick; replies dated after the window; the gap longer than the window.
- **Delivery**: idempotent sends (a retried tick never double-sends), failed sends retried three times without blocking others, duplicate message delivery, overlapping ticks, our own mail in the inbox, bounces, strangers' mail, reserved domains.
- **Rules**: capacity shared by guests and plus-ones, VIP first, waitlist, unclear-then-unclear, decline-then-yes, silent VIP escalation order, the caterer never addressed.

## Run it locally

```bash
npm install
npm test
npm run dev        # http://localhost:3000, log-only unless Gmail variables are set
npm run eval       # scores Gemini and the rule reader on labelled replies
npm run samples    # regenerates public/samples/*.xlsx
```

## Layout

```
api/            run, status, tick, inbound, template (Vercel functions)
lib/roster.js   read + validate the workbook
lib/engine.js   reply handling, seating, tally; also the demo simulation
lib/live.js     the real-time state machine (queue, reminders, close, matching)
lib/tick.js     the heartbeat: read inbox, advance runs, send, save
lib/transport.js Gmail SMTP out, IMAP in, quoted-text stripping
lib/store.js    Upstash Redis (prod), file or memory (local, tests)
lib/classify.js Gemini reader + rule-based reader + opt-out safety net
lib/mail.js     every email template (none addressed to a caterer)
public/         UI, component map, sample workbooks
test/           node:test suite
```

## Known limits

- Gmail allows about 500 sends a day for a normal account; a 120-guest event with reminders uses roughly 300.
- One Gmail account serves all events; replies are matched by thread, then by sender and the `[EV-ID]` in the subject.
- Gemini can be slow or overloaded: each batch tries three models for 12 s each, then falls back to the rule reader, so a run always finishes.
