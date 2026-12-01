// Run: node --test apps-script/
// Sample ATS email subjects and snippets; every company, person and role here is made up.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const sandbox = { module: { exports: {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "tracker-autofill.gs"), "utf8"), sandbox);
const { classifyEmail, findCompany, extractCompany, decide, declinedStatus, threadsToArchive, eventsAfter, safeToArchive, authorized } = sandbox.module.exports;

const ROWS = [
  { index: 2, company: "Kindfund", role: "Senior Software Engineer", dateApplied: "2026-09-22", status: "" },
  { index: 4, company: "Northwind Care", role: "Senior Software Engineer, Web", dateApplied: "2026-09-21", status: "DECLINED" },
  { index: 8, company: "Northwind Care", role: "Staff Software Engineer, Product", dateApplied: "2026-10-05", status: "" },
  { index: 10, company: "Kindfund", role: "Senior Softare Engineer (Fundraising)", dateApplied: "2026-09-28", status: "" },
  { index: 12, company: "Brightpath", role: "Staff Software Engineer - Member Growth & Activation", dateApplied: "2026-10-05", status: "" },
  { index: 15, company: "Northwind Care", role: "Senior Software Engineer, Product", dateApplied: "2026-10-05", status: "" },
  { index: 18, company: "Kestrel Health", role: "Senior Software Engineer, Solutions Engineering", dateApplied: "", status: "" },
  { index: 19, company: "Brightpath", role: "Senior Staff Software Engineer (Remote)", dateApplied: "", status: "" },
  { index: 28, company: "Umbra Health", role: "Senior Software Engineer, Transactions", dateApplied: "", status: "" },
  { index: 29, company: "GridCo", role: "Senior Software Engineer, Program", dateApplied: "2026-10-05", status: "" },
];

const email = (subject, from, body) => ({ subject, from, body });

test("classifies confirmation emails as applied", () => {
  const samples = [
    ["Thank you for applying to Umbra", "We're so happy you decided to apply to Umbra! Your application has been successfully submitted"],
    ["Initrode Application Confirmation", "we've received your application and appreciate you taking the time to apply"],
    ["We've received your application!", "Thank you for your interest in Docplace. We really appreciate the time you've taken to apply."],
    ["Your Summit Health Application", "Thank you for your application for Principal Software Engineer ."],
    ["Your application for Ampere Air - Senior Full stack Engineer", ""],
    ["Thank you for applying to Sprout Therapy, Jane!", "Thank you for taking the time to apply"],
  ];
  for (const [subject, body] of samples) assert.strictEqual(classifyEmail(subject, body), "applied", subject);
});

test("classifies rejections, even when they open with thanks for applying", () => {
  assert.strictEqual(
    classifyEmail(
      "Thank you for your interest in Northwind Care",
      "Thank you for applying for the Senior Software Engineer, Product opportunity at Northwind Care. After careful consideration and review of your qualifications, we regret to inform you",
    ),
    "rejected",
  );
  assert.strictEqual(classifyEmail("Update on Your GridCo Application", "Our hiring team reviewed your application and did not select it for further consideration."), "rejected");
});

test("ignores unrelated email", () => {
  assert.strictEqual(classifyEmail("[GitHub] A third-party OAuth application has been added to your account", "A third-party OAuth application was authorized"), null);
});

test("finds the company by short name in subject or sender, not loose in the body", () => {
  const companies = ROWS.map((r) => r.company);
  assert.strictEqual(findCompany(companies, "Thank you for applying to Umbra", "no-reply@ashbyhq.com", ""), "Umbra Health");
  assert.strictEqual(findCompany(companies, "Hello", "x@y.com", "Our summit team likes kestrel principles"), null);
});

test("fills the blank date on the matching row", () => {
  const r = decide(
    "applied",
    ROWS,
    email("Thank you for applying to Umbra", "no-reply@ashbyhq.com", "Your application for Senior Software Engineer, Transactions has been successfully submitted"),
  );
  assert.strictEqual(r.action, "fill-date");
  assert.strictEqual(r.row.index, 28);
});

