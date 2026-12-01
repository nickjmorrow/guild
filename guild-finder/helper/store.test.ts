import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, urlKey, companyKey } from "./store.ts";

const fresh = () => join(mkdtempSync(join(tmpdir(), "guild-finder-store-")), "guild.db");
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

test("urlKey treats /apply, query strings and trailing slashes as the same job", () => {
  const lever = urlKey("https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
  assert.equal(urlKey("https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/apply?utm=x"), lever);
  assert.equal(urlKey("https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/"), lever);
});

test("urlKey matches a Greenhouse job by its id: board page, embed frame and company-site gh_jid", () => {
  const board = urlKey("https://job-boards.greenhouse.io/acme/jobs/123");
  assert.equal(urlKey("https://boards.greenhouse.io/acme/jobs/123/apply?utm=x"), board);
  assert.equal(urlKey("https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123"), board);
  assert.equal(urlKey("https://acme.com/careers?gh_jid=123&x=1"), board);
  assert.notEqual(urlKey("https://acme.com/careers?gh_jid=124"), board);
});

test("companyKey ignores case and punctuation", () => {
  assert.equal(companyKey("BRIGHTPATH"), companyKey("Brightpath"));
  assert.equal(companyKey("Open Data Works"), companyKey("open-data-works"));
});

test("addJob queues a job and skips the same job under another URL", () => {
  const s = openStore(fresh());
  const added = s.addJob({ url: "https://jobs.lever.co/acme/abc", company: "Acme", role: "Senior Software Engineer" });
  assert.ok("job" in added && added.job.status === "queued");
  assert.deepEqual(s.addJob({ url: "https://jobs.lever.co/acme/abc/apply", company: "Acme", role: "Senior Software Engineer" }), { skipped: "duplicate" });
});

test("addJob skips staff and principal titles", () => {
  const s = openStore(fresh());
  assert.deepEqual(s.addJob({ url: "https://x.test/1", company: "A", role: "Staff Software Engineer" }), { skipped: "staff-level" });
  assert.deepEqual(s.addJob({ url: "https://x.test/2", company: "B", role: "Principal Engineer" }), { skipped: "staff-level" });
  assert.ok("job" in s.addJob({ url: "https://x.test/3", company: "C", role: "Senior Software Engineer" }));
});

test("addJob keeps Senior/Staff titles but not Senior Staff", () => {
  const s = openStore(fresh());
  assert.ok("job" in s.addJob({ url: "https://x.test/4", company: "D", role: "Senior/Staff Full Stack Software Engineer, Frontend Leaning" }));
  assert.ok("job" in s.addJob({ url: "https://x.test/5", company: "E", role: "Sr. / Staff Software Engineer" }));
  assert.deepEqual(s.addJob({ url: "https://x.test/6", company: "F", role: "Senior Staff Software Engineer" }), { skipped: "staff-level" });
});

test("addJob adds another role at a company with an open, listed or rejected role", () => {
  const s = openStore(fresh());
  s.addJob({ url: "https://x.test/brightpath-1", company: "Brightpath", role: "Sr. Software Engineer - Platform", status: "submitted" });
  s.addJob({ url: "https://x.test/eh-1", company: "GridCo", role: "Senior Software Engineer", status: "rejected", at: daysAgo(30) });
  s.addJob({ url: "https://x.test/acme-1", company: "Acme", role: "Senior Engineer" });
  s.addJob({ url: "https://x.test/ok-1", company: "Keyline", role: "Senior Engineer", status: "interviewing" });
  assert.ok("job" in s.addJob({ url: "https://x.test/brightpath-2", company: "BRIGHTPATH", role: "Senior Software Engineer" }));
  assert.ok("job" in s.addJob({ url: "https://x.test/eh-2", company: "GridCo", role: "Senior Software Engineer, Devices" }));
  assert.ok("job" in s.addJob({ url: "https://x.test/acme-2", company: "Acme", role: "Senior Frontend Engineer" }));
  assert.ok("job" in s.addJob({ url: "https://x.test/ok-2", company: "Keyline", role: "Senior Engineer II" }));
});

test("nextQueued returns the oldest queued job", () => {
  const s = openStore(fresh());
  const a = s.addJob({ url: "https://x.test/a", company: "A", role: "Senior Engineer" });
  s.addJob({ url: "https://x.test/b", company: "B", role: "Senior Engineer" });
  assert.ok("job" in a);
  assert.equal(s.nextQueued()?.url, "https://x.test/a");
  s.updateJob(a.job.id, { status: "preparing" });
  assert.equal(s.nextQueued()?.url, "https://x.test/b");
});

test("approving a second value for a question adds to the approved answers, newest first", () => {
  const s = openStore(fresh());
  const first = s.upsertAnswer({ key: "t-shirt size", question: "T-shirt size", options: ["M", "L"], value: "M", status: "approved" });
  const second = s.upsertAnswer({ key: "t-shirt size", question: "T-shirt size", options: ["M", "L"], value: "L", status: "candidate" });
  s.setAnswer(second.id, "approved");
  assert.deepEqual(
    s.answersFor("t-shirt size").map((a) => a.value),
    ["L", "M"],
  );
  assert.equal(s.answerFor("t-shirt size")?.value, "L");
  assert.equal(s.listAnswers().find((a) => a.id === first.id)?.status, "approved");
});

test("saveDraft keeps the latest draft per question", () => {
  const s = openStore(fresh());
  const j = s.addJob({ url: "https://x.test/a", company: "A", role: "Senior Engineer" });
  assert.ok("job" in j);
  s.saveDraft(j.job.id, "why us", "first");
  s.saveDraft(j.job.id, "why us", "second");
  assert.deepEqual(s.drafts(j.job.id), { "why us": "second" });
});

test("data survives reopening the store", () => {
  const path = fresh();
  openStore(path).addJob({ url: "https://x.test/a", company: "A", role: "Senior Engineer" });
  assert.equal(openStore(path).listJobs().length, 1);
});

test("urlKey matches a Workday job's posting page and every apply step by tenant and requisition id", () => {
  const posting = urlKey("https://acmeins.wd1.myworkdayjobs.com/broadbean_external/job/Austin-Main-St-TX/Senior-Software-Engineer--Casualty---Claims-Intelligence-_0012345");
  assert.equal(posting, "workday:acmeins:0012345");
  assert.equal(
    urlKey(
      "https://acmeins.wd1.myworkdayjobs.com/en-US/broadbean_external/job/Austin-(Main-St)%2C-TX/Senior-Software-Engineer--Casualty---Claims-Intelligence-_0012345/apply/autofillWithResume",
    ),
    posting,
  );
  assert.notEqual(urlKey("https://other.wd5.myworkdayjobs.com/External/job/Remote/Engineer_0012345"), posting);
});

test("urlKey matches an iCIMS job's posting, login and application pages by tenant and id", () => {
  const posting = urlKey("https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/job?in_iframe=1");
  assert.equal(posting, "icims:careers-acmelabs:1234");
  assert.equal(urlKey("https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/candidate?from=login&code=x"), posting);
  assert.notEqual(urlKey("https://careers-acmelabs.icims.com/jobs/9148/other/job"), posting);
});

test("urlKey keeps the id of jobs named by a query parameter, and matches Wellfound's two URL forms", () => {
  assert.notEqual(urlKey("https://wellfound.com/jobs?job_listing_slug=111-a"), urlKey("https://wellfound.com/jobs?job_listing_slug=222-b"));
  assert.equal(urlKey("https://wellfound.com/jobs?job_listing_slug=111-a"), urlKey("https://wellfound.com/jobs/111-a"));
  assert.equal(urlKey("https://wellfound.com/company/acme/jobs/111-a"), urlKey("https://wellfound.com/jobs/111-a"));
  assert.notEqual(urlKey("https://acme.com/careers?id=1"), urlKey("https://acme.com/careers?id=2"));
  assert.equal(urlKey("https://acme.com/careers?id=1&utm_source=x"), urlKey("https://acme.com/careers?id=1"));
});

test("a job keeps its fit score, reason and change summary", () => {
  const store = openStore(fresh());
  const r = store.addJob({ url: "https://x.test/fit", company: "Fit Co", role: "Senior Engineer" });
  assert.ok("job" in r);
  assert.equal(r.job.fitScore, null);
  assert.deepEqual(r.job.changes, []);
  const job = store.updateJob(r.job.id, { fitScore: 82, fitReason: "Strong React and LLM match", changes: ["Acme Analytics: rewrote 1 bullet"] });
  assert.equal(job.fitScore, 82);
  assert.equal(job.fitReason, "Strong React and LLM match");
  assert.deepEqual(job.changes, ["Acme Analytics: rewrote 1 bullet"]);
});

test("gaps are kept per job and counted by how many jobs asked for them", () => {
  const store = openStore(fresh());
  const add = (n: number) => {
    const r = store.addJob({ url: `https://x.test/gap-${n}`, company: `Gap ${n}`, role: "Senior Engineer" });
    assert.ok("job" in r);
    return r.job.id;
  };
  const [a, b, c] = [add(1), add(2), add(3)];
  store.setGaps(a, ["Kubernetes", "Go"]);
  store.setGaps(b, ["Kubernetes"]);
  store.setGaps(c, ["Kubernetes", "HIPAA", "Kubernetes"]);
  assert.deepEqual(store.gapCounts(), [
    { gap: "Kubernetes", count: 3 },
    { gap: "Go", count: 1 },
    { gap: "HIPAA", count: 1 },
  ]);
  assert.deepEqual(store.listJobs().find((j) => j.id === a)!.gaps, ["Go", "Kubernetes"]);
  // Preparing a job again replaces its gaps rather than counting them twice.
  store.setGaps(a, ["Go"]);
  assert.deepEqual(
    store.gapCounts().map((g) => [g.gap, g.count]),
    [
      ["Kubernetes", 2],
      ["Go", 1],
      ["HIPAA", 1],
    ],
  );
});

test("a database made before fit scores gets the new columns when opened", async () => {
  const path = fresh();
  const { DatabaseSync } = await import("node:sqlite");
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE jobs (
    id INTEGER PRIMARY KEY, url TEXT NOT NULL, url_key TEXT NOT NULL UNIQUE, company TEXT NOT NULL,
    company_key TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
    jd TEXT NOT NULL DEFAULT '', pdf_path TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO jobs (url, url_key, company, company_key, role, status, created_at, updated_at)
    VALUES ('https://x.test/old', 'https://x.test/old', 'Old', 'old', 'Senior Engineer', 'ready', '2026-10-01', '2026-10-01');`);
  old.close();
  const [job] = openStore(path).listJobs();
  assert.equal(job.fitScore, null);
  assert.deepEqual(job.gaps, []);
});

test("backupTo writes a full copy that opens as a store", () => {
  const store = openStore(fresh());
  store.addJob({ url: "https://x.test/backup", company: "Backup Co", role: "Senior Engineer" });
  const copy = join(mkdtempSync(join(tmpdir(), "guild-finder-copy-")), "copy.db");
  store.backupTo(copy);
  assert.equal(openStore(copy).listJobs()[0].company, "Backup Co");
});

test("a needed question keeps its options when it's logged again without them", () => {
  const store = openStore(fresh());
  store.upsertAnswer({ key: "gender", question: "Gender", options: ["Male", "Female"], value: "", status: "needed" });
  const again = store.upsertAnswer({ key: "gender", question: "Gender", options: [], value: "", status: "needed" });
  assert.deepEqual(again.options, ["Male", "Female"]);
});

test("rekeyAnswers moves answers to new keys and keeps one needed row per key", () => {
  const store = openStore(fresh());
  store.upsertAnswer({ key: "phone", question: "Phone", options: [], value: "", status: "needed" });
  store.upsertAnswer({ key: "phone number", question: "Phone Number", options: [], value: "", status: "needed" });
  store.upsertAnswer({ key: "gender", question: "Gender", options: ["Male"], value: "Male", status: "approved" });
  store.rekeyAnswers((label) => (/phone/i.test(label) ? "phone" : label.toLowerCase()));
  const needed = store.listAnswers("needed");
  assert.deepEqual(
    needed.map((a) => a.key),
    ["phone"],
  );
  assert.equal(store.answerFor("gender")?.value, "Male");
});

test("rekeyAnswers drops a needed row once its new key has an approved answer", () => {
  const store = openStore(fresh());
  store.upsertAnswer({ key: "mobile", question: "Mobile", options: [], value: "", status: "needed" });
  store.upsertAnswer({ key: "phone", question: "Phone", options: [], value: "312", status: "approved" });
  store.rekeyAnswers((label) => (/phone|mobile/i.test(label) ? "phone" : label));
  assert.deepEqual(store.listAnswers("needed"), []);
});

const trow = (row: number, over: Record<string, string> = {}) => ({
  row,
  link: "",
  linkText: "",
  company: "Co",
  role: "Senior Engineer",
  dateApplied: "",
  status: "",
  tier: "",
  comp: "",
  location: "",
  notes: "",
  glassdoor: "",
  what: "",
  ...over,
});

test("importTracker fills an existing job's sheet columns, matched by its link, and moves its stage", () => {
  const store = openStore(fresh());
  const r = store.addJob({ url: "https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Acme", role: "Senior Engineer" });
  assert.ok("job" in r);
  const out = store.importTracker([
    trow(5, {
      link: "https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/apply",
      company: "Acme",
      dateApplied: "2026-10-01",
      status: "Recruiter screen 10/30",
      comp: "$190K",
      notes: "n",
    }),
  ]);
  assert.deepEqual(out, { updated: 1, added: 0 });
  const job = store.listJobs()[0];
  assert.equal(job.status, "interviewing");
  assert.equal(job.dateApplied, "2026-10-01");
  assert.equal(job.statusNote, "Recruiter screen 10/30");
  assert.equal(job.comp, "$190K");
  assert.equal(job.sheetRow, 5);
});

test("importTracker gives a placeholder-linked job its real link, and adds rows it hasn't seen", () => {
  const store = openStore(fresh());
  store.addJob({ url: "tracker:row-2", company: "Old", role: "Senior Engineer", status: "submitted" });
  const out = store.importTracker([
    trow(2, { link: "https://job-boards.greenhouse.io/old/jobs/1", company: "Old", dateApplied: "2026-09-01", status: "DECLINED 2026-09-10" }),
    trow(3, { link: "https://job-boards.greenhouse.io/new/jobs/2", company: "New", dateApplied: "2026-10-02" }),
  ]);
  assert.deepEqual(out, { updated: 1, added: 1 });
  const [old, added] = store.listJobs();
  assert.equal(old.url, "https://job-boards.greenhouse.io/old/jobs/1");
  assert.equal(old.status, "rejected");
  assert.equal(added.company, "New");
  assert.equal(added.status, "submitted");
});

test("importTracker run twice matches rows by sheet row and adds nothing new", () => {
  const store = openStore(fresh());
  const rows = [trow(3, { link: "https://job-boards.greenhouse.io/new/jobs/2", company: "New", dateApplied: "2026-10-02" })];
  store.importTracker(rows);
  assert.deepEqual(store.importTracker(rows), { updated: 1, added: 0 });
  assert.equal(store.listJobs().length, 1);
});

test("rekeyJobs recomputes stored link keys, so jobs saved under older rules still match", async () => {
  const path = fresh();
  const store = openStore(path);
  const r = store.addJob({ url: "https://wellfound.com/jobs/1234567-senior-software-engineer", company: "Cadence", role: "Senior Engineer", status: "submitted" });
  assert.ok("job" in r);
  const { DatabaseSync } = await import("node:sqlite");
  new DatabaseSync(path).prepare("UPDATE jobs SET url_key = 'https://wellfound.com/jobs/1234567-senior-software-engineer'").run();
  store.rekeyJobs();
  assert.equal(store.jobByUrl("https://wellfound.com/company/cadence/jobs/1234567-senior-software-engineer")?.id, r.job.id);
});

test("importTracker matches a row's own tracker:row-N job before another job sharing its link", () => {
  const store = openStore(fresh());
  const link = "https://jobs.lever.co/inc/bbbbbbbb-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  store.addJob({ url: "tracker:row-8", company: "Inc", role: "Senior Engineer", status: "submitted" });
  store.addJob({ url: link, company: "Inc", role: "Senior Engineer", status: "submitted" });
  const out = store.importTracker([trow(8, { link, company: "Inc", dateApplied: "2026-09-20" }), trow(15, { link, company: "Inc", dateApplied: "2026-09-21" })]);
  assert.deepEqual(out, { updated: 2, added: 0 });
  assert.deepEqual(
    store.listJobs().map((j) => j.sheetRow),
    [8, 15],
  );
});
