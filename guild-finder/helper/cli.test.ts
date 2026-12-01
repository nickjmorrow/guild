import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "cli.ts");

test("add-jobs adds new roles and says why it skipped the others", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-cli-"));
  const file = join(dir, "jobs.json");
  writeFileSync(
    file,
    JSON.stringify({
      jobs: [
        { url: "https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Acme", role: "Senior Software Engineer" },
        { url: "https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/apply", company: "Acme", role: "Senior Software Engineer" },
        { url: "https://jobs.lever.co/beta/bbbbbbbb-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Beta", role: "Staff Software Engineer" },
      ],
    }),
  );
  const run = spawnSync(process.execPath, [CLI, "add-jobs", file], { env: { ...process.env, GF_STORE: join(dir, "guild.db") }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /added\s+Acme · Senior Software Engineer/);
  assert.match(run.stdout, /skipped \(duplicate\)/);
  assert.match(run.stdout, /skipped \(staff-level\)\s+Beta · Staff Software Engineer/);
  assert.match(run.stdout, /1 added, 2 skipped/);
});

test("add-jobs without a file explains the usage", () => {
  const run = spawnSync(process.execPath, [CLI, "add-jobs"], { encoding: "utf8" });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Usage: node helper\/cli\.ts add-jobs <file\.json>/);
});

test("import-tracker brings the sheet's rows into the app", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-cli-"));
  const file = join(dir, "tracker.json");
  writeFileSync(
    file,
    JSON.stringify({
      values: [
        ["Link", "Company", "Role", "Date Applied", "Status"],
        ["Apply @ Acme", "Acme", "Senior Engineer", "2026-10-01", ""],
      ],
      links: [null, "https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"],
    }),
  );
  const run = spawnSync(process.execPath, [CLI, "import-tracker", file], { env: { ...process.env, GF_STORE: join(dir, "guild.db") }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /1 added, 0 updated/);
});

test("add-jobs keeps the application columns a sweep fills in", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-cli-"));
  const file = join(dir, "jobs.json");
  writeFileSync(
    file,
    JSON.stringify({
      jobs: [
        {
          url: "https://jobs.lever.co/cols/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          company: "Cols",
          role: "Senior Software Engineer",
          tier: "Strong fit",
          comp: "$180,000-$210,000",
          location: "Remote (US)",
          notes: "Source: YC.",
          glassdoor: "4.2 (30)",
          what: "Clinic software.",
        },
      ],
    }),
  );
  const db = join(dir, "guild.db");
  const run = spawnSync(process.execPath, [CLI, "add-jobs", file], { env: { ...process.env, GF_STORE: db }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const check = spawnSync(process.execPath, ["-e", `import("${join(dirname(CLI), "store.ts")}").then((m) => console.log(JSON.stringify(m.openStore("${db}").listJobs()[0])))`], {
    encoding: "utf8",
  });
  const job = JSON.parse(check.stdout);
  assert.equal(job.comp, "$180,000-$210,000");
  assert.equal(job.what, "Clinic software.");
  assert.equal(job.notes, "Source: YC.");
});

test("export-known writes the app's applications in the tracker shape the sweep reads", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-cli-"));
  const db = join(dir, "guild.db");
  const jobs = join(dir, "jobs.json");
  writeFileSync(
    jobs,
    JSON.stringify({
      jobs: [{ url: "https://jobs.lever.co/k/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Known", role: "Senior Engineer", status: "skipped", notes: "Source: YC." }],
    }),
  );
  spawnSync(process.execPath, [CLI, "add-jobs", jobs], { env: { ...process.env, GF_STORE: db } });
  const out = join(dir, "known.json");
  const run = spawnSync(process.execPath, [CLI, "export-known", out], { env: { ...process.env, GF_STORE: db }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const rows = JSON.parse(readFileSync(out, "utf8"));
  assert.deepEqual(rows[0], ["Link", "Company", "Role", "Date Applied", "Status", "Notes"]);
  assert.deepEqual(rows[1], ["https://jobs.lever.co/k/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "Known", "Senior Engineer", "", "Pass", "Source: YC."]);
});
