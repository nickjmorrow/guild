// Run: node --test scripts/
// Fixtures are real board responses (Oct 15 2026), trimmed to a few jobs each.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {
  addProblem,
  feedCoverage,
  fromWorkday,
  fromYc,
  inertiaProps,
  fromSmartRecruiters,
  titleCouldPass,
  slugCandidates,
  pickBoard,
  sourceYield,
  normalizeBoard,
  payTopFromText,
  classifyLocation,
  screen,
  readKnown,
  selectCandidates,
  validateRows,
  canonicalUrl,
  applyLocalConfig,
  mergeBoards,
} = require("./sweep");

const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8"));
const BRIGHTPATH = { company: "Brightpath", ats: "ashby", slug: "brightpath" };
const KESTREL = { company: "Kestrel Health", ats: "greenhouse", slug: "kestrelhealth" };
const FERNWOOD = { company: "Fernwood Health", ats: "lever", slug: "fernwood" };
const NOW = new Date("2026-10-15T20:00:00Z");

const TRACKER = [
  ["Link", "Company", "Role", "Date Applied", "Status", "Tier/Fit", "Comp", "Location/Remote", "Notes", "Glassdoor", "What they do"],
  [
    "https://jobs.ashbyhq.com/brightpath/00000000-0000-4000-8000-000000000004",
    "Brightpath",
    "Staff Software Engineer - Growth Platform",
    "2026-10-05",
    "DECLINED",
    "",
    "",
    "",
    "",
    "4.2",
    "",
  ],
  [
    "https://jobs.ashbyhq.com/brightpath/d6b330b2",
    "Brightpath",
    "Sr. Software Engineer - Partner Integrations (Remote)",
    "",
    "",
    "",
    "",
    "",
    "Also open: Sr. SWE - Platform https://jobs.ashbyhq.com/brightpath/0ae1244b. Found 2026-10-15",
    "4.2",
    "",
  ],
  ["Job Application for X", "Quietude", "Senior Full Stack Engineer", "", "Not a fit - company", "", "", "", "", "3.2", ""],
];

test("normalizes each ATS into the same shape", () => {
  const brightpath = normalizeBoard(BRIGHTPATH, fixture("ashby-brightpath.json"));
  const staff = brightpath.find((j) => j.title.startsWith("Staff Software Engineer"));
  assert.strictEqual(staff.url, "https://jobs.ashbyhq.com/brightpath/00000000-0000-4000-8000-000000000004");
  assert.strictEqual(staff.location, "Remote - United States");
  assert.strictEqual(staff.isRemote, true);
  assert.strictEqual(staff.payTopUsd, 240000);
  assert.strictEqual(staff.payText, "$192,000-$240,000");

  const kestrel = normalizeBoard(KESTREL, fixture("greenhouse-kestrelhealth.json"));
  assert.ok(kestrel.every((j) => j.url.startsWith("https://job-boards.greenhouse.io/kestrelhealth/jobs/")));
  assert.ok(kestrel[0].text.length > 200 && !/<p>|&lt;/.test(kestrel[0].text), "content becomes plain text");

  const fernwood = normalizeBoard(FERNWOOD, fixture("lever-fernwood.json"));
  const fullStack = fernwood.find((j) => j.title === "Senior Software Engineer, Full-Stack");
  assert.strictEqual(fullStack.payTopUsd, 210000);
  assert.strictEqual(classifyLocation(fullStack), "ok");
});

test("reads the top of the highest base range in posting text", () => {
  assert.strictEqual(payTopFromText("The base salary range is $176,000 - $220,000; Zone 1: $202,400—$253,000."), 253000);
  assert.strictEqual(payTopFromText("Salary: $192K – $240K, no bonus"), 240000);
  assert.strictEqual(payTopFromText("$130,000 to $170,000 per year"), 170000);
  assert.strictEqual(payTopFromText("$45 - $60 per hour"), null);
  assert.strictEqual(payTopFromText("Competitive salary and equity"), null);
});