test("a repeat confirmation for a dated row is skipped, not filled on a sibling row", () => {
  const r = decide(
    "applied",
    ROWS,
    email("Thanks for applying to Brightpath!", "no-reply@ashbyhq.com", "Thanks for applying to our Staff Software Engineer - Member Growth & Activation (Remote) role!"),
  );
  assert.strictEqual(r.action, "skip");
  assert.strictEqual(r.row.index, 12);
});

test("picks the right row among several at the same company", () => {
  const r = decide(
    "rejected",
    ROWS,
    email(
      "Thank you for your interest in Northwind Care",
      "no-reply@hire.lever.co",
      "Thank you for applying for the Senior Software Engineer, Product opportunity at Northwind Care. We regret to inform you",
    ),
  );
  assert.strictEqual(r.action, "decline");
  assert.strictEqual(r.row.index, 15);
});

test("logs instead of guessing when the email doesn't name the role", () => {
  const r = decide("rejected", ROWS, email("An update from Northwind Care", "no-reply@hire.lever.co", "We regret to inform you"));
  assert.strictEqual(r.action, "log");
});

test("a declined row is left alone", () => {
  const r = decide(
    "rejected",
    ROWS,
    email(
      "Thank you for your interest in Northwind Care",
      "no-reply@hire.lever.co",
      "Thank you for applying for the Senior Software Engineer, Web opportunity at Northwind Care. We regret to inform you",
    ),
  );
  assert.strictEqual(r.action, "skip");
});

test("single-row company with no role in the email uses that row", () => {
  const r = decide(
    "rejected",
    ROWS,
    email("Update on Your GridCo Application", "no-reply@us.greenhouse-mail.io", "Our hiring team reviewed your application and did not select it for further consideration."),
  );
  assert.strictEqual(r.action, "decline");
  assert.strictEqual(r.row.index, 29);
});

test("adds a row for a company not in the tracker", () => {
  const r = decide(
    "applied",
    ROWS,
    email("Thank you for applying to Credentia", "no-reply@us.greenhouse-mail.io", "Jane, Thanks for applying to Credentia. Your application has been received"),
  );
  assert.strictEqual(r.action, "add-row");
  assert.strictEqual(r.company, "Credentia");
});

test("adds a row for a new role at a known company", () => {
  const r = decide("applied", ROWS, email("Thanks for applying to Brightpath!", "no-reply@ashbyhq.com", "Thanks for applying to our Senior Software Engineer - Platform role!"));
  assert.strictEqual(r.action, "add-row");
  assert.strictEqual(r.company, "Brightpath");
});

test("rejection for an unknown company is logged, never added", () => {
  assert.strictEqual(decide("rejected", ROWS, email("Update", "x@acme.com", "we regret to inform you")).action, "log");
});

test("extracts company names from common subjects", () => {
  assert.strictEqual(extractCompany("Thank you for applying to Senior Software Engineer (Remote) at Kindfund"), "Kindfund");
  assert.strictEqual(extractCompany("Thank you for applying to Allegro Health"), "Allegro Health");
  assert.strictEqual(extractCompany("Your Summit Health Application"), "Summit Health");
  assert.strictEqual(extractCompany("Initrode Application Confirmation"), "Initrode");
  assert.strictEqual(extractCompany("Jane, Thank you for applying to Fernwood Health!"), "Fernwood Health");
});

test("a short email title matches a longer row title", () => {
  const rows = [{ index: 20, company: "Summit Health", role: "Principal Software Engineer (Claims Processing & Payment)", dateApplied: "", status: "" }];
  const r = decide(
    "applied",
    rows,
    email(
      "Your Summit Health Application",
      "summit@myworkday.com",
      "Thank you for your application for Principal Software Engineer . We appreciate your interest in Summit Health",
    ),
  );
  assert.strictEqual(r.action, "fill-date");
});

