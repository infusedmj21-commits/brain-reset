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
- **Keep Home simple.** Michael asked for a clean, uncluttered dashboard; style changes yes, more widgets no unless he asks.
- **Layout traps** (see ARCHITECTURE §6): no `backdrop-filter`, transform or filter on `.shell` or on the panel itself (the blur is on `.panel::before`), or the phone tab bar stops being fixed to the bottom.

## Workflow

```bash
npm test        # must pass before every commit
npm run build   # must build cleanly
npm run preview # then check changed screens in a browser at 390×844 (phone)
```

- Work on a branch, open a PR against `main`, squash-merge. Vercel deploys `main` automatically; the installed app updates itself on a safe screen (`safeToReload` in `main.js`).
- Put rules and maths in `src/logic/` (pure, tested), storage in `src/data/`, rendering in `src/views/`.
- Michael prefers plain, specific wording in the UI (what to do and why), and honest pushback over agreement.