test('classifies location: remote US passes, elsewhere fails, bare "Remote" is unclear', () => {
  assert.strictEqual(classifyLocation({ location: "Remote - United States", isRemote: true }), "ok");
  assert.strictEqual(classifyLocation({ location: "Remote, USA", isRemote: true }), "ok");
  assert.strictEqual(classifyLocation({ location: "US (Remote); New York City", isRemote: true }), "ok");
  assert.strictEqual(classifyLocation({ location: "Springfield, Illinois, United States", isRemote: false }), "reject");
  assert.strictEqual(classifyLocation({ location: "Americas (US, Canada, Latin America)", isRemote: true }), "ok");
  assert.strictEqual(classifyLocation({ location: "Remote", isRemote: true }), "unclear");
  assert.strictEqual(classifyLocation({ location: "Remote; New York, NY", isRemote: true }), "unclear");
  assert.strictEqual(classifyLocation({ location: "New York, NY", isRemote: false }), "reject");
  assert.strictEqual(classifyLocation({ location: "Remote - London", isRemote: true }), "reject");
  assert.strictEqual(classifyLocation({ location: "Tokyo", isRemote: false }), "reject");
  assert.strictEqual(classifyLocation({ location: "London, UK", isRemote: true }), "reject");
});

test("screens out by title, location and pay, but leaves duties to the model", () => {
  const job = (title, extra = {}) => ({ title, location: "Remote - United States", isRemote: true, payTopUsd: null, text: "", ...extra });
  assert.strictEqual(screen(job("Senior Software Engineer, Full-Stack")), null);
  assert.strictEqual(screen(job("Senior Software Engineer, Solutions Engineering")), null);
  assert.strictEqual(screen(job("Senior Design Engineer")), null);
  assert.strictEqual(screen(job("Software Engineer II")), "not senior engineering");
  assert.strictEqual(screen(job("Senior Engineering Manager")), "manager/exec title");
  assert.strictEqual(screen(job("Staff ML Engineer")), "excluded role type");
  assert.strictEqual(screen(job("Senior Site Reliability Engineer")), "excluded role type");
  assert.strictEqual(screen(job("Senior Solutions Engineer")), "excluded role type");
  assert.strictEqual(screen(job("Senior iOS Engineer")), "excluded role type");
  assert.strictEqual(screen(job("Senior Software Engineer - Infrastructure")), "excluded role type");
  assert.strictEqual(screen(job("Senior Platform Engineer")), "excluded role type");
  assert.strictEqual(screen(job("Senior Software Engineer, Marketing Platform")), null);
  assert.strictEqual(screen(job("Staff Software Engineer, AI/ML")), "excluded role type");
  assert.strictEqual(screen(job("Sr. Staff Engineer - Applied AI, Customer")), null);
  assert.strictEqual(screen(job("Senior Software Engineer", { location: "Hybrid NYC", isRemote: false })), "location");
  assert.strictEqual(screen(job("Senior Software Engineer", { payTopUsd: 145000 })), "pay below floor");
  assert.strictEqual(screen(job("Senior Software Engineer", { text: "Base pay: $120,000 - $149,999" })), "pay below floor");
  assert.strictEqual(screen(job("Senior Software Engineer", { payTopUsd: 150000 })), null);
});

