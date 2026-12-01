# Agent instructions

Guild is job-search tooling: `guild-finder/` (a local Node helper, the Guild web app it serves, and a Chrome extension that fills application forms but never submits them), `scripts/` (the job sweep that reads public job boards) and `apps-script/` (a Gmail inbox feed).

- Before calling a change done, run `scripts/check` (`--fast` for lint, format and types only). Biome formats and lints; `npm run fix` applies safe fixes.
- This repo is public. Tests, fixtures, sample data, docs and comments must be generic, with no personal data: no real names, emails, phone numbers, home paths, machine names, salaries, resume content, or real companies tied to an application. Use made-up values (Jane Doe, example.test, Acme).
- Personal data stays in gitignored files: `guild-finder/config.local.json`, `guild-finder/profile/`, `guild-finder/data/`, `guild-finder/extension/manifest.json` (built), `scripts/sweep.local.json`, `scripts/boards.local.json`, `scripts/company-lists/*.local.txt`, `ops/backup-host`, `sweeps/`, `docs/`, `/CLAUDE.md`. Never commit them or copy values out of them.
- The extension must never click Submit, Apply or Send; `guild-finder/docs/decisions.md` records the trade-offs behind the current behavior.
- Run instructions: `README.md` here and `guild-finder/README.md`.
- Your watchlist, its priority order, your home area and any careers sites you apply on live only in the gitignored local files above; the tracked `scripts/boards.json`, `scripts/company-lists/*.txt` and `guild-finder/extension/manifest.base.json` are generic. After changing `extraJobSiteMatches` in `guild-finder/config.local.json`, run `npm run build:extension` in `guild-finder/` (it writes the gitignored `extension/manifest.json`; `npm test` and `guild-browser launch` do it too) and reload the extension.
