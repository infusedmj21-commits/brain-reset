# Artemis: how the app is built

Artemis (repo and database name: `brain-reset`) is Michael's personal life dashboard: Home, Ventures, Money, Health and Tasks, wrapped around the **Brain Reset routine** (a daily checklist, arithmetic sprint, memory palace, Unprompted speaking sessions and flashcards). One person uses it, on an iPhone home-screen install and a Windows/Chrome install, kept in step by sync.

This document is the map. `CLAUDE.md` holds the rules that must not be broken; read it first.

---

## 1. Stack and commands

| | |
|---|---|
| Language | Plain JavaScript ES modules. No framework, no TypeScript, no JSX. Views build HTML strings and attach listeners. |
| Build | Vite 8, `vite-plugin-pwa` (Workbox) for the service worker and manifest |
| Local data | Dexie 4 over IndexedDB, database name `brain-reset` |
| Sync | Supabase (`@supabase/supabase-js`), one generic table, email + password auth |
| Flashcards | `ts-fsrs` 6 (FSRS scheduler) |
| Payslips | `pdfjs-dist`, loaded with a dynamic import only when a PDF is uploaded |
| Fonts | `@fontsource/inter` and `instrument-serif` (Fredoka and Nunito are installed but belong to the old look) |
| Tests | Vitest 5 in Node, with `fake-indexeddb` for database tests |
| Hosting | Vercel, auto-deploys every push to `main` (no workflow files in the repo; it's set up in the Vercel dashboard) |

```bash
npm install
npm run dev       # dev server
npm test          # vitest run (about 180 tests, all must pass)
npm run build     # production build into dist/
npm run preview   # serve dist/ on :4173, for browser checks of the real build
```

The repo is **public** on GitHub (`infusedmj21-commits/brain-reset`). Treat everything committed as published.

---

## 2. Folder layout and layering

```
index.html          the shell: room background, splash, sidebar/tab bar <nav>, panel, #subnav, #view
vite.config.js      PWA manifest + Workbox, test env
public/             icons (A monogram, flat #B83A28), room.webp (blurred background, 9 KB)
supabase/schema.sql the whole server side: one table, RLS policies, push_rows() function
src/
  main.js           router, tab bar/sidebar state, subnavs, update handling, sync start
  config.js         Supabase URL + publishable (anon) key; Vercel env vars override
  db.js             Dexie schema (versions 1–7), save/remove/live, export/import, day/habit helpers
  sync-core.js      pure push/pull/merge logic (unit tested, no Supabase import)
  sync.js           Supabase client, auth, when to sync, status for the UI
  theme.js          applies the single "glass" theme; greeting name (per device, localStorage)
  motion.js         page entrance motion and number count-ups
  ui.js             esc() (HTML escaping), toast(), timers/rings, chime, image compression, confirmAction
  styles.css        the original "Style A" base styles (still loaded; many base classes live here)
  glass.css         the current look; overrides styles.css under :root[data-theme="glass"]
  logic/            PURE functions: no DOM, no database. All the rules and maths. Unit tested.
  data/             database access per area: reads with live(), writes with save()/remove()
  views/            one module per screen: render(el, rerender, ctx)
  decks/            flashcard deck JSON shipped with the app + index.js (bundled + imported decks)
scripts/            deck build pipelines (Python) and check-deck.mjs
tests/              vitest specs + sanitised payslip text fixtures
```

**The layering rule:** `views → data → logic`, with `views` also calling `logic` directly. `logic/` never imports from `data/`, `views/` or `db.js`. That keeps the rules testable in Node. When adding a feature, put the decision-making in `logic/`, the storage in `data/`, and keep views thin.

---

## 3. App shell, routing and rendering

### Routes

Hash routing: `#/name/param1/param2`. `main.js` splits the hash on `/` and calls `routes[name](view, render, ctx)`. Unknown names fall back to `home`.

| Route | Module | Sub-routes (params) |
|---|---|---|
| `home` | `views/home.js` | none |
| `ventures` | `views/ventures.js` | `ventures/<id>` (one venture) |
| `money` | `views/money.js` | `money/insights`, `money/tax`, `money/import` (opens Overview and scrolls to the import card) |
| `health` | `views/health.js` | `health/workout/<id>`, `health/exercise/<id>` |
| `tasks` | `views/tasks.js` | none |
| `settings` | `views/settings.js` | none |
| `review` | `views/review.js` | `review/<YYYY-MM-DD>` (any date; snaps to that week's Monday) |
| `today` | `views/today.js` | none |
| `sprint` | `views/sprint.js` | `sprint/result/…`, `sprint/weak` |
| `palace` | `views/palace.js` | `palace/edit/…`, `palace/session/…`, `palace/result/…` |
| `unprompted` | `views/unprompted.js` | `unprompted/session/<id>`, `unprompted/view/<id>` |
| `progress` | `views/progress.js` | none |
| `cards` | `views/cards.js` | `cards/study/<deck>`, `cards/place/<deck>`, `cards/browse/<deck>`, `cards/practice/<deck>` |

There are **no query strings**: `#/cards/practice/es?x` would make `es?x` the deck id. Pass state through module variables instead (see `setPracticePreset` in `views/cards-tools.js`).

### Tabs and subnavs

- **Phone:** a fixed glass tab bar with Home, Tasks, Ventures, Money, Health and **Reset**. The Reset tab's `data-tab` is `today`. A sliding `.tab-pill` sits under the active tab via the CSS variable `--i`.
- **Desktop (≥760px):** the same `<nav>` becomes a sidebar rail (76px) that opens to 252px. The open/closed state is kept in localStorage (`artemis-sidebar`). The Settings link is `side-only`.
- **Tab mapping:** `today`, `sprint`, `palace`, `unprompted`, `progress` and `cards` all light up the Reset tab. `settings` lights Tasks, and `review` lights Home.
- **Subnavs** (`SUBNAVS` in `main.js`), with none on `sprint`:
  - Reset: Today · Cards · Palace · Unprompted · Progress
  - Tasks: To do · Settings
  - Money: Overview · Insights · Tax

### The view contract

```js
export async function renderX(el, rerender, ctx) { … }
// el       the #view element; set el.innerHTML, then attach listeners
// rerender main.js's render(); call it after any change to redraw the current route
// ctx      { params: [...hash parts after the name], onCleanup(fn) }
```

- **Redraws:** views redraw everything on every change, so keep per-screen UI state (filters, the shift being edited, a study session) in **module-level variables**. Then a `rerender()` keeps it. Examples: `editingShift` in `money.js`, `session` in `cards.js`, `browseState`/`practice` in `cards-tools.js`.
- **Cleanups:** register timers and listeners with `ctx.onCleanup(fn)`. They run before the next render.
- **Same-route links don't redraw:** a link to the route you're already on doesn't fire `hashchange`. Use a button that changes state and calls `rerender()`.
- **Every render loads the task switches:** `render()` calls `loadSwitches()` first, so `currentRules()` is ready for routine logic.
- **Motion:** `animatePage` runs only when the path changes, not on redraws of the same page.
- **Errors:** a thrown error shows a "Something went wrong" card with the message instead of a blank screen.

### Redraws from sync

When a sync pulls changes, `main.js` re-renders only list-style routes: `home`, `ventures`, `money`, `tasks`, `today`, `progress` and `settings`. It never redraws while an input, textarea or select has focus, and never interrupts timed sessions.

### App updates (`registerType: 'prompt'`)

The service worker checks for a new version at launch, whenever the app comes back to the front, and every 30 minutes. It only switches when `safeToReload()` allows:
- never on `sprint`
- never on any sub-route of `health`, `palace`, `unprompted` or `cards` (an open workout, session or study)
- never while a form field has focus

It retries after navigation and after a field loses focus. **If you add a new kind of in-progress screen, add it to `safeToReload`.**

---

## 4. Local data model (Dexie)

### Tables (`db.js`)

Every table in `SYNCED_TABLES` syncs. `outbox` and `meta` are local machinery; `blobs` and `fc_media` are local only.

| Table | Since | What | Key ids |
|---|---|---|---|
| `day_plans` | v1 | per-day plan: day type, load tier override + reason | `day:<date>` |
| `habit_logs` | v1 | a daily tick (sprint, spanish, reading, unprompted, palace, recall…) | `habit:<date>:<habit>` |
| `sprint_scores` | v1 | best Zetamac score of the day | `sprint:<date>` |
| `palaces`, `palace_sessions` | v1 | memory palaces and practice sessions | uuid |
| `unprompted_sessions` | v1 | speaking sessions, steps, next-day recall | uuid |
| `weekly_reviews` | v1 | unused legacy table; weekly reviews are `checkins` (`review:<monday>`) | |
| `outbox`, `meta` | v1 | sync queue; key/value (`sync_cursor`, `sync_last`, …) | `++seq` / key |
| `blobs` | v2 | photos for notes. **Not synced, and not in export.** | uuid |
| `sprint_rounds` | v3 | every in-app arithmetic round, with per-problem a, b, misses, stuck | uuid |
| `ventures`, `venture_scores`, `tasks`, `day_focus` | v4 | ventures, their scores, tasks, "today's 3" | |
| `roles`, `shifts` | v4 | job roles and rates; shifts (`booked`/`worked`/`cancelled`, `confirmed`, `premium`) | `role:…`, uuid |
| `payments` | v4 | pay received (from Monzo import) | `pay:monzo:<txid>` |
| `transactions` | v4 | Monzo rows (`kind`: spending/income/pay; `account`: main/flex) | `monzo:<txid>` |
| `routines`, `exercises`, `workouts`, `workout_sets` | v4 | Health | |
| `checkins` | v4 | **general-purpose rows keyed by `kind`** (see below) | varies |
| `payslips` | v5 | pay figures parsed from payslip PDFs | `payslip:<payDate>` (re-upload overwrites) |
| `day_logs` | v6 | one row per day: day-load score/tier/override; flashcard day stats (`cards` field) | `day:<date>` |
| `fc_cards` | v7 | each flashcard's FSRS state | `<noteId>:<type>` |
| `fc_reviews` | v7 | every flashcard answer (rating, ms, prev_state, is_new) | uuid |
| `fc_media` | v7 | cached audio/image lookups. **Local only, never synced.** | |

### The row contract

Every synced row has `id`, `updated_at` (an ISO string), `deleted` (bool) and `user_id` (null locally; the server stamps the real one).

- **Write only through `save(table, row)`.** It fills those fields and queues the row in `outbox` in the same transaction, then pokes sync.
- **Delete only through `remove(table, id)`.** It's a soft delete (`deleted: true`), so the deletion syncs.
- **Read through `live(table)`.** It drops deleted rows.
- **Ids:** use deterministic ids (`day:<date>`, `payslip:<date>`) for "one per X" rows, so two devices write the same row instead of making duplicates.

### Schema changes

**Never edit an existing `db.version(n)` block.** Add `db.version(n+1).stores({...})`. Only indexed fields go in the store string, and other fields are free-form.

A new synced table also needs:
1. adding to `SYNCED_TABLES`
2. nothing on the server: `sync_rows` stores any table's rows as JSON

### `checkins`: small typed rows

`checkins` is where small, typed things live, with a `kind` field. Each kind's content is in `values` or in top-level fields. Every reader must filter by `kind`.

| kind | id | holds |
|---|---|---|
| `setting` | `setting:tax` | tax code (manual), `taxCodeSetOn`, `taxCodeWas`, `otherIncome` (other jobs' taxable pay, from the HMRC app), `otherTax`, `weeklyAssumption`, `fixedCode` |
| `setting` | `setting:switches` | daily-task on/off **events** (effective from a date; past days unchanged) |
| `setting` | `setting:dayload` | day-load weights and thresholds |
| `setting` | `setting:tiktok` | TikTok reduction plan (step, start, hold) |
| `setting` | `setting:health_mode` | gym or home version of the routine |
| `setting` | `setting:pay_payees` | which incoming Monzo payees count as pay |
| `setting` | `setting:cards` | flashcard settings: `newPerDay` per deck |
| `gap` | `gap:<date>` | reason for a skipped stretch of days |
| `review` | `review:<monday>` | the weekly review |
| `tick` | `tick:<date>:<name>` | Health daily ticks (e.g. creatine) |
| `tiktok` | `tiktok:<date>` | the day's TikTok log |
| `deck` | `deck:<deckId>` | an **imported** flashcard deck (whole deck JSON in `values`) |
| `card-flag` | `flag:<noteId>` | a flagged flashcard + note |

### Device-only state (localStorage)

The theme preference (always glass now), the greeting name, the sidebar state and the Supabase session (`brain-reset-auth`).

### Export and import

**Settings → Export backup** downloads `brain-reset-<date>.json`, shaped `{ app: 'brain-reset', schema: 1, exported_at, tables: { <every synced table>: [...rows] } }`. Import merges, and a row only replaces a local one if it's newer.

---

## 5. Sync

### Server (`supabase/schema.sql`)

There is one table, `sync_rows`, keyed by `(user_id, tbl, id)`. It holds the whole row as `data jsonb`, plus `updated_at`, `deleted` and `server_seq`.
- **`server_seq`:** assigned by a trigger on every insert or update, and always increasing.
- **Security:** row-level security means a signed-in user only sees their own rows.
- **Writes:** go through `push_rows(rows jsonb)`. It upserts and only overwrites when the incoming `updated_at` is newer.

### Client (`sync-core.js`, pure and unit tested)

- **Push:** read the outbox, send each changed row once as it is now (batches of 200), then clear only the outbox entries read at the start.
- **Pull:** fetch rows with `server_seq` above the stored cursor (pages of 500). Merge each only if it's newer than the local copy, then advance the cursor. Merging never re-queues rows.
- **`syncOnce`:** push, then pull.

### When it runs (`sync.js`)

- at startup
- a few seconds after each `save()` (debounced 2.5 s)
- when the app comes back to the foreground
- when the device comes back online
- every 5 minutes while visible

### Auth and keys

- **Auth:** email + password typed in the app. Magic links would open Safari, which has separate storage from the home-screen app.
- **The key in `config.js`:** the anon (publishable) key is meant to ship. Row-level security is what protects the data.

### Conflicts

The newer `updated_at` wins, per row. Rows aren't merged field by field.

---

## 6. Look and feel (glass theme)

- **Single theme:** `applyTheme()` always sets `data-theme="glass"`. The light, dark and auto preferences in `theme.js` are legacy, and the setting no longer changes anything.
- **Base:** warm frosted glass over `public/room.webp` (a blurred room), with one terracotta accent and Inter plus Instrument Serif italic.
- **Tokens:** under `:root[data-theme="glass"]` in `glass.css`: `--ink`, `--ink-2`, `--accent`, the panel tone, and chart colours checked for colour-blind contrast. `styles.css` still supplies many base classes (`.card`, `.btn`, `.chip`, `.vlist`, `.vrow`, `.field`, `.grid2`, `.tiles`…). `glass.css` restyles them.
- **Hard-won layout rules (don't undo them):**
  - **The panel's blur sits on `::before`, not on the panel.** `backdrop-filter` on an element makes it the containing block for `position: fixed` children, and that pinned the phone tab bar halfway down the page.
  - **Never put a transform or filter on `.shell`, for the same reason.** Entrance motion animates the panel and sidebar only, uses `translate`, ends with `filter: none`, and removes its class afterwards.
  - **iOS date/time inputs ignore `width: 100%`.** They need `appearance: none; min-width: 0`, and `.grid2` uses `minmax(0, 1fr)`.
  - **Use `overflow-wrap: break-word`, not `anywhere`.** `anywhere` broke words mid-word.
  - **Elements styled `display: grid`/`flex` need an explicit `[hidden] { display: none }` rule.** Otherwise the `hidden` attribute does nothing; see `.browse-group[hidden]`.
  - **The phone tab bar covers the bottom of the screen.** Don't rely on sticky footers there; put actions at the top or inline.
- **Contrast:** muted text sitting directly on the panel uses the darker panel tone (`#4F342C`). Inside cards it's `#6A4A40`.
- **Icons:** `views/icons.js` has `ICONS.<name>` (inline SVG, line style). There's no emoji in the UI; the Reset screens were converted.
- **Home:** deliberately simple: a hero ring with mini stats, a calendar card, four stat cards (take-home is the accent), and today's 3 plus nudges. **Don't clutter it.** Michael explicitly asked for simplicity.

---

## 7. Features by area

### Home (`views/home.js`)
- **Today's progress:** a ring with mini stats.
- **Month calendar:** active days and gaps.
- **Stat cards:** take-home pay, the next payday (no £0 payday shown), and others.
- **Today's 3** venture tasks.
- **Nudges:** pulled from Tasks.

### Reset tab: the Brain Reset routine

**Today** (`views/today.js` and `logic/routine.js`)

The daily checklist is built by `buildChecklist({ …, enabled, tier })`:
- **Habits:** `HABITS`. A rotating slot falls back to the other habit when one is switched off.
- **Daily task switches** (Settings): on/off per habit, **effective from today; past days keep the rules they had.** This is done with `makeRules(events)` → `enabledOn(date)`, and `dayCounts(done, date)` uses the habits enabled on that date. Don't count days against today's rules.
- **Streaks:** `streak`, `missedYesterday`, `dayStatus`. Backfilling a missed day in the weekly review fixes the "missed yesterday" message and the streak.
- **Unprompted:** a target number of sessions a week (`UNPROMPTED_PER_WEEK`), with `suggestUnprompted` choosing the days.

**Day load** (`logic/dayload.js`, `data/dayload.js`)

This replaced the old day-type picker. It works out how hard the day is from shifts:
- **Score:** hours the day before × 0.25 + yesterday × 0.5 + today × 1 + tomorrow × 0.1 (× 0.3 if tomorrow starts before 10:00).
- **Tiers:** Full / Normal (≥2.5) / Light (≥6) / Minimum (≥11).
- **Override:** a one-tap correction, with a reason, is logged in `day_plans` and `day_logs`.
- **Weights:** editable in Settings, stored in `setting:dayload`. `checklistDayType` maps the tier onto the checklist's day types.

**TikTok reduction** (`logic/routine.js` and `data/tiktok.js`)
- **Daily limits by step:** `TIKTOK_LEVELS = [360, 285, 225, 180, 135, 105, 75, 45, 30]` minutes.
- **Only steps down when Michael confirms.** It never moves by the calendar on its own.
- **Hold and restart:** the card offers a hold, and "Restart at week 1".
- **Day logs:** `tiktok:<date>`.

**Sprint** (`views/sprint.js`, `logic/arithmetic.js` and `logic/weakspots.js`)
- **In-app arithmetic:** Zetamac rules, with Zetamac defaults counting as "standard".
- **Rounds:** saved with every problem.
- **Weak spots:** `weakSpots(rounds)` finds the slowest or most-missed operations and facts. These feed a weak-spots card and `#/sprint/weak`, kept for a future adaptive trainer.

**Palace** (`logic/palace.js`) and **Unprompted** (`logic/unprompted.js`)
- **Palace:** a memory palace trainer with word picking, lenient recall scoring and weekly tests.
- **Unprompted:** timed speaking sessions with countdowns based on timestamps, and next-day recall.

**Progress:** a 4-week grid of habits, sprints and gaps.

**Cards** (flashcards): see §8.

### Ventures (`views/ventures.js`, `logic/scoring.js`, `data/ventures.js`)
- **Contents:** ventures, each with tasks.
- **Scoring:** (Impact + Urgency) ÷ Effort, using anchored sliders (`views/scorer.js`), bands, verdict chips, and a rule for when something needs rescoring.
- **"Today's 3":** the focus tasks, stored in `day_focus`.
- **Seed ventures:** Halden Labs, Etsy prints and Amazon FBA.

### Money (`views/money.js`, `logic/money.js`, `logic/payroll.js`, `data/money.js`)

**Shifts**
- **Fields:** venue, date, start and end, role, paid hours, and status (booked, worked or cancelled).
- **Paid hours** follow the times, minus unpaid breaks: 30 min from 6 h, and two 30-min breaks over 12 h (`breakMinutes`/`shiftTimes`). Typing hours by hand overrides this.
- **Pay rate:** comes from the role. Bank holidays and 25–26 Dec pay 1.5× (`isPremiumDay`, `PREMIUM`).
- **Logging:** the form resets to blank after each save. Same-day shifts are sorted by start time (`byWhen`).
- **Editing:** any saved shift can be edited (the `editingShift` module variable). An edit keeps the original rate unless the role or date changes.
- **Statuses:** booked shifts in the past become "worked". Unconfirmed past shifts show up in Tasks to confirm their hours.

**Paydays**
- **Schedule:** every Wednesday, for the Thursday–Wednesday period that ended a week earlier (`PAY_LAG_DAYS = 7`, `periodFor`, `paydays`).
- **Each payday row** shows expected pay vs received (from Monzo) and the estimated take-home.

**Monzo import**
- **CSV parsing:** `parseMonzo` reads the export, with Flex and main as separate account exports.
- **Classifying:** `classify` sorts rows into pay, spending, income or transfers. Pots and Flex repayments count as transfers, which are never spending.
- **Pay payees** are set in `setting:pay_payees`.
- **Duplicates** are dropped by transaction id.
- **Reminder:** a to-do appears every 14 days (`MONZO_EVERY_DAYS`).

**Insights** (`logic/insights.js`, `views/insights.js`)
- monthly earned, paid and spent
- categories with fixed colours
- calendar
- weekday averages
- top merchants
- earnings by venue or role

**Tax** (`views/tax.js`, `logic/tax.js`, `logic/payslip.js`, `data/tax.js`)

This is UK PAYE, week 1 to 52.
- **Payslip upload:** a PDF is turned into text by pdf.js, then `parsePayslipText` works through it:
  - **Pay date:** found by the pattern `dd.mm.yyyy n/yyyy`.
  - **Totals:** read from the "Total Taxable Pay…" block. Net pay is the "BACS" figure.
  - **Year-to-date fields** are read too.
  - **Tax and NI lines that are missing mean 0.** The parser throws if gross or tax-to-date is missing.
  - **Refunds** are read in any print style (`-554.20`, `554.20-`, a "Tax refund" line) and checked against net pay. They're stored as negative `tax` and as `taxBack`.
- **Cumulative tax:**
  - free pay = week × ceil(allowance/52) to the penny
  - tax due = 20% × floor(taxable − free pay)
  - NI = 8% × (gross − £242), rounded to the penny
  - weeks with no pay leave tax unchanged
  - 19 real payslip fixtures in `tests/fixtures` reproduce tax to date exactly
- **`projectYear`:**
  - **Year so far:** payslips anchor the year to date.
  - **Next 4 weeks:** worked out from booked shifts.
  - **After that:** the larger of booked shifts and `weeklyAssumption`.
- **`refundEstimate`:** compares tax paid with tax owed on the whole year, including `otherIncome` from the other two agency jobs. Those jobs count only through their HMRC totals.
- **Holiday pay:** taken only from uploaded payslips (`holidayRatio`).
- **Tax code:** `codeInUse` decides which code applies.
  - **A typed-in code (a new one from HMRC)** wins until payroll actually switches. That means a payslip dated on or after the day it was typed, showing a code different from `taxCodeWas`.
  - **Otherwise** it uses the latest payslip's code, else 1257L.
- **Privacy:** the parser **never stores name, address or NI number**. See CLAUDE.md.

### Health (`views/health.js`, `logic/health.js`, `data/health.js`)
- **Michael's split:** Hevy-style routines, with a gym version and a home version of each day (`setting:health_mode`).
- **Workouts and sets:** logged with a rest timer, and the target for next time comes from double progression.
- **Records:** estimated one-rep max and personal bests.
- **Also:** a week plan and daily ticks such as creatine. Hevy CSV parsing and import exist (`parseHevy`, `importHevy`), but no screen calls them at the moment.

### Tasks (`views/tasks.js`, `data/tasks.js`)
- **The list:** `openTasks()` gathers everything that needs Michael's input. Each item has a specific `title`, `detail` and `why`: what to do and why it matters.
- **What feeds it:**
  - shifts whose hours need confirming
  - Monzo import due, with the date range and the number of unchecked paydays
  - venture rescoring
  - today's 3 not picked
  - workouts
  - and more
- **The red badge** on the Tasks tab is `openTaskCount()`.

### Review (`views/review.js`, `logic/review.js`, `data/checkins.js`)
- **Week browser:** previous and next arrows, starting on the current week ("so far").
- **"Your days":** one row per day, with tick buttons to **backfill** a forgotten day (`setHabit`).
- **Gaps and reasons:** gaps of two or more days, with reasons (`GAP_REASONS`, stored as `gap:` check-ins), a comeback or welcome-back flow, and best streak.

### Settings (`views/settings.js`)
- **Sync:** sign in, create an account or sign out, plus a status line.
- **Export and import** of backups.
- **Daily task switches.**
- **Day-load weights and thresholds.**
- **Greeting name.**

---

## 8. Flashcards (Cards)

### Decks

- **Bundled decks:** JSON files in `src/decks/`, loaded by `import.meta.glob('./*.json', { eager: true })`.
  - `spanish.json` (id `es`, Spanish from Spain, 5 stages; stage 1 built)
  - `bar.json` (id `bar`, Bartending basics)
- **Imported decks** are added in-app through **Cards → Import a deck**. They're saved as `checkins` rows of kind `deck` (`deck:<id>`), so they're private to Michael's account and synced.
  - `loadImportedDecks()` merges them into the shared, mutable `DECKS` array on every Cards render.
  - `checkDeck()` validates: a short id, a name, notes with `prefix:rest` ids and no duplicates. It also can't replace a bundled deck id.
  - The Dirty Martini decks are imported this way: `dm-menu` (55 drinks + a martini offer card) and `classics` (stage 1: 11 classics; stage 2: 48). **They must never enter the repo or the bundle** (CLAUDE.md).
- **Deck shape:**
  - `{ id, name, order, lang, icon?, audio?, newPerDay?, after?, credits[], stages[{id,name}], notes[] }`
  - A note has `{ id, stage, cards: [types…], …fields }`. Its cards are generated as `<noteId>:<type>` by `cardsFromDeck`.

### Card types (`CARD_TYPES` in `logic/cards.js`)

| type | front → back | fields |
|---|---|---|
| `recog` | Spanish → English | `es, en, example{es,en}, note, hint, form, forms[], say` |
| `prod` | English → Spanish | |
| `audio` | listen → word (Castilian sounds) | `say` |
| `image` | picture → word (concrete nouns) | `image` (pictogram search term) |
| `cloze` | sentence with a gap | `parseCloze` |
| `typed` | type the answer | `checkTyped` (lenient on accents) |
| `qa` | question → answer | `q, a, note` |
| `spec` | drink → recipe | `name, spec[{amount, type, brand?, extra?}], allergens?` (`null` = sheet doesn't list them, `[]` = none) |
| `serve` | drink → glass / ice / garnish / method | `glass, ice, garnish, method, tip` |

**Siblings:** a note's later card types (e.g. `serve` after `spec`, or `prod` after `recog`) are introduced only on a **later day** than its first card. That's `introducible()`: one card per note per day.

### Scheduling (`logic/cards.js`)

- **FSRS:** `fsrs(generatorParameters({ request_retention: 0.9, enable_fuzz: true }))`. `toFsrs`/`fromFsrs` convert the stored state.
- **Answering:** `answerCard` saves the `fc_cards` state and an `fc_reviews` row. `undoAnswer` restores the previous state and deletes that review row.
- **New cards per day:**
  - **Spanish is adaptive** (`adaptiveNew`):
    - 20 × the day factor (by tier: full 1, normal 0.8, light 0.5, minimum 0) × a performance factor (0.5–1.2, from the recent forget rate around a 10% target)
    - capped by a time budget of 30/25/15/10 minutes (at 9 s per review and 35 s per new card)
    - at least 5, and 0 on Minimum days
    - the reasoning is shown on the deck card
  - **Fixed decks** (`newPerDay` set) count new **notes**, not cards: a drink's second card arrives without using a slot.
    - Recipe decks default to **5 drinks a day**.
    - The per-deck +/− control is stored in `setting:cards`.
    - `newPerDay: 'all'` means everything at once.
- **Stage gate:** a stage's new cards wait until 85% of the previous stage is settled (`stageGate`, `GATE_SHARE`).
  - **Settled** means in Review with the next review at least 7 days away.
  - **The deck gate works the same way:** a deck with `after: '<deckId>'` waits until that deck is 85% settled. Classics wait for the menu.
- **Placement sweep** (`#/cards/place/<deck>`): marking words as already known gives each card a review state 21–45 days out (`placedState`). It writes no review rows and doesn't use up the day's new cards.
- **Struggling:** a card that lapsed after being learned, or got Again twice within 14 days (`strugglingIds`).
- **`noteStatus`:** New, Learning, Struggling, or Known (every card at a 21-day interval or more).

### Screens

- **Overview** (`#/cards`):
  - Each deck card shows due, new and minutes, the reasoning, stage bars, the per-day stepper, Browse, Practise (with struggling and flag counts) and the placement link.
  - Also on the page: a 7-day forecast chart, credits, and Import a deck.
- **Study** (`#/cards/study/<deck>`):
  - **Queue:** reviews, then new cards, with learn-ahead of 20 minutes.
  - **Ratings:** 1–4, each showing its next interval. Space reveals the answer.
  - **Tools:** Undo (Z), Flag with a note, and Sound on/off.
  - **Summary:** right first time %, and what tripped you up, with a link to practise those.
- **Browse** (`views/cards-tools.js`): search across every field, filters, grouping by section or stage, full answers, status and next due, and flags.
- **Practice:** missed this session, struggling, flagged, met, or the whole deck; by card type and in sets of 10, 20 or all. **Practice never touches FSRS state or logs.**
- **Media** (`data/media.js`):
  - **Audio:** Lingua Libre recordings through the Commons API, falling back to the device's es-ES voice.
  - **Images:** ARASAAC pictograms (CC BY-NC-SA).
  - **Caching:** results go in `fc_media`, with a retry after 14 days.
  - **Not verified yet:** neither external API has been checked against the live service.

### Deck pipelines (`scripts/decks/`)

**Spanish:**
- **Word choice:** `rank.py` ranks lemmas from **SUBTLEX-ESP** subtitle frequencies (CC BY-NC-SA 4.0), grouped with the michmech lemmatization lists (ODbL).
  - **Corrections are visible lists in the script:** `OVERRIDE`, `EXCLUDE` (artefacts, interjections, swearing) and `SWAPS` (Latin American → Spain forms, e.g. `carro` → `coche`).
  - **Stage sizes:** 185 / 245 / 280 / 260 / 220.
  - **Output:** `ranked-stages.json` is committed. The raw SUBTLEX file is not.
- **Card text:** `text_stage<N>.py` holds the text Claude wrote for exactly those words.
- **Build:** `build.py` joins the two and **refuses to build** if text exists for a word the list didn't choose, or a chosen word has no text.
- **Checks:** `node scripts/check-deck.mjs src/decks/spanish.json` checks duplicates, types, no cloze in stage 1, images only on nouns, the Latin American word map, and that examples contain the word or its `form`.

**Bar:**
- **Basics:** `build.py` builds `bar.json` from `basics.py`. Basics ids are kept stable, so progress carries over.
- **Private decks:** only when given a private folder argument (`build.py /path/outside/repo`) does it read the Dirty Martini `drinks.py` there and write `dm-menu.json`/`classics.json` **to that folder**.

---

## 9. Tests

- **Coverage:** `tests/*.test.js` cover routine, day load, money, payroll, tax (all payslip fixtures), cards (FSRS wrapper, adaptive count, gates, placement, struggling and status, deck validation, shipped decks), health, insights, palace, review, sync-core, tasks, ventures, weak spots, and the database.
- **Database tests:** they use `fake-indexeddb` and `createDB(name)`, so each test can have its own database.
- **Shipped-decks test:** checks the bundled decks' invariants. For example, the Spanish deck is all stage 1 for now, and every bar note is `qa`. **Update it when you change the decks on purpose.**
- **Browser checks:** done with Python Playwright against `npm run preview` on port 4173.
  - **Browser:** system Chrome (`/usr/bin/google-chrome --no-sandbox`) at a **390×844 phone viewport**.
  - **Seeding:** write rows straight into the `brain-reset` IndexedDB via `page.evaluate`.
  - **Clock:** use `page.clock` for date-dependent flows.
  - **Ignore** artefacts in full-page screenshots.

---

## 10. How to add things

- **A screen:**
  1. Create `views/x.js` exporting `renderX(el, rerender, ctx)`.
  2. Add it to `routes` in `main.js`.
  3. Map its tab and subnav.
  4. If it holds an in-progress session, add it to `safeToReload`.
  5. If it's a list screen that should redraw on sync, add it to the `setOnRemoteChange` list.
- **A synced table:**
  1. Add a new `db.version(n+1)`.
  2. Add the table to `SYNCED_TABLES`.
  3. Write data functions using `save`, `remove` and `live`.
- **A setting:** a `checkins` row with `kind: 'setting'` and id `setting:<name>`. Read it as `db.checkins.get(id)` (ignoring deleted rows) and merge it over defaults.
- **A routine habit:** `HABITS` / `DAILY_TICKS` / `SWITCHABLE` in `logic/routine.js`, plus `HABIT_LOOK` in `views/look.js` (colour, shape, icon).
- **A bundled deck:** drop JSON in `src/decks/` (unique `id`, unique note ids `prefix:…`) and extend the shipped-decks test. A **private** deck goes through Import instead.
- **A card type:**
  1. Add it to `CARD_TYPES`.
  2. Add `frontHTML`/`backHTML` cases in `views/cards.js`.
  3. Make sure practice handles it (`PRACTICE_TYPES` in `cards-tools.js`).
  4. Make sure Browse handles it (`noteBody`).

---

## 11. Known gaps and backlog

- **Photos:** `blobs` (note photos) aren't synced.
- **External APIs:** Lingua Libre and ARASAAC haven't been verified against the live services.
- **Spanish stages 2–5:** card text still to write. The words are already chosen in `ranked-stages.json`. Bar, football and gym vocabulary come in from stage 2.
- **Phase 6:** AI review of recorded Unprompted talks.
- **Adaptive sprint trainer:** to be built on top of `weakSpots`.
- **Supabase:** "Allow new users to sign up" should be turned off in the dashboard once all devices are signed in.