test("skips tracked roles by link, by Notes link, by company + role, and blocked companies", () => {
  const known = readKnown({ values: TRACKER });
  const jobs = [
    {
      company: "Brightpath",
      url: "https://jobs.ashbyhq.com/brightpath/00000000-0000-4000-8000-000000000004/application",
      title: "Staff Software Engineer - Growth Platform (Remote)",
    },
    { company: "Brightpath", url: "https://jobs.ashbyhq.com/brightpath/0ae1244b", title: "Sr. Software Engineer - Platform (Remote)" },
    { company: "Brightpath", url: "https://jobs.ashbyhq.com/brightpath/new-url", title: "Senior Software Engineer - Partner Integrations" },
    { company: "Quietude", url: "https://jobs.ashbyhq.com/quietude/x", title: "Staff Software Engineer" },
    { company: "Brightpath", url: "https://jobs.ashbyhq.com/brightpath/fresh", title: "Senior Software Engineer - Customer Services" },
  ].map((j) => ({ ...j, location: "Remote - United States", isRemote: true, payTopUsd: 200000, text: "", postedAt: "2026-10-10T00:00:00Z" }));
  const { candidates, counts } = selectCandidates([{ board: BRIGHTPATH, jobs }], { known, seen: { postings: {} }, now: NOW });
  assert.deepStrictEqual(
    candidates.map((c) => c.url),
    ["https://jobs.ashbyhq.com/brightpath/fresh"],
  );
  assert.strictEqual(counts[0].tracked, 4);
  assert.strictEqual(candidates[0].age_days, 5);
});

test("skips roles in the seen ledger unless asked to include them", () => {
  const jobs = normalizeBoard(BRIGHTPATH, fixture("ashby-brightpath.json"));
  const all = selectCandidates([{ board: BRIGHTPATH, jobs }], { known: null, seen: { postings: {} }, now: NOW }).candidates;
  assert.ok(all.length >= 2, "fixture has several senior engineering roles");
  const seen = { postings: { [canonicalUrl(all[0].url)]: { verdict: "rejected", reason: "Glassdoor" } } };
  const after = selectCandidates([{ board: BRIGHTPATH, jobs }], { known: null, seen, now: NOW });
  assert.strictEqual(after.candidates.length, all.length - 1);
  assert.strictEqual(after.counts[0].seen, 1);
  const included = selectCandidates([{ board: BRIGHTPATH, jobs }], { known: null, seen, includeSeen: true, now: NOW }).candidates;
  assert.strictEqual(included.find((c) => c.url === all[0].url).seen.verdict, "rejected");
});

test("keeps the gh_jid that tells company-hosted Greenhouse links apart", () => {
  const first = canonicalUrl("https://www.examplecare.test/careers/open-positions?gh_jid=6219621004");
  assert.notStrictEqual(first, canonicalUrl("https://www.examplecare.test/careers/open-positions?gh_jid=6219638004"));
  assert.strictEqual(first, canonicalUrl("https://www.examplecare.test/careers/open-positions?utm_source=x&gh_jid=6219621004"));
  assert.strictEqual(canonicalUrl("https://jobs.ashbyhq.com/brightpath/abc/application?src=li"), "https://jobs.ashbyhq.com/brightpath/abc");
});

test("validates appended rows against the tracker rules", () => {
  const good = [
    "https://jobs.ashbyhq.com/x/1",
    "Umbra Health",
    "Senior Software Engineer",
    "",
    "",
    "Strong fit",
    "$172,000-$195,000",
    "This is a fully remote role within the United States",
    "Healthcare pricing. Found 2026-10-15",
    "4.7 (26)",
    "Shows what hospitals charge.",
  ];
  assert.deepStrictEqual(validateRows([good]), []);
  assert.deepStrictEqual(validateRows([[...good.slice(0, 6), "Not posted", ...good.slice(7)]]), []);
  const bad = [...good];
  bad[3] = "2026-10-15";
  bad[6] = "$120,000-$140,000";
  bad[9] = "";
  bad[10] = "";
  const errors = validateRows([bad]);
  assert.strictEqual(errors.length, 4, errors.join("\n"));
  assert.ok(errors.some((e) => /below the \$150000 floor/.test(e)));
  assert.ok(validateRows([[...good.slice(0, 7), "Hybrid, New York", ...good.slice(8)]])[0].includes("Location/Remote"));
  const withGlassdoor = (value) => [...good.slice(0, 9), value, good[10]];
  for (const ok of ["4.2 (334)", "4.0 (24, unverified)", "3.5 (1,203)", "None found", "Not verified"]) assert.deepStrictEqual(validateRows([withGlassdoor(ok)]), [], ok);
  for (const bad of ["4", "4.2", "4.3 (unverified)", "Unverified"]) assert.strictEqual(validateRows([withGlassdoor(bad)]).length, 1, bad);
});

