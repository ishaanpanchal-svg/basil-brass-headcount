# Basil & Brass: Headcount Desk

Mesa AI mid-term build. Upload a guest roster (`.xlsx`), and the system emails every guest, chases the silent ones (twice at most), reads replies written in their own words, seats plus-ones against the venue capacity (VIPs first, waitlist for the rest), and sends the host one `Final headcount` email plus a dietary summary. VIPs who never reply are escalated to the host. **The system never contacts the caterer.**

| | |
|---|---|
| Live app | https://basil-brass-headcount-brown.vercel.app |
| GitHub | https://github.com/ishaanpanchal-svg/basil-brass-headcount |
| Component map | `/component-map` (also in [docs/COMPONENT_MAP.md](docs/COMPONENT_MAP.md)) |
| Demo video script | [docs/VIDEO_SCRIPT.md](docs/VIDEO_SCRIPT.md) |
| API | `POST /api/run` (below) |

## How it works

1. **Validate** the roster. Anything wrong (missing sheet, empty guest list, guest with no email, no host email, bad numbers) means the host is told what is wrong and **no guest is emailed**.
2. **Invite** every guest once at minute 0 (subject `[EV-01] ...`).
3. **Chase**: a reminder after each reminder gap, never more than two, and only to guests who have not replied. Declined guests and anyone who asked to be left alone are never emailed again.
4. **Read replies** (Gemini, with a rule-based fallback and an opt-out safety net): `intent` (attending / declined / unclear / optout), `plus_ones`, `dietary`. An unclear reply gets **one** clarifying email; still unclear after that, the guest counts as not attending (reported as `DECLINED`).
5. **Window closes**: VIPs get seats first, then others in the order they first said yes. Plus-ones take seats. A party that does not fit is `WAITLISTED` and told so. A VIP who never replied gets `NO_REPLY` and the host gets `ESCALATION [G004]` straight away.
6. **Final headcount** goes to the host only, then the host reviews it and passes it on by hand.

### The clock

The owner expects the result within two hours of the upload. A serverless app cannot sleep for two hours, so the engine runs on a **simulated clock** (minutes since upload). The whole window plays out in one request and the UI replays it as an animation. Every rule is identical to a real run; only the waiting is skipped. A production version would swap the clock for a queue/cron and the simulated inbox for a real mailbox webhook.

### Where replies come from

There are no real inboxes in a test, so replies come from one of:

1. a `replies` field on the request (JSON array of `{guest_id, at, text}`, `at` in minutes),
2. an optional **`Replies` sheet** in the workbook (`Guest ID`, `Minutes after first email`, `Reply`): one file carries a whole scenario,
3. `simulate=true`: a seeded crowd of pretend guests (demo mode),
4. nothing: every guest is `NO_REPLY`.

## API

`POST /api/run`, one of:

```bash
curl -X POST https://basil-brass-headcount-brown.vercel.app/api/run -F file=@public/samples/tiny-example.xlsx
curl -X POST https://basil-brass-headcount-brown.vercel.app/api/run --data-binary @roster.xlsx          # raw body also works
curl -X POST "https://basil-brass-headcount-brown.vercel.app/api/run?simulate=true&seed=2" -F file=@public/samples/sample-roster.xlsx
curl -X POST https://basil-brass-headcount-brown.vercel.app/api/run -F file=@roster.xlsx -F 'replies=[{"guest_id":"G001","at":5,"text":"Yes, bringing my wife"}]'
```

Response (`200`, abridged):

```json
{
  "ok": true,
  "final": { "subject": "[EV-02] Final headcount", "to": "host@...", "lines": ["G001 | ATTENDING | 2", "..."], "total": 6, "dietary": [{"item":"vegetarian","count":2}], "body": "..." },
  "guests": [{ "id": "G001", "status": "ATTENDING", "party": 2 }],
  "emails": [{ "t": 0, "to": "...", "subject": "[EV-02] ...", "kind": "invite" }],
  "stats": { "ATTENDING": 3, "WAITLISTED": 1, "DECLINED": 3, "NO_REPLY": 1, "total": 6, "guestEmails": 22 }
}
```

Errors are JSON `{ "ok": false, "errors": [...], "emails": [...], "stats": {"guestEmails": 0} }` with `422` (bad roster), `400` (no/empty file, bad `replies`), `413` (over 4 MB), `415` (not an xlsx), `500` (unexpected). The app keeps running after every one of them.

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

`Guests` sheet: `Guest ID, Name, Email, VIP (Yes/No)`. `Event` sheet, one row: `Event ID, Event Name, Venue Capacity, Host Email, Reminder Gap (minutes), RSVP Window (minutes)`. Sheets are found by name or by their headings, and headings are matched loosely (case and punctuation ignored). Get a ready template at `/api/template`.

## Decisions where the brief is silent

| Question | Decision |
|---|---|
| Still unclear after the clarifying email | Counted as not attending, reported as **DECLINED** (one constant: `UNCLEAR_FINAL` in `lib/engine.js`) |
| Someone asks to be left alone | Reported **DECLINED**, nothing sent afterwards |
| Party does not fit but a smaller later party does | The smaller party is seated (greedy in priority order) |
| "Reply order" | The time of the guest's first clear yes |
| Dietary counts | Seated guests only; a party-wide requirement ("we are both vegetarian") counts for everyone it covers |
| Confirmation emails | Sent at window close to seated and waitlisted guests only. Decliners get no acknowledgement (they are never emailed again) |
| Reply after the window | Ignored, shown as "late" |
| Duplicate guest email | Warning, not an error; duplicate guest ID is an error |
| Window over 120 minutes | Warning (owner expects results within two hours) |

## Run it

```bash
npm install
npm test                         # engine, invariants over 150 simulated events, HTTP edge cases
GEMINI_API_KEY=... npm run dev   # http://localhost:3000 (without a key the rule-based reader is used)
npm run eval                     # scores Gemini and the rule reader on labelled replies
npm run samples                  # regenerates public/samples/*.xlsx
```

Environment: `GEMINI_API_KEY` (optional; set it in Vercel project settings, never commit it), `GEMINI_MODEL` (optional override).

## Layout

```
api/run.js, api/template.js   Vercel functions (Web-standard handlers)
lib/roster.js                 read + validate the workbook
lib/engine.js                 clock, reminders, clarifications, seating, tally (deterministic)
lib/classify.js               Gemini reader + rule-based reader + opt-out safety net
lib/persona.js                seeded pretend guests (demo + tests)
lib/mail.js                   every email template (none addressed to a caterer)
public/                       UI, component map, sample workbooks
test/                         node:test suite
```

## Known limits

- Replies are simulated or scripted; there is no live inbox or outbound SMTP yet (emails are produced as structured output and shown in the Outbox).
- Gemini can be slow or overloaded; each batch tries three models for 12 s each and then falls back to the rule reader, so a run always finishes.
- Single-event, stateless: nothing is stored between requests.
