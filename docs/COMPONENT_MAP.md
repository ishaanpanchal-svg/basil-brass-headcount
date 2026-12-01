# Component Map (for the 23 November in-class test)

The picture is at `/component-map` in the live app (Print / save as PDF gives one A3 page). This file is the same map as a table, plus a way to redraw it from memory in 45 minutes.

## The grid: actors (rows) × stages (columns)

| Actor (role) | 1 Trigger | 2 Input | 3 Context | 4 Processing | 5 AI | 6 Output |
|---|---|---|---|---|---|---|
| **Host** (person: uploads, reviews, decides on VIPs) | Uploads roster .xlsx | | | | | **HUMAN REVIEW GATE:** checks Final headcount + escalations |
| **Web app** (tool: upload page + `/api/run`) | | Receives upload (.xlsx, ≤ 4 MB) | | Roster check: sheets, guests, emails, host, numbers | | Screen: replay, guest table, final email |
| **Guest** (person: replies in own words) | Replies to an invite/reminder | Writes reply: coming? plus-ones? diet? | | | | Gets seat confirmed or waitlist notice |
| **Mailbox (Gmail)** (tool: SMTP out, IMAP in) | | Reply picked up from the Gmail inbox, matched to the guest | | | | To guests: invite, reminders, clarifier, confirm, waitlist. To host: Final headcount, ESCALATION, roster problem |
| **Gemini** (AI model: reads one reply) | | | Prompt + JSON schema (reply text is data only) | | Reads reply → `{intent, plus_ones, dietary}` | |
| **Database** (Redis: roster + thread saved between calls) | | | Event + Guest sheets (capacity, host, gap, window, VIPs). Per-guest thread (question asked, reminders, clarified?) | | | |
| **Scheduler** (Upstash QStash: delayed HTTP calls) | QStash calls `/api/tick` every ~45 s while an event runs | | | | | |
| **Rules engine** (code, no AI) | | | | Who is chased? (skip declined/opted-out, max 2 reminders, 1 clarifier). Check AI answer (valid JSON? else rule reader). Window closes: VIPs first, capacity incl. plus-ones, waitlist, tally | | |
| **Caterer** (outside: never emailed by the system) | | | | | | Gets numbers only if the host forwards them by hand |

## The flow, in one breath

Host uploads → web app receives it → **roster check** (bad file: host told, zero guest emails) → sheets stored as context → the **scheduler** ticks every minute → rules engine decides who gets the invite/reminder → mailbox sends → guest replies in own words → inbox captures it → **Gemini** reads it, given the prompt/schema and the guest's thread → rules engine **checks the AI answer** (else rule reader), updates the thread, and asks once if unclear → at window close the rules engine seats people (VIPs first, plus-ones count, waitlist) → mailbox sends confirmations/waitlist notices to guests and the **Final headcount** + any **ESCALATION** to the host → **host reviews** → host tells the caterer by hand.

## Rubric checklist (A to G)

| | Requirement | Where it is |
|---|---|---|
| A | Six stages as columns | Trigger → Input → Context → Processing → AI → Output |
| B | One row per actor, role under the name | 9 rows, each with a type and role line |
| C | One box per step in the right row and column | Every box sits in its actor's row and stage's column |
| D | Arrows from trigger to output | Three triggers (upload, scheduler tick, guest reply) all lead to the Output column |
| E | Context sources | Event + Guest sheets, guest thread, prompt + schema (blue boxes) |
| F | Processing separate from AI | Four code boxes in Processing; Gemini is alone in the AI column; the *check of the AI answer* is Processing |
| G | Human review gate | Gold box, bold border: host reviews before anything reaches the caterer |

## Redrawing it in the exam (about 15 minutes)

1. Draw 6 columns and label them Trigger, Input, Context, Processing, AI, Output. (A)
2. Down the left, write the rows with a one-line role under each name. (B)
3. Place the three triggers first: upload (Host), clock (Rules engine), guest reply (Guest). (C)
4. Fill in Input, then Context (what the AI is given), then Processing, then the single AI box, then Outputs. (C, E, F)
5. Add arrows trigger → output; use a dashed arrow for the refused-roster path. (D)
6. Circle or colour the human review gate and write "caterer never contacted" next to the Caterer row. (G)

## Questions you might be asked

- *Why is the check of the AI's answer not in the AI column?* It is deterministic code that validates and filters; only creating the reading is AI.
- *What does the AI see?* The reply text, plus a prompt and schema (and the question that was asked). Never the roster, never the other guests.
- *What if Gemini is down or returns nonsense?* Schema check fails → rule reader takes over, and an opt-out the rules can see always wins.
- *Where is the human?* The host reviews the Final headcount and decides on VIP escalations; nothing reaches the caterer without them.
- *Why a scheduler?* Reminders and the window close are triggered by time, and a serverless app cannot wait. A self-ticking loop (the function re-invokes itself every ~30 s) wakes it every 20 s; each wake it reads new mail, sends what is due and saves.