test("counts rows, applications and interviews per source from Notes", () => {
  const rows = [
    ["Link", "Company", "Role", "Date Applied", "Status", "Notes"],
    ["a", "Fernwood Health", "Senior SWE", "2026-10-15", "", "Remote. Source: General Catalyst board + HN Who is hiring Oct 2026. Found 2026-10-12"],
    ["b", "Brightpath", "Sr. SWE", "", "", "Source: Watchlist careers page + Built In. Found 2026-10-15"],
    ["c", "Waypoint", "Senior SWE", "2026-10-02", "Phone screen 2026-10-07", "Recruiter call"],
  ];
  assert.deepStrictEqual(sourceYield(rows), {
    "general-catalyst": { rows: 1, applied: 1, interviewing: 0 },
    "hn-who-is-hiring": { rows: 1, applied: 1, interviewing: 0 },
    "ats-boards": { rows: 1, applied: 0, interviewing: 0 },
    "builtin-local": { rows: 1, applied: 0, interviewing: 0 },
    "not recorded": { rows: 1, applied: 1, interviewing: 1 },
  });
});

test("guesses ATS slugs from a company name", () => {
  assert.deepStrictEqual(slugCandidates("Oak Street Health"), ["oakstreethealth", "oak-street-health", "oakstreet", "oak-street"]);
  assert.deepStrictEqual(slugCandidates("Brightpath"), ["brightpath"]);
  assert.ok(slugCandidates("Example.org").includes("example"), "drops a domain suffix");
  assert.ok(slugCandidates("Example.org").includes("exampleorg"), "keeps the domain-joined form");
  assert.deepStrictEqual(slugCandidates("Acme PBC"), ["acmepbc", "acme-pbc", "acme"], "tries the name with and without a corporate suffix");
  assert.deepStrictEqual(slugCandidates("Women's Health & Partners"), ["womenshealthandpartners", "womens-health-and-partners"]);
});

test("picks the board with the most open jobs when a company is on several", () => {
  const found = [
    { ats: "lever", slug: "acme", jobs: 2 },
    { ats: "ashby", slug: "acme", jobs: 14 },
    { ats: "greenhouse", slug: "acmehealth", jobs: 14 },
  ];
  assert.deepStrictEqual(pickBoard(found), { ats: "ashby", slug: "acme", jobs: 14 });
  assert.strictEqual(pickBoard([]), null);
});

test("keeps unlevelled titles when the posting asks for 5+ years, drops explicit junior/mid levels", () => {
  const job = (title, text) => ({ title, location: "Remote - United States", isRemote: true, payTopUsd: null, text });
  assert.strictEqual(screen(job("Software Engineer", "You have 6+ years of experience building web apps.")), null);
  assert.strictEqual(screen(job("Member of Technical Staff", "We expect 7+ years of professional experience.")), null);
  assert.strictEqual(screen(job("Lead Software Engineer", "8+ years of experience shipping product.")), null);
  assert.strictEqual(screen(job("Product Engineer", "At least 5 years of experience as an engineer.")), null);
  assert.strictEqual(screen(job("Software Engineer III", "5+ years of experience.")), null);
  assert.strictEqual(screen(job("Software Engineer", "2+ years of experience. 401(k) after 10 years? no.")), "not senior engineering");
  assert.strictEqual(screen(job("Software Engineer", "A great team.")), "not senior engineering");
  assert.strictEqual(screen(job("Software Engineer II", "6+ years of experience.")), "not senior engineering");
  assert.strictEqual(screen(job("Software Engineer I", "5+ years of experience.")), "not senior engineering");
  assert.strictEqual(screen(job("Mid-level Software Engineer", "5+ years of experience.")), "not senior engineering");
});

