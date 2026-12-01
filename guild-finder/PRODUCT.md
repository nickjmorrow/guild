# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One person: a senior engineer running their own job search. They open the Guild app on their Mac every day, in dark mode, often for long stretches, roughly an hour a weekday.

## Product Purpose

The Guild app is the home of the job search. Claude finds roles (the sweep) and prepares each one overnight: a tailored resume that keeps its page breaks, drafted answers, a fit score and the gaps. The Chrome extension then fills the application form when the user opens it, reviews and submits. Success is several good applications a day with little typing, and nothing sent they haven't checked.

## Positioning

Not an auto-apply bot: nothing is ever submitted for the user. The machine does the preparation; the user keeps the judgment and the final click.

## Operating Context

- Daily loop: open **Today**, work through ready jobs one at a time (open the posting, let auto-fill run, review, submit), clear **Answers** when a job is blocked on a question, and glance at **History** to see where things stand.
- **History** is the source of truth for applications; an older Google Sheet tracker can be imported once. The user edits stages (applied, interviewing, offer, rejected, passed) and notes there.
- Runs locally at http://127.0.0.1:4317/app, served by the guild-finder helper; single user, no accounts.
- Companion surfaces: the Chrome extension's side panel (on job pages) and the job sweep summaries in `sweeps/`.

## Capabilities and Constraints

- Today: ready jobs ranked by fit score (0–100 with a one-line reason), each with gaps, the tailored PDF, and a short list of what tailoring changed; blocked jobs with the question they wait on.
- Answers: questions waiting on the user (with the form's own options), candidates typed on forms to approve or deny, and approved answers that fill forms automatically.
- Gaps: requirements the facts ledger can't back, counted across postings.
- History: every application with Date Applied, stage, status note, comp, location, tier, notes, Glassdoor and what the company does; editable here.
- Plain HTML, CSS and ES modules served by the helper; no build step, no framework. Every string reaches the page through textContent (job text comes from outside sites).
- The page carries a local auth token; it must not be framed or call anything off-machine.

## Brand Commitments

- Name: "Guild".
- Dark mode is the main mode.
- A glowing, slowly animated rainbow mesh-gradient background in the spirit of Stripe's old hero, so the app is pleasant to look at for long sessions, with text never sitting directly on bright color.

## Evidence on Hand

Real data lives only in the gitignored `data/guild.db`: applications, prepared jobs, gaps and answers. No testimonials or marketing claims exist or are needed.

## Product Principles

1. The task beats the décor: the next job to apply to and what it needs from the user are always the first thing the user sees.
2. Nothing leaves without the user: the app prepares and suggests; the user decides and submits.
3. Never invent: resume facts, answers and statuses come from the user's ledger, answers or edits.
4. Calm for long sessions: motion is slow, text stays legible, nothing nags.

## Accessibility & Inclusion

Respect prefers-reduced-motion (the gradient holds still). Body text meets WCAG AA contrast over whatever sits behind it.
