# Working on Artemis

Michael's personal app. Read `ARCHITECTURE.md` before changing structure: it maps every module, table, route and rule.

## Rules that must not be broken

- **The repo is public.** Nothing personal goes in a commit: no real pay figures, bank rows, names of people from his statements, or exported backups. Test fixtures are sanitised payslip text only.
- **Payslips:** the parser must never store the employee's name, address or NI number. Not in the database, not in logs, not in fixtures.
- **Supabase:** never put the `service_role` key anywhere in the app or repo. The publishable (anon) key in `src/config.js` is fine; row level security protects the data.
- **Dirty Martini recipe decks** (`dm-menu`, `classics`) come from his employer's internal spec sheets. They must never be committed or bundled. They live only in his account via Cards → Import a deck. `scripts/decks/bar/build.py` only writes them into a folder outside the repo.
- **Spanish words are chosen by the SUBTLEX-ESP list** (`scripts/decks/spanish/rank.py`), never by AI. AI writes card text only, for words the list chose. `build.py` enforces this. Any change to which words appear must go through the visible `OVERRIDE` / `EXCLUDE` / `SWAPS` lists.
- **Schema:** never edit an existing `db.version(n)`. Add a new version. Write through `save()`/`remove()` so changes sync; never `put()` to synced tables directly from features.
- **Daily task switches apply from the day they're changed.** Past days are always counted with the rules they had (`makeRules`/`dayCounts`).
- **Keep Today simple.** Michael asked for a clean, uncluttered home screen: two missions first. Style changes yes, more widgets no unless he asks; new things go in Progress or Life.
- **Private V2 material:** the V2 specification and AI evaluation cases are private and never committed. Personal figures (travel buffers, targets, goals, budgets) are settings rows, never code constants.
- **Progress is derived, not stored.** XP, rank, seasons and achievements are computed from source facts (`logic/progression.js`). Don't add counters; change the versioned rules (`xp-v1`, `rank-v1`) deliberately and bump the version.
- **AI never has authority.** Models return anchored levels and suggestions only; code computes scores and re-validates everything (`logic/ai-contracts.js`). AI can't change XP, rank, minutes, completions, targets or records, and can't buy, browse or run tools. The provider key lives only in server env (never `VITE_*`, never the repo). AI stays off until Michael approves a provider and budget; never provision or buy anything.
- **Layout traps** (see ARCHITECTURE §6): no `backdrop-filter`, transform or filter on `.shell` or on the panel itself, or the phone tab bar stops being fixed to the bottom.

## Workflow

```bash
npm test        # must pass before every commit
npm run build   # must build cleanly
npm run preview # then check changed screens in a browser at 390×844 (phone), plus 320 and desktop for layout changes
```

- Work on a branch, open a PR against `main`, squash-merge. Vercel deploys `main` automatically; the installed app updates itself on a safe screen (`safeToReload` in `main.js`).
- Put rules and maths in `src/logic/` (pure, tested), storage in `src/data/`, rendering in `src/views/`.
- Michael prefers plain, specific wording in the UI (what to do and why), and honest pushback over agreement.