test("does not exclude full-stack or frontend titles for platform/security wording", () => {
  const job = (title) => ({ title, location: "Remote - United States", isRemote: true, payTopUsd: null, text: "" });
  assert.strictEqual(screen(job("Senior Full-Stack Platform Engineer")), null);
  assert.strictEqual(screen(job("Staff Frontend UX Platform Engineer")), null);
  assert.strictEqual(screen(job("Senior Software Engineer - Infrastructure")), "excluded role type");
  for (const title of [
    "Senior Quality Assurance Engineer",
    "Senior DevSecOps Engineer",
    "Senior Research Engineer",
    "Senior Analytics Engineer",
    "Staff IT Engineer",
    "Sr. Forward Deployed Engineer",
    "Member of Technical Staff, Research Science",
    "Senior AI Engineer, MLOps & Distributed Systems",
    "Senior Supplier Quality Engineer",
    "Senior Energy Storage Engineer",
  ]) {
    assert.strictEqual(screen(job(title)), "excluded role type", title);
  }
});

test('sends remote-flagged city postings, bare "United States" and remote wording in the text to the model', () => {
  assert.strictEqual(classifyLocation({ location: "San Francisco-HQ", isRemote: true }), "unclear");
  assert.strictEqual(classifyLocation({ location: "United States", isRemote: false }), "unclear");
  assert.strictEqual(classifyLocation({ location: "San Francisco, CA, OR Anywhere in the Continental U.S.", isRemote: false }), "ok");
  assert.strictEqual(classifyLocation({ location: "Denver, CO", isRemote: false, text: "This is a fully remote role open to candidates anywhere in the US." }), "unclear");
  assert.strictEqual(classifyLocation({ location: "New York, NY", isRemote: false, text: "In office 3 days a week. Remote work stipend." }), "reject");
  assert.strictEqual(classifyLocation({ location: "Bengaluru-HQ", isRemote: true }), "reject");
  assert.strictEqual(classifyLocation({ location: "Remote - Canada", isRemote: true }), "reject");
  assert.strictEqual(classifyLocation({ location: "Remote - Greece", isRemote: true }), "reject");
  assert.strictEqual(classifyLocation({ location: "Guangdong", isRemote: true }), "reject");
  assert.strictEqual(classifyLocation({ location: "Boston, MA", isRemote: false, text: "Join our small, remote team of engineers." }), "unclear");
});

test("normalizes Workday and SmartRecruiters job details into the same shape", () => {
  const summit = fromWorkday("Summit Health", fixture("workday-summit-job.json").jobPostingInfo);
  assert.strictEqual(summit.url, "https://summit.wd1.myworkdayjobs.com/Summit/job/Remote-USA/Medical-Economist_R3769");
  assert.strictEqual(summit.title, "Medical Economist");
  assert.strictEqual(summit.location, "Remote USA");
  assert.strictEqual(summit.isRemote, true);
  assert.strictEqual(classifyLocation(summit), "ok");
  assert.ok(summit.text.length > 200 && !/<p>/.test(summit.text), "description becomes plain text");

  const fitwell = fromSmartRecruiters("Fitwell", fixture("smartrecruiters-fitwell-job.json"));
  assert.strictEqual(fitwell.url, "https://jobs.smartrecruiters.com/Fitwell/700000000000001-personal-trainer-main-street");
  assert.strictEqual(fitwell.location, "San Francisco, CA, United States");
  assert.strictEqual(fitwell.isRemote, false);
  assert.strictEqual(fitwell.country, "US");
  assert.strictEqual(fitwell.postedAt, "2026-10-21T20:40:11.311Z");
  assert.ok(fitwell.text.length > 100 && !/<p>/.test(fitwell.text));
});

test("fetches details only for titles that could pass the screen", () => {
  assert.strictEqual(titleCouldPass("Senior Software Engineer"), true);
  assert.strictEqual(titleCouldPass("Software Engineer"), true, "level is decided from the description");
  assert.strictEqual(titleCouldPass("Medical Economist"), false);
  assert.strictEqual(titleCouldPass("Engineering Manager"), false);
  assert.strictEqual(titleCouldPass("Senior Site Reliability Engineer"), false);
  assert.strictEqual(titleCouldPass("Software Engineer II"), false);
});