test("words after a comma in the title still pick the row", () => {
  const r = decide(
    "applied",
    ROWS,
    email("Thank you for your application to Northwind Care", "no-reply@hire.lever.co", "we received your application for Senior Software Engineer, Product, and we are delighted"),
  );
  assert.strictEqual(r.row.index, 15);
});

test("short company names match after a cue word in the body", () => {
  const rows = [{ index: 9, company: "Zephyr Health", role: "Staff Software Engineer, Platform", dateApplied: "", status: "" }];
  const r = decide(
    "applied",
    rows,
    email(
      "We've received your application!",
      "no-reply@ashbyhq.com",
      "Thank you for your interest in Zephyr! We have received your application for Staff Software Engineer, Platform.",
    ),
  );
  assert.strictEqual(r.action, "fill-date");
});

test("archives handled confirmations only", () => {
  const ids = threadsToArchive([
    { threadId: "filled", kind: "applied", action: "fill-date" },
    { threadId: "dup", kind: "applied", action: "skip" },
    { threadId: "new", kind: "applied", action: "add-row" },
    { threadId: "unmatched", kind: "applied", action: "log" },
    { threadId: "declined", kind: "rejected", action: "decline" },
  ]);
  assert.deepStrictEqual([...ids].sort(), ["dup", "filled", "new"]);
});

test("never archives a thread that also holds a rejection", () => {
  const ids = threadsToArchive([
    { threadId: "t1", kind: "applied", action: "skip" },
    { threadId: "t1", kind: "rejected", action: "skip" },
  ]);
  assert.strictEqual(ids.length, 0);
});

test("dates the DECLINED status with the rejection email date", () => {
  assert.strictEqual(declinedStatus("2026-10-14"), "DECLINED 2026-10-14");
});

test("a row already declined with a date is left alone", () => {
  const rows = [{ index: 12, company: "Brightpath", role: "Staff Software Engineer - Member Growth & Activation", dateApplied: "2026-10-05", status: "DECLINED 2026-10-14" }];
  const r = decide(
    "rejected",
    rows,
    email(
      "Your application to work at Brightpath",
      "no-reply@ashbyhq.com",
      "Thank you for applying to our Staff Software Engineer - Member Growth & Activation (Remote) role. Unfortunately we have decided not to move forward with your application.",
    ),
  );
  assert.strictEqual(r.action, "skip");
});

// ---------- the Guild app's inbox feed ----------

const EVENTS = [
  ["m1", "t1", "2026-10-20", "applied", "Thanks for applying to Acme", "jobs@acme.com", "We got it."],
  ["m2", "t2", "2026-10-21", "rejected", "Your application to Beta", "jobs@beta.com", "We regret to inform you."],
  ["m3", "t2", "2026-10-19", "applied", "Thanks for applying to Beta", "jobs@beta.com", "We got it."],
];

test("eventsAfter hands out the events recorded after the cursor, and the new cursor", () => {
  const all = eventsAfter(EVENTS, 0);
  assert.strictEqual(all.cursor, 3);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(all.events[0])), {
    id: "m1",
    threadId: "t1",
    date: "2026-10-20",
    kind: "applied",
    subject: "Thanks for applying to Acme",
    from: "jobs@acme.com",
    body: "We got it.",
  });
  assert.deepStrictEqual(
    eventsAfter(EVENTS, 2).events.map((e) => e.id),
    ["m3"],
  );
  assert.deepStrictEqual(eventsAfter(EVENTS, 3).events, []);
});

test("safeToArchive only archives confirmation threads, never one holding a rejection or an unknown thread", () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(safeToArchive(["t1", "t2", "tX"], EVENTS))), ["t1"]);
});

test("authorized needs the exact key, and refuses everything while no key is set", () => {
  assert.strictEqual(authorized({ key: "abc" }, "abc"), true);
  assert.strictEqual(authorized({ key: "abd" }, "abc"), false);
  assert.strictEqual(authorized({}, "abc"), false);
  assert.strictEqual(authorized({ key: "" }, ""), false);
});
