# Guild

Tooling for running a software-engineering job search from one place:

- **guild-finder**: a local helper (Node, TypeScript) that queues jobs, fetches each posting, scores the fit against your resume facts ledger, tailors a copy of your LaTeX resume and drafts answers; the **Guild app** it serves at `http://127.0.0.1:4317/app`; and a Chrome extension that fills application forms on Greenhouse, Lever, Ashby, Workday and other boards when you open them. Nothing is ever submitted for you.
- **scripts/sweep.js**: reads the public job boards in `scripts/boards.json` (a small example list; see below), screens titles, location and pay, and skips roles already seen.
- **apps-script/**: a Google Apps Script that turns "thanks for applying" and rejection emails into updates in the Guild app.

## Requirements

macOS, Node 26, Chrome, Docker (OrbStack or Docker Desktop) with the `texlive/texlive:latest` image for resume builds, and [Claude Code](https://claude.com/claude-code) signed in (`claude -p` does the drafting and scoring).

## Setup

```sh
npm install                      # Biome and TypeScript for the checks
cd guild-finder && npm install
cp config.local.example.json config.local.json          # then fill in your paths
mkdir -p profile && cp profile.example/profile.json profile/profile.json   # your details
./scripts/install-launchd.sh     # runs the helper at login (node --watch)
```

`config.local.json` and `profile/` are gitignored. The config keys are described in [guild-finder/README.md](guild-finder/README.md#configuration). Then load `guild-finder/extension/` as an unpacked extension in `chrome://extensions`, put its ID in `config.local.json` (`extensionId`) and restart the helper.

The sweep's pay floor defaults to $150,000, and only remote US roles pass the location screen. Put your own settings in a gitignored `scripts/sweep.local.json`: `{"payFloorUsd": 140000, "homeArea": "\\b(springfield|il)\\b"}` (`homeArea` is a regex source for an on-site area you'd also accept; `sourceAliases` maps an old browser-source name to its current one).

Your own watchlist goes in a gitignored `scripts/boards.local.json` (same format as `scripts/boards.json`: `{"company", "ats", "slug"}` entries). The sweep reads it first, in its order, then adds any boards from `boards.json` it lacks; `discover` and `hiringcafe` write new boards to it when it exists. Real company lists go in `scripts/company-lists/*.local.txt`, also gitignored. `scripts/boards.json` and `scripts/company-lists/*.txt` stay generic examples.

## Running

- The Guild app: `http://127.0.0.1:4317/app` once the helper runs.
- Queue jobs: `node guild-finder/helper/cli.ts add-jobs jobs.json` (`{ "jobs": [{ "url", "company", "role" }] }`).
- Sweep the boards: `node scripts/sweep.js fetch --known <tracker.json>` (the file's header lists every command).

## Checks

`scripts/check` runs Biome (lint and format), the TypeScript check and every test suite; CI runs the same script.

## License

MIT