test("reports how many recent browser-found rows come from companies the feed already reads", () => {
  const header = ["Link", "Company", "Role", "Date Applied", "Status", "Notes"];
  const rows = [
    header,
    ["https://a", "Brightpath", "Senior SWE", "", "", "Source: Wellfound. Found 2026-10-20"],
    ["https://b", "NextVisit", "Senior SWE", "", "", "Source: techjobsforgood. Found 2026-10-19"],
    ["https://c", "Kestrel Health", "Staff SWE", "", "", "Source: company Greenhouse board. Found 2026-10-20"],
    ["https://d", "Fernwood Health", "Senior SWE", "", "", "Source: HN Who is hiring. Found 2026-10-01"],
  ];
  const boards = [{ company: "Brightpath" }, { company: "Kestrel Health" }, { company: "Fernwood Health" }];
  const result = feedCoverage(rows, boards, { since: "2026-10-14" });
  assert.deepStrictEqual(
    result.covered.map((r) => r.company),
    ["Brightpath"],
  );
  assert.deepStrictEqual(
    result.missing.map((r) => r.company),
    ["NextVisit"],
  );
});

test("fromYc: a Y Combinator posting becomes a job, with its experience ask and pay readable by screen", () => {
  const now = new Date("2026-10-27T12:00:00Z");
  const job = fromYc(fixture("yc-acmefreight-job.json"), now);
  assert.equal(job.company, "AcmeFreight");
  assert.equal(job.url, "https://www.ycombinator.com/companies/acmefreight/jobs/AbCd123-ai-engineer");
  assert.equal(job.title, "AI Engineer");
  assert.equal(job.isRemote, true);
  assert.equal(job.payTopUsd, 190000);
  assert.equal(job.payText, "$130K - $190K");
  assert.equal(job.postedAt.slice(0, 10), "2026-09-30");
  assert.match(job.text, /6\+ years of experience/);
  assert.match(job.text, /About AcmeFreight/);
  assert.equal(classifyLocation(job), "ok");
});

test("fromYc: posted ages in words become dates, and unknown ones become null", () => {
  const now = new Date("2026-10-27T12:00:00Z");
  const posted = (createdAt) => fromYc({ ...fixture("yc-acmefreight-job.json"), createdAt }, now).postedAt?.slice(0, 10) ?? null;
  assert.equal(posted("about 14 hours"), "2026-10-27");
  assert.equal(posted("about 2 months"), "2026-08-28");
  assert.equal(posted("over 1 year"), "2025-10-27");
  assert.equal(posted("someday"), null);
});

test('fromYc: "Any (new grads ok)" asks for no years, so an unlevelled title is screened out', () => {
  const job = fromYc({ ...fixture("yc-acmefreight-job.json"), title: "Software Engineer", minExperience: "Any (new grads ok)", description: "Build things." });
  assert.equal(screen(job), "not senior engineering");
});

test("inertiaProps reads the JSON a YC page keeps in data-page", () => {
  const html = '<div id="app" data-page="{&quot;component&quot;:&quot;X&quot;,&quot;props&quot;:{&quot;jobPostings&quot;:[{&quot;title&quot;:&quot;A &amp; B&quot;}]}}"></div>';
  assert.deepEqual(inertiaProps(html), { jobPostings: [{ title: "A & B" }] });
  assert.throws(() => inertiaProps("<html></html>"), /data-page/);
});

