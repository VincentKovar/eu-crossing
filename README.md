# Crossing — US → EU relocation organizer

Local-first web app that turns "country + pathway + household" into a dated, dependency-aware plan.
No build step, no accounts. The planner works from any static server; verification needs the small Node server.

    npm install                      # optional: only needed for Claude-based verification
    npm start                        # http://localhost:8126  (node server.mjs)
    ANTHROPIC_API_KEY=… npm start    # verify by having Claude read each official page

Without an API key, verification falls back to a text match that only reports whether the figure *appears* on the page.

## Layout

| File | Role |
| --- | --- |
| `js/data.js` | Knowledge base: 7 countries × 7 pathways, ~60 steps, trusted sources (what / why / how), integrations, vault fields. Edit here when rules change; bump `DATA_REVIEWED`. |
| `js/engine.js` | Timing engine. Works backward from the move and application dates through dependencies to a *start-by* date, and forward from validity periods to a *not-before* date. Also builds the `.ics` file and the Claude handoff. |
| `js/vault.js` | Encrypted vault (AES-256-GCM, PBKDF2-SHA-256 600k). Only ciphertext touches `localStorage`. |
| `js/app.js` | UI: plan (timeline / by track), step drawer, compare & verify, printable workbook, vault, sources, connect, professional help, ⌘K palette. |
| `js/facts.js` | The figures the engine reads for a route (income, processing, FBI-check age, application lead, arrival deadline, licence), each mapped to official pages. Accepted verified values override `data.js` per route. |
| `server.mjs` | Static server + `/api/checkout` (**placeholder payment**, single-use token, no charge) and `/api/verify` (fetches the route's official pages; Claude or text match). |

## Compare, verify, print

1. Save up to 3 plans as options. 2. "Update and verify" each ($9 placeholder) — the server reads the official pages and reports each figure as confirmed / changed / not stated / unreadable. Changed figures can be accepted, which re-dates the plan. 3. Compare side by side. 4. Choose one verified option as final. 5. Open the printable workbook (cover, calendar, numbered checklist, step sheets with write-in issue/expiry dates, documents worksheet, professional help, sources with full URLs, verification record, notes).

Before charging real money: replace `/api/checkout` with a real checkout (e.g. Stripe Checkout + webhook), review the source URLs in `js/facts.js` (several are best guesses and some government sites block automated fetches), and run the Claude mode against every route.

## Data flows

- Plan choices and progress: `localStorage`, plain.
- Personal details: vault only, encrypted; never included in exports or the Claude handoff.
- Network: ECB rate (frankfurter.dev) and public holidays (date.nager.at). Requests carry a country code and year, nothing else. The plan works offline without them.

## Caveat

Durations, thresholds and validity periods are typical planning values, not legal advice. Every step links the official source that overrides it.
