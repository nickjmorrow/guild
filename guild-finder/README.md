# guild-finder

A Chrome extension and a local helper for job applications on Greenhouse, Lever, Ashby, Wellfound, JobAdder, Workday, iCIMS, Gem, SmartRecruiters, JazzHR and Workable.
It fills standard fields, tailors the resume from a resume facts ledger, and drafts free-text answers.
It never submits anything.

## Pieces

- `helper/`: Node (TypeScript, run directly by Node 26) on 127.0.0.1:4317, LaunchAgent `com.nick.guild-finder`. Log: `~/Library/Logs/guild-finder.log`.
- `extension/`: unpacked MV3 extension (side panel + content scripts). Chrome derives an unpacked extension's ID from its folder path, so the ID changes if this folder moves; redo setup step 4 after a move.
- `profile/` (gitignored): `profile.json` (copy `profile.example/profile.json`), `about.md` (what you want from a job), `stories.md` (your answers to past interview questions), `voice/*.md` (writing samples).
- Tailored resumes go to `outDir` from the config, one folder per `<company>-<role>/`, named `<first>-<last>-resume.pdf` from your profile. `main.tex` is never written.

## Configuration

`config.json` holds the shared defaults; `config.local.json` (gitignored, created on first run with a random token) overrides them. Start from `config.local.example.json`:

- `ledgerPath`, `resumeDir` (holds `main.tex` and `resume.cls`), `outDir`: where your facts ledger, base resume and tailored copies live.
- `excluded`: skills or employers a tailored resume must never claim.
- `portfolioSections`: names of ledger `## ` sections that are side projects, besides "Portfolio projects". Answers never cite them.
- `salaryCap`: the most a salary question is answered with (default 150000); the top of a posted band below it wins.
- `extraJobSiteMatches`: match patterns of company careers sites that render Greenhouse's form natively (URL carries `gh_jid=`), e.g. `["https://careers.example.com/jobs/*"]`. `npm run build:extension` merges them into the manifest; reload the extension afterwards.
- `backupDir`, `inboxUrl`, `inboxKey`, `extensionId`, `token`: see below.

## Applying

- The job sweep queues new roles with `node helper/cli.ts add-jobs <file.json>` (`{ "jobs": [{ "url", "company", "role" }] }`). It skips staff/principal titles and jobs it already has; other roles at a company already on the list (open, listed or rejected) are added.
- The helper prepares each queued job in the background: fetches the posting (Greenhouse, Ashby, Lever and others), tailors the resume (falling back to the base resume if tailoring would move a page break) and, on Greenhouse, drafts answers to the form's questions.
- The Guild app, `http://127.0.0.1:4317/app`, lists today's ready and blocked jobs, best fit first. Each job shows its fit score (0–100 against the facts ledger) and reason, its gaps, its tailored PDF (the Resume button) and what tailoring changed. A Gaps section counts how many postings asked for each gap. Below that are the answers: questions waiting on you, candidates to approve or deny (what you typed on forms), and approved answers.
- The same question worded differently on another form shares its answer: Claude Haiku matches each new wording to a question you've answered (once per wording) and flags one-offs that name the company; the Answers tab shows merged wordings with a Split.
- Opening an application page fills it with no click: approved answers first, then the profile rules, then Claude. Fields Claude drafted get a dashed outline, required ones left empty a solid one, and the prepared resume is attached. Nothing is ever submitted, and nothing you typed is overwritten.
- Inbox: every 15 minutes the helper fetches new application and rejection emails from the Apps Script feed (`../apps-script/tracker-autofill.gs`, deployed as a web app) and updates History. History's Check email button does it right away, with the script searching Gmail first. It's off until `inboxUrl` and `inboxKey` are in `config.local.json`. What it did with each email is in the `inbox_log` table.
- Data: `data/guild.db` (SQLite, gitignored). The helper copies it to `backupDir` once a day as `guild-YYYY-MM-DD.db` and keeps the newest 14. To restore, stop the helper, copy a backup over `data/guild.db`, and start it again.

## Guild browser (spike)

A Chrome window with its own profile (`data/browser-profile/`) and this extension loaded, which Claude drives over CDP (Chrome's remote-control protocol, port 9333) with `node helper/guild-browser.ts`: `launch`, `open <url>`, `fields`, `fill`, `pick`, `upload`, `click`, `shot`, `text` (the file's header has the details). It's Playwright's Chrome for Testing build, because branded Chrome ignores `--load-extension` since v137. `click` refuses Submit / Send application, and refuses Apply when it would submit a form. You sign in yourself (Workday accounts, Google), and the profile keeps you signed in.

## Setup

1. Resumes build with `pdflatex` in Docker: OrbStack or Docker Desktop (`/usr/local/bin/docker`) and the `texlive/texlive:latest` image (`docker pull texlive/texlive:latest`). Docker must be able to start, or prep blocks the job with "Docker isn't running".
2. Claude runs through Claude Code's headless mode (`claude -p`), so `claude` must be on PATH (`/opt/homebrew/bin`) and signed in: run `claude` once in a terminal and `/login` if it asks. Claude-backed routes answer 503 "Claude Code isn't signed in" until then. `./scripts/set-key.sh` is the old API-key setup (Keychain service `apply-helper`); the helper no longer reads that key.
3. `npm install`, then `./scripts/install-launchd.sh` (it fills node's path, this folder and your home directory into the plist template in `launchd/`).
4. `npm run build:extension` (writes `extension/manifest.json` from `extension/manifest.base.json`; `npm test` and `guild-browser launch` do it too). Then `chrome://extensions` → Developer mode → Load unpacked → `extension/`. Put the ID in `config.local.json` (`extensionId`), then `launchctl kickstart -k gui/$UID/com.nick.guild-finder`. The panel pairs itself.
5. Copy `profile.example/profile.json` to `profile/profile.json` and fill it in.

## After changing code

Both pick up changes by themselves:

- Helper code: the LaunchAgent runs `node --watch`, so an edit restarts it in about a second. A crash leaves it waiting for the next edit instead of restarting; `launchctl kickstart -k gui/$UID/com.nick.guild-finder` brings it back.
- Extension code: the extension asks the helper for a fingerprint of `extension/` (`/extension-version`; every second while the panel is open, every 30s otherwise) and reloads itself when it changes. The reload closes the side panel (reopen it from the toolbar) and puts the new content scripts into open job tabs without refreshing them. If a broken `background.js` stops it loading, fix the file and reload it once in `chrome://extensions`. Job tabs whose top page isn't a job board (a Greenhouse form embedded on a company site) need a refresh.

## Tests

`npm test` here, or `scripts/check` at the repo root for everything.

See `docs/decisions.md` for the trade-offs made while building it.