test('fromYc: "Remote" limited to cities is unclear, remote by country is ok', () => {
  const at = (location) => classifyLocation(fromYc({ ...fixture("yc-acmefreight-job.json"), location }));
  assert.equal(at("Berkeley, CA, US / San Francisco, CA, US / Remote (Berkeley, CA, US; San Francisco, CA, US)"), "unclear");
  assert.equal(at("US / CA / Remote (US; CA)"), "ok");
  assert.equal(at("Remote"), "unclear");
  assert.equal(at("Springfield, IL, US / Remote (Springfield, IL, US)"), "unclear");
  applyLocalConfig({ homeArea: "\\b(springfield|il)\\b" });
  try {
    assert.equal(at("Springfield, IL, US / Remote (Springfield, IL, US)"), "ok");
  } finally {
    applyLocalConfig({});
  }
});

test("fromYc: HTML entities left in a description are decoded", () => {
  const job = fromYc({ ...fixture("yc-acmefreight-job.json"), description: "We&#x27;re building R&amp;D tools &#8212; fast." });
  assert.match(job.text, /We're building R&D tools — fast\./);
});

test("selectCandidates lists a posting found on two boards once", () => {
  const BRIGHTPATH = { company: "Brightpath", ats: "ashby", slug: "brightpath" };
  const job = fromYc({ ...fixture("yc-acmefreight-job.json"), title: "Senior Software Engineer" });
  const boards = [
    { board: { ...BRIGHTPATH, company: "Y Combinator jobs", ats: "yc" }, jobs: [job] },
    { board: { ...BRIGHTPATH, company: "Y Combinator jobs", ats: "yc" }, jobs: [job] },
  ];
  const { candidates } = selectCandidates(boards, { known: null, seen: { postings: {} } });
  assert.equal(candidates.length, 1);
});

test("feedCoverage treats Y Combinator rows as feed-found, not browser-found", () => {
  const rows = [
    ["Link", "Company", "Role", "Date Applied", "Status", "Tier/Fit", "Comp", "Location/Remote", "Notes"],
    ["https://x", "AcmeFreight", "AI Engineer", "", "", "", "", "", "Source: Y Combinator jobs. Found 2026-10-27"],
  ];
  assert.deepEqual(feedCoverage(rows, [], { since: "2026-10-20" }), { covered: [], missing: [] });
});

test("addProblem appends to the run and keeps the board counts", () => {
  const run = { fetchedAt: "2026-10-28T13:00:00.000Z", counts: [{ company: "A", error: "HTTP 404" }], candidates: [] };
  const once = addProblem(run, "wellfound", "signed out", "2026-10-28T13:05:00.000Z");
  const twice = addProblem(once, "glassdoor", "Acme check", "2026-10-28T13:06:00.000Z");
  assert.deepEqual(
    twice.problems.map((p) => p.source),
    ["wellfound", "glassdoor"],
  );
  assert.equal(twice.counts[0].error, "HTTP 404");
  assert.equal(run.problems, undefined);
});

test("a configured home area also passes on-site roles there, and validateRows accepts its wording", () => {
  const row = ["https://x.test/1", "Acme", "Sr. SWE", "", "", "A", "Not posted", "Hybrid, Springfield IL", "Found 2026-10-15", "None found", "Makes things."];
  try {
    assert.ok(validateRows([row]).some((e) => /home-area wording/.test(e)));
    applyLocalConfig({ homeArea: "\\b(springfield|il)\\b" });
    assert.strictEqual(classifyLocation({ location: "Springfield, Illinois, United States", isRemote: false }), "ok");
    assert.deepStrictEqual(validateRows([row]), []);
  } finally {
    applyLocalConfig({});
  }
  assert.strictEqual(classifyLocation({ location: "Springfield, Illinois, United States", isRemote: false }), "reject");
});

test("mergeBoards keeps the local order first and adds only the shared boards it lacks", () => {
  const local = [
    { company: "Zeta", ats: "ashby", slug: "zeta" },
    { company: "Acme", ats: "lever", slug: "Acme" },
  ];
  const shared = [
    { company: "Acme", ats: "lever", slug: "acme" },
    { company: "Beta", ats: "greenhouse", slug: "beta" },
  ];
  assert.deepStrictEqual(
    mergeBoards(local, shared).map((b) => b.company),
    ["Zeta", "Acme", "Beta"],
  );
});
