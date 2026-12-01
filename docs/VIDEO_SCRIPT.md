# Demo video: script and how to record it

**Target length: 3 minutes 30 seconds.** One take is fine. The rubric asks for a screen recording of the app working end to end, **explained in your own voice**, so read the lines below in your own words; don't read them word for word.

## Setup (5 minutes, once)

1. Open the live app in a clean browser window, 100% zoom, bookmarks bar hidden, notifications off (Windows: Win+N, then Do not disturb).
2. Open three tabs, in this order: **Live app**, **GitHub repo**, **Vercel dashboard** (Deployments page).
3. Have these files ready on the Desktop: `invalid-guest-no-email.xlsx`, `tiny-example.xlsx` (from `public/samples/`). Or just use the example buttons in the app.
4. Do one practice run so the first Gemini call is warm.
5. **Record:** press **Win + Alt + R** (Xbox Game Bar records the active window with your microphone; toggle the mic with Win + Alt + M). Or use OBS if you prefer. Stop with the same shortcut. The file lands in `Videos\Captures`.
6. **Upload:** YouTube as *Unlisted*, or Google Drive with *Anyone with the link can view*. Open the link in a private window to check it plays **without logging in**. The rubric gives 0 marks for a link behind a login.

> Shortcut for a clean first shot: add `?demo=1` to the app URL. It loads the 60-guest example and starts the replay on its own.

## Script

| Time | On screen | What you say (in your own words) |
|---|---|---|
| 0:00 | Live app, top of page | "This is the Basil & Brass Headcount Desk. Basil & Brass runs about fifteen events a month in Pune, and the headcount is wrong for one event in three, which costs ₹40,000 to ₹60,000 each time in caterer over-orders. This app takes the guest roster and gives the host a reliable headcount." |
| 0:25 | Click **Component map** (new tab or back after) | "Here's how it is built. Six stages left to right: trigger, input, context, processing, AI, output. A trigger is an upload, the clock, or a guest's reply. Plain code does the checking and seating. Gemini only does one job: reading a guest's reply. A person, the host, reviews the final email before it goes to the caterer. The system never contacts the caterer." Point at the gate and at the red ✕ line. |
| 1:00 | Back to the app. Click **60-guest dinner**. Let the replay run on *Normal* | "I upload the roster: 60 guests, capacity 45, reminders every 20 minutes, window 90 minutes. The two-hour window plays back in a few seconds, because the clock is simulated; the rules are the same as a real run." |
| 1:20 | Point at **Outbox** then **Inbox** | "Every guest got one invitation. Here are reminders at minute 20 and 40, and never more than two. In the inbox you can see replies in the guests' own words, like 'will bring my wife', and how they were read: attending, plus one, vegetarian. The tag says whether the AI or the rule reader read it." |
| 1:45 | Pause on a "maybe" reply; point at the clarifying email | "A 'maybe' gets one clarifying email. If it is still unclear after that, the guest is counted as not attending." |
| 2:00 | Skip to end. Scroll to **Final headcount** | "At minute 90 the window closes. VIPs get seats first, then others in the order they said yes, and plus-ones take seats. Total 45, never above capacity. The people who didn't fit are waitlisted and told so." Point at the dietary summary and the escalation cards: "A VIP who never replied is not counted, and the host gets a separate ESCALATION email straight away." |
| 2:30 | Click **8-guest scripted** | "Here is a small scripted case where I can check the answer by hand: G001 brings a wife, so two seats; G003 brings two colleagues, three; the family of four doesn't fit, so waitlisted. Total six of six." |
| 2:50 | Click **Not an Excel file**, then **Guest, no email** | "Now the failures. A file that isn't a workbook, or a guest with no email: the app says exactly what is wrong, tells the host, sends zero guest emails and keeps running." |
| 3:10 | GitHub tab, then Vercel tab | "The code is in this public repo, and this deployment on Vercel runs from it. Gemini reads the replies, with a rule-based fallback, so a Gemini outage can't stop a run. Thanks for watching." |

## Why this is easy to film

- The replay is the animation: no editing needed. Use **Slow** if you need more time to talk, **Fast** if you are short.
- Every scenario is one click (example buttons), so there is no typing and no file dialogs.
- **Restart** replays from minute 0 if you stumble.
- The final email and the guest table stay on screen, so you can pause on them and talk.

## Checklist before you submit

- [ ] Video link opens in a private window, no login
- [ ] Your voice is audible; the screen text is readable
- [ ] Shows the upload, the replay, the final email, one escalation, one failure
- [ ] Mentions the human review gate and that the caterer is never contacted
- [ ] GitHub repo is **Public**; Vercel URL opens without a login

## Add this: a live segment (about 60 seconds, replaces the 8-guest scripted case if you are short on time)

The demo above is a fast replay. The brief wants real emails, so also show one real run:

1. Before recording, make a small roster (3 guests) where **the guests are your own email addresses** (yours, a friend's, a second account) with a short window, for example reminder gap 2 minutes, window 6 minutes. Switch **Demo mode off** (a red "Start live event" button appears) and start it once to be sure it works.
2. On camera: switch Demo mode off, choose the file, click **Start live event**, confirm the warning. Say: "Now for real. These are real emails going to real addresses."
3. Cut to the inbox of one guest: show the invitation arriving (`[EV-01] You're invited…`). **Reply from it** in your own words: "Yes, will bring my wife, I'm vegetarian."
4. Cut back to the app: the reply appears in the Inbox panel, read as attending +1 vegetarian, and the guest table updates. Say how it was read.
5. Reply "maybe" from a second guest, show the clarifying email arrive, then wait for the reminder.
6. When the window closes, show the **Final headcount** email arriving in the host inbox and the confirmation in the guest's inbox.

Tip: let the 6 minutes run while you explain the component map, then come back to the result.
