// Run: node --test scripts/
const test = require("node:test");
const assert = require("node:assert");
const { hcWorkdaySlug, hcBoard, hcSkipReason, hcIsSeniorTitle, hcShouldStop, hcWindowDays, HC_QUERIES, HC_HEALTHCARE_INDUSTRIES } = require("./hiringcafe-crawl");
const { hiringCafeConfig, importHiringCafe, readKnown, screen } = require("./sweep");

const CONFIG = hiringCafeConfig("2026-10-28");

// Shaped like a HiringCafe ssrHit (2026-11-04), trimmed to the fields the crawl reads.
function hit({
  title = "Senior Full Stack Engineer",
  published = "2026-11-03T12:00:00Z",
  countries = ["US"],
  states = [],
  max = 200000,
  industries = ["Software & SaaS"],
  source = "ashby",
  token = "acme",
  url = "https://jobs.ashbyhq.com/acme/1",
} = {}) {
  return {
    job_information: { title },
    apply_url: url,
    source,
    board_token: token,
    v5_processed_job_data: {
      company_name: "Acme",
      estimated_publish_date: published,
      workplace_countries: countries,
      workplace_states: states,
      yearly_min_compensation: 150000,
      yearly_max_compensation: max,
      requirements_summary: "React",
    },
    attributed_org_card: { industries },
  };
}

test("keeps a recent senior US full-stack hit", () => {
  assert.strictEqual(hcSkipReason(hit(), CONFIG), null);
});

test("skips hits outside the window, outside the US, or with states that exclude Illinois", () => {
  assert.strictEqual(hcSkipReason(hit({ published: "2026-10-20T00:00:00Z" }), CONFIG), "old");
  assert.strictEqual(hcSkipReason(hit({ countries: ["CA"] }), CONFIG), "not US");
  assert.strictEqual(hcSkipReason(hit({ states: ["Texas", "Florida"] }), CONFIG), "states exclude IL");
  assert.strictEqual(hcSkipReason(hit({ states: ["Illinois, US", "Minnesota, US"] }), CONFIG), null);
});

test("uses sweep.js title rules: managers and excluded types out, full-stack exceptions in", () => {
  assert.strictEqual(hcSkipReason(hit({ title: "Engineering Manager" }), CONFIG), "title");
  assert.strictEqual(hcSkipReason(hit({ title: "Senior Site Reliability Engineer" }), CONFIG), "title");
  assert.strictEqual(hcSkipReason(hit({ title: "Senior Security Engineer, Full Stack" }), CONFIG), null);
});

test("skips forward-deployed titles, hyphenated or marked full-stack", () => {
  assert.strictEqual(hcSkipReason(hit({ title: "Forward-Deployed Engineer" }), CONFIG), "title");
  assert.strictEqual(hcSkipReason(hit({ title: "Senior Forward Deployed Engineer (Full-Stack)" }), CONFIG), "title");
});

test("other-ATS roles need a Senior title, not Staff or above", () => {
  assert.strictEqual(hcIsSeniorTitle("Sr. Software Engineer (.NET), Communications", CONFIG), true);
  assert.strictEqual(hcIsSeniorTitle("Software Engineer", CONFIG), false);
  assert.strictEqual(hcIsSeniorTitle("Senior Principal Software Engineer", CONFIG), false);
  assert.strictEqual(hcIsSeniorTitle("Staff Full-Stack Software Engineer", CONFIG), false);
});

test("decodes URL-encoded board tokens", () => {
  assert.deepStrictEqual(hcBoard(hit({ token: "acme%20platform%20inc" })), { ats: "ashby", slug: "acme platform inc" });
});

test("skips pay below the floor and no-go industries", () => {
  assert.strictEqual(hcSkipReason(hit({ max: 145000 }), CONFIG), "pay");
  assert.strictEqual(hcSkipReason(hit({ max: null }), CONFIG), null);
  assert.strictEqual(hcSkipReason(hit({ industries: ["Casinos & Gaming"] }), CONFIG), "no-go industry");
  assert.strictEqual(hcSkipReason(hit({ industries: ["Software & SaaS", "Aerospace & Defense Manufacturing"] }), CONFIG), "no-go industry");
  assert.strictEqual(hcSkipReason(hit({ industries: ["Video Games"] }), CONFIG), null);
});

test("maps hits to feed boards, including Workday sites", () => {
  assert.deepStrictEqual(hcBoard(hit({ source: "grnhse", token: "billcom" })), { ats: "greenhouse", slug: "billcom" });
  assert.deepStrictEqual(hcBoard(hit({ source: "workday", url: "https://acmehomes.wd5.myworkdayjobs.com/acmehomes_group_external/job/Remote-USA/X_P1" })), {
    ats: "workday",
    slug: "acmehomes.wd5.myworkdayjobs.com/acmehomes_group_external",
  });
  assert.strictEqual(hcWorkdaySlug("https://acme.wd1.myworkdayjobs.com/en-US/External/job/X"), "acme.wd1.myworkdayjobs.com/External");
  assert.strictEqual(hcBoard(hit({ source: "icims2" })), null);
});

