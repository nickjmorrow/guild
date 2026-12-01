// node helper/cli.ts add-jobs <file.json>
//   Adds jobs to the Guild list from { jobs: [{ url, company, role, status?, at?, tier?, comp?, location?, notes?,
//   glassdoor?, what? }] } (the extra fields are the application columns History shows). The running helper's
//   prep worker picks new ones up within a minute.
// node helper/cli.ts import-tracker <file.json>
//   Brings the old tracker sheet into the app (its source of truth since 2026-10-27) from
//   { values: string[][], links?: (string|null)[] }: values is 'Untitled'!A:K with its header row, links each
//   row's Link-cell hyperlink (same indexes). Safe to run again: rows match the jobs they were imported as.
// node helper/cli.ts export-known <out.json>
//   Writes every job as tracker-shaped rows (Link, Company, Role, Date Applied, Status, Notes, header first) for
//   scripts/sweep.js fetch --known, so a sweep skips roles the app already has.
// GF_STORE overrides the database path (tests).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openStore } from "./store.ts";
import { parseTracker } from "./tracker.ts";

const USAGE = "Usage: node helper/cli.ts add-jobs <file.json> | import-tracker <file.json> | export-known <out.json>";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [command, file] = process.argv.slice(2);
if (!["add-jobs", "import-tracker", "export-known"].includes(command) || !file) fail(USAGE);

if (command === "export-known") {
  const store = openStore(process.env.GF_STORE || join(root, "data", "guild.db"));
  // A passed-on job reads "Pass", which the sweep treats as rejected by the user, never to be re-added.
  const status = (j: { status: string; statusNote: string }) => j.statusNote || (j.status === "skipped" ? "Pass" : "");
  const rows = store.listJobs().map((j) => [j.url, j.company, j.role, j.dateApplied, status(j), j.notes]);
  writeFileSync(file, JSON.stringify([["Link", "Company", "Role", "Date Applied", "Status", "Notes"], ...rows]));
  console.log(`${rows.length} jobs written to ${file}`);
  process.exit(0);
}

let input: any;
try {
  input = JSON.parse(readFileSync(file, "utf8"));
} catch (e) {
  fail(`Can't read ${file}: ${e instanceof Error ? e.message : e}. ${USAGE}`);
}
const store = openStore(process.env.GF_STORE || join(root, "data", "guild.db"));

if (command === "import-tracker") {
  if (!Array.isArray(input?.values)) fail(`${file} has no "values" list. ${USAGE}`);
  let rows: ReturnType<typeof parseTracker>;
  try {
    rows = parseTracker(input.values, Array.isArray(input.links) ? input.links : []);
  } catch (e) {
    fail(`${file}: ${e instanceof Error ? e.message : e}`);
  }
  const { added, updated } = store.importTracker(rows);
  console.log(`${added} added, ${updated} updated`);
  process.exit(0);
}

/** Application columns a sweep can fill in for each job. */
const COLUMNS = ["tier", "comp", "location", "notes", "glassdoor", "what"] as const;
const jobs: ({ url: string; company: string; role: string; status?: any; at?: string } & Partial<Record<(typeof COLUMNS)[number], string>>)[] = input?.jobs;
if (!Array.isArray(jobs)) fail(`${file} has no "jobs" list. ${USAGE}`);
let added = 0;
for (const job of jobs) {
  const r = store.addJob(job);
  const name = `${job.company} · ${job.role}`;
  if ("job" in r) {
    added++;
    const columns = Object.fromEntries(COLUMNS.filter((c) => typeof job[c] === "string").map((c) => [c, job[c]!.trim()]));
    if (Object.keys(columns).length) store.updateJob(r.job.id, columns);
    console.log(`added    ${name}${job.status && job.status !== "queued" ? ` (${job.status})` : ""}`);
  } else {
    console.log(`skipped (${r.skipped})  ${name}`);
  }
}
console.log(`${added} added, ${jobs.length - added} skipped`);
