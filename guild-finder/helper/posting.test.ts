import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePostingUrl, fetchPosting, jobPageUrl } from "./posting.ts";

/** A fake fetch that answers each URL from a table and records what was asked. */
function fakeFetch(table: Record<string, { status?: number; body: unknown }>) {
  const asked: string[] = [];
  const fn = (async (url: string) => {
    asked.push(url);
    const hit = table[url];
    if (!hit) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 });
  }) as unknown as typeof fetch;
  return { fn, asked };
}

test("parsePostingUrl recognizes Greenhouse, Ashby and Lever job URLs", () => {
  assert.deepEqual(parsePostingUrl("https://job-boards.greenhouse.io/acme/jobs/123"), { ats: "greenhouse", board: "acme", id: "123" });
  assert.deepEqual(parsePostingUrl("https://boards.greenhouse.io/acme/jobs/123?gh_src=x"), { ats: "greenhouse", board: "acme", id: "123" });
  assert.deepEqual(parsePostingUrl("https://jobs.ashbyhq.com/acme/0f1e2d3c-aaaa-bbbb-cccc-111122223333/application"), {
    ats: "ashby",
    board: "acme",
    id: "0f1e2d3c-aaaa-bbbb-cccc-111122223333",
  });
  assert.deepEqual(parsePostingUrl("https://jobs.lever.co/acme/9a8b7c6d-aaaa-bbbb-cccc-111122223333/apply"), {
    ats: "lever",
    board: "acme",
    id: "9a8b7c6d-aaaa-bbbb-cccc-111122223333",
  });
  assert.equal(parsePostingUrl("https://wellfound.com/jobs/4120473-senior-software-engineer"), null);
});