test("stops after two mostly-old pages in a row, not one", () => {
  assert.strictEqual(hcShouldStop([0.7, 0.05]), false);
  assert.strictEqual(hcShouldStop([0.7, 0.05, 0.4]), false);
  assert.strictEqual(hcShouldStop([0.7, 0.05, 0.02]), true);
});

const RESULT = {
  status: "done",
  queries: [{ query: "senior software engineer", payFilter: true, pages: 12, hits: 1000, kept: 80, ended: "past the date window", error: null }],
  boards: [
    { company: "Acmehomes", ats: "workday", slug: "acmehomes.wd5.myworkdayjobs.com/Acmehomes_Group_External" },
    { company: "Acme", ats: "ashby", slug: "acme" },
    { company: "Acme", ats: "ashby", slug: "ACME" },
  ],
  others: [
    { company: "GitHub", title: "Senior Software Engineer", url: "https://www.github.careers/jobs/6624/job", source: "icims", states: [] },
    { company: "Indeed", title: "Senior Software Engineer", url: "https://careers-indeed.icims.com/jobs/48132/x/job", source: "icims2", states: [] },
  ],
};
const BOARDS = [{ company: "Acmehomes", ats: "workday", slug: "acmehomes.wd5.myworkdayjobs.com/acmehomes_group_external" }];
const KNOWN = readKnown([
  ["Link", "Company", "Role", "Date Applied", "Status", "Notes"],
  ["https://careers-indeed.icims.com/jobs/48132/x/job", "Indeed", "Senior Software Engineer", "", "", ""],
]);

test("import adds only boards not already listed (case-insensitive) and drops tracked or seen roles", () => {
  const seen = { postings: {}, sources: {} };
  const { newBoards, others, problems } = importHiringCafe(RESULT, BOARDS, { known: KNOWN, seen });
  assert.deepStrictEqual(newBoards, [{ company: "Acme", ats: "ashby", slug: "acme", source: "hiring-cafe" }]);
  assert.deepStrictEqual(
    others.map((o) => o.company),
    ["GitHub"],
  );
  assert.deepStrictEqual(problems, []);
  const seenGithub = { postings: { "https://www.github.careers/jobs/6624/job": { verdict: "unclear" } }, sources: {} };
  assert.deepStrictEqual(importHiringCafe(RESULT, BOARDS, { known: KNOWN, seen: seenGithub }).others, []);
});

test("import reports a throttled query, a page cap and an unfinished crawl as problems", () => {
  const partial = {
    ...RESULT,
    status: "running",
    queries: [
      { query: "senior full stack engineer", payFilter: false, pages: 3, error: "page 3: Unexpected token '<'" },
      { query: "senior software engineer", payFilter: true, pages: 40, ended: "page cap (40)", error: null },
    ],
  };
  const { problems } = importHiringCafe(partial, BOARDS, { known: KNOWN, seen: { postings: {} } });
  assert.strictEqual(problems.length, 3);
  assert.match(problems[0], /status "running"/);
  assert.match(problems[1], /stopped at page 3/);
  assert.match(problems[2], /page cap/);
});

test("the feed screen also drops forward-deployed roles marked full-stack", () => {
  const job = { title: "Senior Forward-Deployed Engineer (Full-Stack)", location: "Remote - US", isRemote: true, text: "" };
  assert.strictEqual(screen(job), "excluded role type");
});

test("import rejects anything that is not a crawl result", () => {
  assert.throws(() => importHiringCafe({ hits: [] }, BOARDS, { known: KNOWN, seen: { postings: {} } }), /expected the crawl result/);
});

test("one query reads every healthcare industry, whatever the title wording", () => {
  const health = HC_QUERIES.filter((q) => q.industries);
  assert.equal(health.length, 1);
  assert.deepEqual(health[0].industries, HC_HEALTHCARE_INDUSTRIES);
  assert.ok(HC_HEALTHCARE_INDUSTRIES.includes("Behavioral & Mental Health"));
  assert.ok(!HC_HEALTHCARE_INDUSTRIES.includes("Insurance"), "general insurance is not healthcare");
});

test("the date window follows since, so a backfill can reach further back", () => {
  const now = new Date("2026-11-04T15:00:00Z");
  assert.equal(hcWindowDays("2026-10-28", now), 9);
  assert.equal(hcWindowDays("2026-09-05", now), 62);
  assert.equal(hcWindowDays("2026-11-05", now), 1);
});
