import type { Field } from "./fill.ts";

export type Posting = { company: string; role: string; jd: string; questions: Field[] };
type Ats = "greenhouse" | "ashby" | "lever" | "workday" | "icims" | "jazzhr" | "workable";

const PATTERNS: [Ats, RegExp][] = [
  ["greenhouse", /^https?:\/\/(?:job-)?boards\.greenhouse\.io\/([^/?#]+)\/jobs\/(\d+)/i],
  ["ashby", /^https?:\/\/jobs\.ashbyhq\.com\/([^/?#]+)\/([0-9a-f-]{36})/i],
  ["lever", /^https?:\/\/jobs\.lever\.co\/([^/?#]+)\/([0-9a-f-]{36})/i],
];

// https://<tenant>.wdN.myworkdayjobs.com/[en-US/]<site>/job/<location>/<posting>[/apply/<step>]: its JSON is at
// /wday/cxs/<tenant>/<site>/job/<location>/<posting> on the same host.
const WORKDAY = /^https?:\/\/(([^./]+)\.(?:wd\d+\.)?myworkdayjobs\.com)\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)\/(job\/[^/?#]+\/[^/?#]+)/;

// https://<tenant>.icims.com/jobs/<id>/<slug>/<page>: no API, but the posting page renders its description server-side.
const ICIMS = /^https?:\/\/([^./]+)\.icims\.com\/jobs\/(\d+)\/([^/?#]+)/;

// https://<company>.applytojob.com/apply/<job id>/<slug> (JazzHR): no API, but the page carries a JobPosting JSON-LD.
const JAZZHR = /^https?:\/\/([^./]+)\.applytojob\.com\/apply\/([^/?#]+)\/([^/?#]+)/;

// https://apply.workable.com/<account>/j/<shortcode>[/apply]: the page's own JSON is /api/v2/accounts/<account>/jobs/<shortcode>,
// the company name /api/v1/accounts/<account>.
const WORKABLE = /^https?:\/\/apply\.workable\.com\/([^/?#]+)\/j\/([^/?#]+)/;

export function parsePostingUrl(url: string): { ats: Ats; board: string; id: string } | null {
  const ic = ICIMS.exec(url);
  if (ic) return { ats: "icims", board: ic[1], id: `${ic[2]}/${ic[3]}` };
  const jz = JAZZHR.exec(url);
  if (jz) return { ats: "jazzhr", board: jz[1], id: `${jz[2]}/${jz[3]}` };
  const wk = WORKABLE.exec(url);
  if (wk) return { ats: "workable", board: wk[1], id: wk[2] };
  const wd = WORKDAY.exec(url);
  if (wd) return { ats: "workday", board: `${wd[1]}/wday/cxs/${wd[2]}/${wd[3]}`, id: wd[4] };
  for (const [ats, pattern] of PATTERNS) {
    const m = pattern.exec(url);
    if (m) return { ats, board: m[1], id: m[2] };
  }
  return null;
}

// Copied from scripts/sweep.js (Greenhouse double-encodes its HTML, hence the second decode).
function decodeHtml(html: string): string {
  return html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function htmlToText(html: string | undefined): string {
  return decodeHtml(decodeHtml(html || ""))
    .replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

const NAMED: Record<string, string> = {
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  bull: "\u2022",
  middot: "\u00b7",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
};

/** The JobPosting object among a page's JSON-LD scripts. */
function jobPostingLd(html: string): any {
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(m[1]);
      if (data?.["@type"] === "JobPosting") return data;
    } catch {
      // Not JSON; try the next one.
    }
  }
  return null;
}

/** The entities iCIMS leaves in its text (&rsquo;, &mdash;, &#8217;) that decodeHtml doesn't cover. */
function namedEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED[name.toLowerCase()] ?? m);
}

const GREENHOUSE_TYPES: Record<string, Field["type"]> = {
  input_text: "text",
  textarea: "textarea",
  multi_value_single_select: "select",
  multi_value_multi_select: "checkbox",
  input_file: "file",
  input_hidden: "text",
};

function greenhouseQuestion(q: any): Field | null {
  const field = q?.fields?.[0];
  if (!field?.name) return null;
  const type = GREENHOUSE_TYPES[field.type] ?? "text";
  const options = Array.isArray(field.values) && field.values.length ? field.values.map((v: any) => String(v.label)) : undefined;
  return { id: field.name, label: String(q.label ?? ""), type, ...(options ? { options } : {}), required: Boolean(q.required) };
}

/** Greenhouse's voluntary demographic survey: its own shape, with answer_options instead of fields. */
function greenhouseDemographic(q: any): Field | null {
  const options = Array.isArray(q?.answer_options) ? q.answer_options.map((o: any) => String(o.label)) : [];
  if (!q?.id || !options.length) return null;
  const type = q.type === "multi_value_multi_select" ? "checkbox" : "select";
  return { id: `demographic-${q.id}`, label: String(q.label ?? ""), type, options, required: Boolean(q.required) };
}

/** Every question a Greenhouse form asks: its own, the location ones it shows (not the hidden latitude and
 *  longitude), the demographic survey and the EEO compliance questions. */
function greenhouseQuestions(job: any): Field[] {
  const shown = (q: any) => q?.fields?.[0]?.type !== "input_hidden";
  return [
    ...(job.questions ?? []).map(greenhouseQuestion),
    ...(job.location_questions ?? []).filter(shown).map(greenhouseQuestion),
    ...(job.demographic_questions?.questions ?? []).map(greenhouseDemographic),
    ...(job.compliance ?? []).flatMap((c: any) => c?.questions ?? []).map(greenhouseQuestion),
  ].filter((q: Field | null): q is Field => q !== null);
}

const ASHBY_FORM_API = "https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting";
const ASHBY_FORM_QUERY = `query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) {
  jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) {
    applicationForm { sections { fieldEntries { ... on FormFieldEntry { isRequired field } } } }
    surveyForms { sections { fieldEntries { ... on FormFieldEntry { isRequired field } } } }
  }
}`;
const ASHBY_TYPES: Record<string, Field["type"]> = {
  String: "text",
  Email: "email",
  Phone: "tel",
  Url: "url",
  File: "file",
  LongText: "textarea",
  Boolean: "radio",
  ValueSelect: "select",
  MultiValueSelect: "checkbox",
};

function ashbyQuestion(entry: any): Field | null {
  const f = entry?.field;
  if (!f?.path || !f.title) return null;
  const type = ASHBY_TYPES[f.type] ?? "text";
  const options = f.type === "Boolean" ? ["Yes", "No"] : (f.selectableValues ?? []).map((v: any) => String(v.label));
  return { id: String(f.path), label: String(f.title), type, ...(options.length ? { options } : {}), required: Boolean(entry.isRequired) };
}

/** An Ashby form's questions, application and survey, from the data its own application page loads. A form that
 *  can't be read gives no questions: they're then read off the page when the user opens it. */
async function ashbyQuestions(board: string, id: string, fetchFn: typeof fetch): Promise<Field[]> {
  try {
    const res = await fetchFn(ASHBY_FORM_API, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operationName: "ApiJobPosting", variables: { organizationHostedJobsPageName: board, jobPostingId: id }, query: ASHBY_FORM_QUERY }),
    });
    if (!res.ok) return [];
    const posting = (await res.json())?.data?.jobPosting;
    const forms = [posting?.applicationForm, ...(posting?.surveyForms ?? [])];
    return forms
      .flatMap((form: any) => form?.sections ?? [])
      .flatMap((s: any) => s?.fieldEntries ?? [])
      .map(ashbyQuestion)
      .filter((q: Field | null): q is Field => q !== null);
  } catch {
    return [];
  }
}

async function getJson(url: string, fetchFn: typeof fetch): Promise<any> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

// SmartRecruiters' application form (jobs.smartrecruiters.com/oneclick-ui/company/<company>/publication/<uuid>) and its
// posting page (jobs.smartrecruiters.com/<company>/<number>-<slug>, the URL the sweep stores) are one job. The public API
// takes the form's uuid and gives the posting URL.
const SMARTRECRUITERS_FORM = /^https:\/\/jobs\.smartrecruiters\.com\/oneclick-ui\/company\/([^/?#]+)\/publication\/([0-9a-f-]{36})/i;
const smartRecruitersPostings = new Map<string, string>();

/** The URL Guild knows a job by: a SmartRecruiters form's posting page; any other URL as it is (also when the
 *  API can't be reached). */
export async function jobPageUrl(url: string, fetchFn: typeof fetch): Promise<string> {
  const m = SMARTRECRUITERS_FORM.exec(url);
  if (!m) return url;
  const key = m[2].toLowerCase();
  if (!smartRecruitersPostings.has(key)) {
    try {
      const posting = await getJson(`https://api.smartrecruiters.com/v1/companies/${m[1]}/postings/${m[2]}`, fetchFn);
      if (typeof posting?.postingUrl !== "string") return url;
      smartRecruitersPostings.set(key, posting.postingUrl);
    } catch {
      return url;
    }
  }
  return smartRecruitersPostings.get(key)!;
}

/** The posting behind a job URL, from the ATS's public API. Null for sites without one (Wellfound, JobAdder)
 *  and for jobs the board no longer lists. Greenhouse and Ashby give the application questions; Lever and
 *  Workday don't (Workday shows its questions only after sign-in). */
export async function fetchPosting(url: string, fetchFn: typeof fetch): Promise<Posting | null> {
  const parsed = parsePostingUrl(url);
  if (!parsed) return null;
  const { ats, board, id } = parsed;
  if (ats === "greenhouse") {
    const job = await getJson(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${id}?questions=true`, fetchFn);
    return { company: job.company_name || board, role: job.title ?? "", jd: htmlToText(job.content), questions: greenhouseQuestions(job) };
  }
  if (ats === "icims") {
    const res = await fetchFn(`https://${board}.icims.com/jobs/${id}/job?in_iframe=1`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`iCIMS answered ${res.status}`);
    const html = await res.text();
    const role = /<h1[^>]*class="[^"]*iCIMS_Header[^"]*"[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1];
    const start = html.indexOf('class="iCIMS_JobContent"');
    if (start < 0) return null;
    // The content runs to the job's options footer; what follows is navigation.
    const end = html.lastIndexOf("<", html.indexOf('class="iCIMS_JobOptions', start));
    const jd = namedEntities(htmlToText(html.slice(html.indexOf(">", start) + 1, end > start ? end : undefined))).replace(/[ \t]+/g, " ");
    return { company: board.replace(/^(careers|jobs|uscareers|external)-/i, ""), role: htmlToText(role ?? "").trim(), jd, questions: [] };
  }
  if (ats === "jazzhr") {
    const res = await fetchFn(`https://${board}.applytojob.com/apply/${id}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`JazzHR answered ${res.status}`);
    const job = jobPostingLd(await res.text());
    if (!job) return null;
    const jd = namedEntities(htmlToText(job.description)).replace(/[ \t\u00a0]+/g, " ");
    return { company: job.hiringOrganization?.name || board, role: job.title ?? "", jd, questions: [] };
  }
  if (ats === "workable") {
    const res = await fetchFn(`https://apply.workable.com/api/v2/accounts/${board}/jobs/${id}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Workable answered ${res.status}`);
    const job = await res.json();
    const account = await fetchFn(`https://apply.workable.com/api/v1/accounts/${board}`).then(
      (r) => (r.ok ? r.json() : null),
      () => null,
    );
    // The pay band lives outside the description; it's added so the salary answer can read it.
    const pay =
      job.salary_from && job.salary_to
        ? `Compensation: ${job.salary_currency_iso_code ?? ""} ${job.salary_from}–${job.salary_to} per ${job.salary_frequency ?? "year"}`.replace(/\s+/g, " ")
        : "";
    const jd = [namedEntities(htmlToText([job.description, job.requirements, job.benefits].filter(Boolean).join("\n"))).replace(/[ \t\u00a0]+/g, " "), pay]
      .filter(Boolean)
      .join("\n\n");
    return { company: account?.name || board, role: job.title ?? "", jd, questions: [] };
  }
  if (ats === "workday") {
    const res = await fetchFn(`https://${board}/${id}`, { headers: { accept: "application/json" } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Workday answered ${res.status}`);
    const data = await res.json();
    const info = data?.jobPostingInfo;
    if (!info) return null;
    // Workday puts a company code before the name ("40 Acme Insurance Solutions Inc.").
    const company = String(data.hiringOrganization?.name ?? "")
      .replace(/^\d+\s+/, "")
      .trim();
    return { company: company || board.split("/")[3], role: info.title ?? "", jd: htmlToText(info.jobDescription), questions: [] };
  }
  if (ats === "ashby") {
    const boardJson = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${board}?includeCompensation=true`, fetchFn);
    const job = (boardJson.jobs ?? []).find((j: any) => j.id === id);
    if (!job) return null;
    // The pay band lives outside the description; it's added so the salary answer can read it.
    const pay = job.compensation?.compensationTierSummary;
    const jd = [job.descriptionPlain || htmlToText(job.descriptionHtml), pay ? `Compensation: ${pay}` : ""].filter(Boolean).join("\n\n");
    return { company: board, role: job.title ?? "", jd, questions: await ashbyQuestions(board, id, fetchFn) };
  }
  const job = await getJson(`https://api.lever.co/v0/postings/${board}/${id}`, fetchFn);
  const lists = (job.lists ?? []).map((l: any) => `${l.text}\n${htmlToText(l.content)}`);
  return { company: board, role: job.text ?? "", jd: [job.descriptionPlain, ...lists, job.additionalPlain].filter(Boolean).join("\n"), questions: [] };
}