test("Greenhouse: role, company, plain-text description and mapped questions", async () => {
  const { fn, asked } = fakeFetch({
    "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true": {
      body: {
        title: "Senior Software Engineer",
        company_name: "Acme Health",
        content: "&lt;p&gt;Build &amp;amp; ship care tools.&lt;/p&gt;",
        questions: [
          { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text" }] },
          { label: "Why Acme?", required: false, fields: [{ name: "question_1", type: "textarea" }] },
          {
            label: "Pronouns",
            required: false,
            fields: [
              {
                name: "question_2",
                type: "multi_value_single_select",
                values: [
                  { label: "he/him", value: 1 },
                  { label: "she/her", value: 2 },
                ],
              },
            ],
          },
          { label: "Resume/CV", required: true, fields: [{ name: "resume", type: "input_file" }] },
        ],
      },
    },
  });
  const p = await fetchPosting("https://job-boards.greenhouse.io/acme/jobs/123", fn);
  assert.equal(asked[0], "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true");
  assert.equal(p?.role, "Senior Software Engineer");
  assert.equal(p?.company, "Acme Health");
  assert.equal(p?.jd, "Build & ship care tools.");
  assert.deepEqual(p?.questions, [
    { id: "first_name", label: "First Name", type: "text", required: true },
    { id: "question_1", label: "Why Acme?", type: "textarea", required: false },
    { id: "question_2", label: "Pronouns", type: "select", options: ["he/him", "she/her"], required: false },
    { id: "resume", label: "Resume/CV", type: "file", required: true },
  ]);
});

test("Greenhouse without company_name falls back to the board name", async () => {
  const { fn } = fakeFetch({ "https://boards-api.greenhouse.io/v1/boards/acme/jobs/1?questions=true": { body: { title: "Senior Engineer", content: "x", questions: [] } } });
  assert.equal((await fetchPosting("https://job-boards.greenhouse.io/acme/jobs/1", fn))?.company, "acme");
});

test("Ashby: finds the job on the board and uses its plain description", async () => {
  const id = "0f1e2d3c-aaaa-bbbb-cccc-111122223333";
  const { fn, asked } = fakeFetch({
    "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true": {
      body: {
        jobs: [
          { id: "other", title: "Other" },
          { id, title: "Senior Full Stack Engineer", descriptionPlain: "Care tools." },
        ],
      },
    },
  });
  const p = await fetchPosting(`https://jobs.ashbyhq.com/acme/${id}`, fn);
  assert.equal(asked[0], "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true");
  assert.deepEqual(p, { company: "acme", role: "Senior Full Stack Engineer", jd: "Care tools.", questions: [] });
});

test("Ashby: a job missing from the board gives null", async () => {
  const { fn } = fakeFetch({ "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true": { body: { jobs: [] } } });
  assert.equal(await fetchPosting("https://jobs.ashbyhq.com/acme/0f1e2d3c-aaaa-bbbb-cccc-111122223333", fn), null);
});

test("Lever: description joins the intro, each list and the closing text", async () => {
  const id = "9a8b7c6d-aaaa-bbbb-cccc-111122223333";
  const { fn } = fakeFetch({
    [`https://api.lever.co/v0/postings/acme/${id}`]: {
      body: { text: "Senior Engineer", descriptionPlain: "Intro.", lists: [{ text: "You'll", content: "<li>Build</li><li>Ship</li>" }], additionalPlain: "Benefits." },
    },
  });
  const p = await fetchPosting(`https://jobs.lever.co/acme/${id}/apply`, fn);
  assert.equal(p?.role, "Senior Engineer");
  assert.equal(p?.jd, "Intro.\nYou'll\nBuild\nShip\nBenefits.");
});

test("an unsupported site gives null without fetching", async () => {
  const { fn, asked } = fakeFetch({});
  assert.equal(await fetchPosting("https://wellfound.com/jobs/1-x", fn), null);
  assert.deepEqual(asked, []);
});

test("a failed request names the status", async () => {
  const { fn } = fakeFetch({});
  await assert.rejects(fetchPosting("https://job-boards.greenhouse.io/acme/jobs/9", fn), /404/);
});

test("Greenhouse: demographic and EEO questions come with their options", async () => {
  const { fn } = fakeFetch({
    "https://boards-api.greenhouse.io/v1/boards/acme/jobs/7?questions=true": {
      body: {
        title: "Senior Engineer",
        content: "x",
        questions: [],
        demographic_questions: {
          questions: [
            {
              id: 11,
              label: "How would you describe your gender identity? (mark all that apply)",
              required: false,
              type: "multi_value_multi_select",
              answer_options: [
                { id: 1, label: "Man" },
                { id: 2, label: "Woman" },
              ],
            },
            {
              id: 12,
              label: "Do you identify as transgender? (select one)",
              required: false,
              type: "multi_value_single_select",
              answer_options: [
                { id: 3, label: "Yes" },
                { id: 4, label: "No" },
              ],
            },
          ],
        },
        compliance: [
          {
            type: "eeoc",
            questions: [
              {
                label: "VeteranStatus",
                required: false,
                fields: [{ name: "veteran_status", type: "multi_value_single_select", values: [{ label: "I am not a protected veteran", value: "1" }] }],
              },
            ],
          },
        ],
        location_questions: [
          { label: "Latitude", required: true, fields: [{ name: "latitude", type: "input_hidden" }] },
          { label: "Location (City)", required: true, fields: [{ name: "location", type: "input_text" }] },
        ],
      },
    },
  });
  const p = await fetchPosting("https://job-boards.greenhouse.io/acme/jobs/7", fn);
  assert.deepEqual(p?.questions, [
    { id: "location", label: "Location (City)", type: "text", required: true },
    { id: "demographic-11", label: "How would you describe your gender identity? (mark all that apply)", type: "checkbox", options: ["Man", "Woman"], required: false },
    { id: "demographic-12", label: "Do you identify as transgender? (select one)", type: "select", options: ["Yes", "No"], required: false },
    { id: "veteran_status", label: "VeteranStatus", type: "select", options: ["I am not a protected veteran"], required: false },
  ]);
});

const ASHBY_ID = "0f1e2d3c-aaaa-bbbb-cccc-111122223333";
const ASHBY_FORM = "https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting";

test("Ashby: the application form's questions come with their options, and yes/no ones read as Yes/No", async () => {
  const entry = (field: unknown, isRequired = true) => ({ isRequired, field });
  const { fn } = fakeFetch({
    "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true": {
      body: { jobs: [{ id: ASHBY_ID, title: "Senior Engineer", descriptionPlain: "Care tools.", compensation: { compensationTierSummary: "$175K – $200K" } }] },
    },
    [ASHBY_FORM]: {
      body: {
        data: {
          jobPosting: {
            applicationForm: {
              sections: [
                {
                  fieldEntries: [
                    entry({ path: "_systemfield_name", title: "Name", type: "String" }),
                    entry({ path: "a1", title: "Are you legally authorized to work in the United States?", type: "Boolean" }),
                    entry({ path: "_systemfield_resume", title: "Resume", type: "File" }),
                    entry({ path: "a2", title: "Why us?", type: "LongText" }, false),
                  ],
                },
              ],
            },
            surveyForms: [
              {
                sections: [
                  {
                    fieldEntries: [
                      entry({ path: "g", title: "Gender", type: "ValueSelect", selectableValues: [{ label: "Male" }, { label: "Female" }] }, false),
                      entry({ path: "r", title: "Race", type: "MultiValueSelect", selectableValues: [{ label: "Asian" }] }, false),
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    },
  });
  const p = await fetchPosting(`https://jobs.ashbyhq.com/acme/${ASHBY_ID}`, fn);
  assert.match(p!.jd, /\$175K – \$200K/);
  assert.deepEqual(p?.questions, [
    { id: "_systemfield_name", label: "Name", type: "text", required: true },
    { id: "a1", label: "Are you legally authorized to work in the United States?", type: "radio", options: ["Yes", "No"], required: true },
    { id: "_systemfield_resume", label: "Resume", type: "file", required: true },
    { id: "a2", label: "Why us?", type: "textarea", required: false },
    { id: "g", label: "Gender", type: "select", options: ["Male", "Female"], required: false },
    { id: "r", label: "Race", type: "checkbox", options: ["Asian"], required: false },
  ]);
});

test("Ashby: a form that can't be read leaves the posting with no questions instead of failing", async () => {
  const { fn } = fakeFetch({
    "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true": {
      body: { jobs: [{ id: ASHBY_ID, title: "Senior Engineer", descriptionPlain: "Care tools." }] },
    },
  });
  const p = await fetchPosting(`https://jobs.ashbyhq.com/acme/${ASHBY_ID}`, fn);
  assert.equal(p?.jd, "Care tools.");
  assert.deepEqual(p?.questions, []);
});

test("Workday: posting and apply URLs read the same JSON; the company code is dropped", async () => {
  const json = "https://acmeins.wd1.myworkdayjobs.com/wday/cxs/acmeins/broadbean_external/job/Austin-(Main-St)%2C-TX/Senior-Engineer_0012345";
  const apply = "https://acmeins.wd1.myworkdayjobs.com/en-US/broadbean_external/job/Austin-(Main-St)%2C-TX/Senior-Engineer_0012345/apply/autofillWithResume";
  assert.deepEqual(parsePostingUrl(apply), parsePostingUrl(apply.replace("/en-US", "").replace("/apply/autofillWithResume", "")));
  const { fn, asked } = fakeFetch({
    [json]: {
      body: {
        jobPostingInfo: { title: "Senior Engineer", jobDescription: "<p>Build claims AI.</p><ul><li>TypeScript</li></ul>" },
        hiringOrganization: { name: "40 Acme Insurance Solutions Inc." },
      },
    },
  });
  assert.deepEqual(await fetchPosting(apply, fn), { company: "Acme Insurance Solutions Inc.", role: "Senior Engineer", jd: "Build claims AI.\nTypeScript", questions: [] });
  assert.deepEqual(asked, [json]);
  assert.equal(await fetchPosting(apply.replace("0012345", "0000000"), fn), null);
});

test("iCIMS: role and description come from the posting page", async () => {
  const page = "https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/job?in_iframe=1";
  const html = `<h1 class="iCIMS_Header">Senior AI Full Stack Engineer</h1><div class="iCIMS_JobContent"><p>Build agents&rsquo; tools.</p><li>TypeScript</li></div><div class="iCIMS_JobOptions">Apply</div>`;
  const asked: string[] = [];
  const fn = (async (url: string) => {
    asked.push(url);
    return new Response(html, { status: url === page ? 200 : 404 });
  }) as unknown as typeof fetch;
  const posting = await fetchPosting("https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/candidate?from=login", fn);
  assert.deepEqual(asked, [page]);
  assert.equal(posting?.role, "Senior AI Full Stack Engineer");
  assert.equal(posting?.company, "acmelabs");
  assert.match(posting?.jd ?? "", /Build agents\u2019 tools\.\s*TypeScript/);
  assert.doesNotMatch(posting?.jd ?? "", /<|&rsquo;/);
  assert.doesNotMatch(posting?.jd ?? "", /Apply/);
});

test("JazzHR: company, role and description come from the page's JobPosting JSON-LD", async () => {
  const page = "https://hivecare.applytojob.com/apply/abcDEF1234/Senior-Full-Stack-Software-Engineer";
  const posting = {
    "@type": "JobPosting",
    title: "Senior Full Stack Software Engineer",
    description: "<p><strong>About Us</strong></p><p>HiveCare coordinates care&#160;for health systems.</p><ul><li>Go and TypeScript</li></ul>",
    hiringOrganization: { "@type": "Organization", name: "HiveCare" },
  };
  const html = `<script type="application/ld+json">{"@type": "Organization", "name": "HiveCare"}</script>
<script type="application/ld+json">${JSON.stringify(posting).replace(/\//g, "\\/")}</script><form>Apply</form>`;
  const asked: string[] = [];
  const fn = (async (url: string) => {
    asked.push(url);
    return new Response(html, { status: url === page ? 200 : 404 });
  }) as unknown as typeof fetch;
  assert.deepEqual(parsePostingUrl(page), { ats: "jazzhr", board: "hivecare", id: "abcDEF1234/Senior-Full-Stack-Software-Engineer" });
  const got = await fetchPosting(page, fn);
  assert.deepEqual(asked, [page]);
  assert.equal(got?.company, "HiveCare");
  assert.equal(got?.role, "Senior Full Stack Software Engineer");
  assert.match(got?.jd ?? "", /About Us\s*HiveCare coordinates care for health systems\.\s*Go and TypeScript/);
  assert.doesNotMatch(got?.jd ?? "", /<|&#160;/);
  assert.equal(await fetchPosting(page.replace("abcDEF1234", "gone"), fn), null);
  assert.equal(parsePostingUrl("https://hivecare.applytojob.com/apply"), null);
});

test("Workable: role and description from the job API, company from the account, pay band appended", async () => {
  const page = "https://apply.workable.com/lumen-health-1/j/ABC1234567/apply/";
  const api = "https://apply.workable.com/api/v2/accounts/lumen-health-1/jobs/ABC1234567";
  const account = "https://apply.workable.com/api/v1/accounts/lumen-health-1";
  const job = {
    title: "Senior Front-End Software Engineer (Remote)",
    description: "<p>Build telehealth&nbsp;software.</p>",
    requirements: "<ul><li>React and TypeScript</li></ul>",
    benefits: "",
    salary_from: 70000,
    salary_to: 150000,
    salary_currency_iso_code: "USD",
    salary_frequency: "year",
  };
  const asked: string[] = [];
  const fn = (async (url: string) => {
    asked.push(url);
    if (url === api) return new Response(JSON.stringify(job));
    if (url === account) return new Response(JSON.stringify({ name: "Lumen Health" }));
    return new Response("Not Found", { status: 404 });
  }) as unknown as typeof fetch;
  assert.deepEqual(parsePostingUrl(page), { ats: "workable", board: "lumen-health-1", id: "ABC1234567" });
  assert.deepEqual(parsePostingUrl(page.replace("apply/", "")), { ats: "workable", board: "lumen-health-1", id: "ABC1234567" });
  const got = await fetchPosting(page, fn);
  assert.deepEqual(asked, [api, account]);
  assert.equal(got?.company, "Lumen Health");
  assert.equal(got?.role, "Senior Front-End Software Engineer (Remote)");
  assert.match(got?.jd ?? "", /Build telehealth software\.\s*React and TypeScript\s*Compensation: USD 70000–150000 per year$/);
  assert.equal(await fetchPosting(page.replace("ABC1234567", "GONE"), fn), null);
  assert.equal(parsePostingUrl("https://apply.workable.com/lumen-health-1/"), null);
});

test("jobPageUrl files a SmartRecruiters form under its posting page, asking the API once", async () => {
  const form = "https://jobs.smartrecruiters.com/oneclick-ui/company/Pharmaco/publication/00000000-0000-4000-8000-000000000021?dcr_ci=Pharmaco";
  const posting = "https://jobs.smartrecruiters.com/Pharmaco/700000000000002-senior-engineer-technology-i";
  const asked: string[] = [];
  const fetchFn = (async (u: string) => {
    asked.push(u);
    return new Response(JSON.stringify({ postingUrl: posting }));
  }) as typeof fetch;
  assert.equal(await jobPageUrl(form, fetchFn), posting);
  assert.equal(await jobPageUrl(form, fetchFn), posting);
  assert.deepEqual(asked, ["https://api.smartrecruiters.com/v1/companies/Pharmaco/postings/00000000-0000-4000-8000-000000000021"]);
  assert.equal(await jobPageUrl("https://jobs.lever.co/x/y", fetchFn), "https://jobs.lever.co/x/y");
  const other = form.replace("000000000021", "000000000023");
  const down = (async () => new Response("", { status: 503 })) as typeof fetch;
  assert.equal(await jobPageUrl(other, down), other);
});
