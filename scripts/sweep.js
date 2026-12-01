#!/usr/bin/env node
// Deterministic half of the job sweep (driven by a job-sweep agent skill kept outside the repo): fetch the ATS job boards
// in boards.json, apply the mechanical criteria, drop roles already seen or tracked,
// and keep the seen ledger. The model judges duties, mission and fit.
//
//   node scripts/sweep.js fetch --known <tracker.json> [--include-seen] [--dump <all.json>]
//                                                 --dump writes every posting with the filter that dropped it
//   node scripts/sweep.js mark <url> <added|worth-a-look|rejected|unclear> <reason...>
//   node scripts/sweep.js sources                 list browser sources and whether they're due
//   node scripts/sweep.js checked <source>        record that a browser source was just checked
//   node scripts/sweep.js problem <source> <what went wrong...>
//                                                 record that a source (a browser board, glassdoor) couldn't be read fully;
//                                                 the Guild app shows this run's problems, and the next fetch clears them
//   node scripts/sweep.js validate <rows.json>    check tracker rows before or after appending
//   node scripts/sweep.js yield <tracker.json>    rows, applications and interviews per source
//   node scripts/sweep.js coverage <tracker.json> [--since YYYY-MM-DD]
//                                                 share of browser-found rows whose company the feed already reads
//   node scripts/sweep.js discover <companies.txt> [--source <list>]
//                                                 find each company's Greenhouse/Ashby/Lever board and add it to boards.json,
//                                                 tagged with the list it came from (e.g. best-places-to-work)
//   node scripts/sweep.js hiringcafe-script [--since YYYY-MM-DD] [--healthcare]
//                                                 --healthcare runs only the healthcare-industries query (for a wide backfill)
//                                                 print the HiringCafe crawl (scripts/hiringcafe-crawl.js) to run in the browser
//   node scripts/sweep.js hiringcafe <result.json> --known <tracker.json>
//                                                 add the crawl's boards to boards.json and list its other-ATS roles
//
// <tracker.json> is the tracker as a JSON array of rows with a header row: the whole get_values result
// for 'Untitled'!A:K, or just its Link, Company, Role, Date Applied, Status and Notes columns.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const BOARDS_FILE = path.join(__dirname, "boards.json");
// Your own watchlist, in your own priority order (gitignored). Its boards come first; boards.json (the public example
// list) only fills in what it doesn't have. New boards from discover/hiringcafe are written to it when it exists.
const LOCAL_BOARDS_FILE = path.join(__dirname, "boards.local.json");
const SEEN_FILE = path.join(ROOT, "sweeps", "seen.json");
const CANDIDATES_FILE = path.join(ROOT, "sweeps", "candidates.json");

// Roles whose posted pay tops out below this are dropped. The CLI takes your own floor from the gitignored
// scripts/sweep.local.json ({"payFloorUsd": N, "homeArea": "<regex source>", "sourceAliases": {"old-name": "builtin-local"}}); tests use the defaults.
// homeArea names the on-site area you'd also accept (for example "\\b(springfield|il)\\b"); by default only remote US roles pass.
let PAY_FLOOR_USD = 150000;
let HOME_AREA = null;
let LOCATION_OK = /remote/i;
let SOURCE_ALIASES = {};
const LOCAL_CONFIG_FILE = path.join(__dirname, "sweep.local.json");
const SOURCE_RECHECK_HOURS = 6;
// Sources that grow the company list rather than search for roles are due less often.
const LIST_RECHECK_HOURS = { "company-universe": 30 * 24, "best-places-to-work": 90 * 24 };
const VERDICTS = ["added", "worth-a-look", "rejected", "unclear"];
const BROWSER_SOURCES = [
  "techjobsforgood",
  "climatebase",
  "builtin-local",
  "80000hours",
  "hn-who-is-hiring",
  "general-catalyst",
  "obvious",
  "wellfound",
  "hiring-cafe",
  "other-watchlist-pages",
  "company-universe",
  "best-places-to-work",
];
const REJECTED_STATUSES = /^(not a fit|pass|not interested|hidden)/i;

const SENIOR = /\b(senior|sr\.?|staff|principal)\b/i;
const ENGINEERING = /\b(engineer|developer|swe|member of technical staff)\b/i;
// Titles that name a level below Senior. Untitled levels ("Software Engineer", "Lead ...", "... III") fall back to years asked.
const JUNIOR_OR_MID = /\b(junior|jr\.?|associate|intern|new grad|graduate|entry[- ]level|mid[- ]?level|apprentice)\b|\b(engineer|developer)\s+(i|ii|1|2)\b/i;
const YEARS_OF_EXPERIENCE = /(\d{1,2})\+?\s*(?:or more\s+)?years?(?:\s+of)?(?:\s+[\w/&-]+){0,4}?\s+experience/gi;
const MIN_SENIOR_YEARS = 5;
const FULL_STACK_OR_FRONTEND = /\b(full[- ]?stack|front[- ]?end)\b/i;
const WRONG_LEVEL = /\b(manager|director|head of|vp|vice president|chief|intern)\b/i;
// Only titles that can't be product engineering; everything else goes to the model to judge by duties.
const WRONG_TYPE =
  /\b(sre|site reliability|devops|infrastructure|platform engineer|developer experience|data engineer|data engineering|machine learning|ml|ios|android|mobile engineer|security|qa|quality assurance|quality engineer|energy storage|commissioning|sdet|test engineer|devsecops|research engineer|research science|research scientist|mlops|analytics engineer|it engineer|it systems|sales engineer|solutions engineer|support engineer|hardware|electrical|mechanical|firmware|embedded)\b/i;
// HiringCafe's industry labels for the sweep's no-go list (SKILL.md); its crawl drops these companies.
const NO_GO_INDUSTRY =
  /\b(casinos?|gambling|betting|wagering|defense|weapons|military|crypto(currency)?|blockchain|web3|tobacco|vap(e|ing)|oil (and|&) gas|petroleum|advertising|ad ?tech)\b/i;
const HIRING_CAFE_CRAWL_FILE = path.join(__dirname, "hiringcafe-crawl.js");
const HIRING_CAFE_WINDOW_DAYS = 7;
// Forward-deployed roles are excluded even when they're full-stack, so no exception applies.
const FORWARD_DEPLOYED = /\bforward[- ]deployed\b/i;
// Roles on ATSs the feed can't read come back without posting text, so their titles must say Senior.
const SENIOR_ONLY = /\b(senior|sr\.?)\b/i;
const ABOVE_SENIOR = /\b(staff|principal|distinguished|architect)\b/i;
const US = /\b(us|u\.s\.?|usa|united states|americas|north america)\b/i;
const NON_US =
  /\b(india|bengaluru|bangalore|hyderabad|pune|new delhi|canada|toronto|vancouver|calgary|ottawa|montreal|uk|united kingdom|london|manchester|europe|emea|germany|berlin|france|paris|spain|barcelona|portugal|lisbon|ukraine|poland|hungary|budapest|ireland|dublin|netherlands|amsterdam|israel|tel aviv|brazil|argentina|chile|colombia|costa rica|mexico|latam|latin america|australia|melbourne|sydney|new zealand|auckland|japan|tokyo|china|beijing|korea|busan|singapore|philippines|apac|greece|italy|sweden|denmark|norway|finland|switzerland|austria|belgium|czech|romania|serbia|lithuania|estonia|scotland|south africa|nigeria|kenya|egypt|uae|dubai|turkey|vietnam|thailand|indonesia|malaysia|taiwan|hong kong|peru|uruguay|guangdong|shenzhen|shanghai)\b/i;
const ANYWHERE_IN_US = /\banywhere in the (continental )?(us|u\.s\.?|united states)\b/i;
const US_ONLY = /^\s*(us|usa|u\.s\.a?\.?|united states( of america)?)\s*$/i;
// Strong remote wording in the posting body; a benefits line like "remote work stipend" doesn't count.
const REMOTE_IN_TEXT =
  /\b(fully|100%)\s+remote\b|\bremote[- ](first|friendly)\b|\bwork (from )?anywhere in the (continental )?(us|u\.s\.|united states)\b|\bremote (with)?in the (us|u\.s\.|united states)\b|\b(this|the) (role|position) (is|can be) (fully )?remote\b|\bopen to remote\b|\b(remote|distributed) team\b/i;
const US_STATE_SUFFIX =
  /,\s?(AL|AK|AZ|AR|CA|CO|CT|DE|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;

// ---------- normalizing board responses ----------

function decodeHtml(html) {
  return html
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&amp;/g, "&");
}

function htmlToText(html) {
  return decodeHtml(decodeHtml(html || ""))
    .replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function fromAshby(company, job) {
  const salary = (job.compensation?.summaryComponents || []).find((c) => c.compensationType === "Salary" && c.currencyCode === "USD");
  const locations = [job.location, ...(job.secondaryLocations || []).map((l) => l.location)].filter(Boolean);
  return {
    company,
    url: job.jobUrl,
    title: job.title,
    location: locations.join("; "),
    isRemote: job.isRemote === true || job.workplaceType === "Remote",
    postedAt: job.publishedAt,
    payTopUsd: salary?.maxValue ?? null,
    payText: salary ? usdRange(salary.minValue, salary.maxValue) : null,
    text: job.descriptionPlain || htmlToText(job.descriptionHtml),
  };
}

function fromGreenhouse(company, job) {
  const location = job.location?.name || "";
  return {
    company,
    url: job.absolute_url,
    title: job.title,
    location,
    isRemote: /remote/i.test(location),
    postedAt: job.first_published || job.updated_at,
    payTopUsd: null,
    payText: null,
    text: htmlToText(job.content),
  };
}

function fromLever(company, job) {
  const range = job.salaryRange;
  const hasAnnualUsd = range && range.currency === "USD" && /year/.test(range.interval || "");
  const lists = (job.lists || []).map((l) => `${l.text}\n${htmlToText(l.content)}`).join("\n");
  return {
    company,
    url: job.hostedUrl,
    title: job.text,
    location: [...new Set([job.categories?.location, ...(job.categories?.allLocations || []), job.country].filter(Boolean))].join("; "),
    isRemote: job.workplaceType === "remote",
    country: job.country,
    postedAt: job.createdAt ? new Date(job.createdAt).toISOString() : null,
    payTopUsd: hasAnnualUsd ? range.max : null,
    payText: hasAnnualUsd ? usdRange(range.min, range.max) : null,
    text: [job.descriptionPlain, lists, job.additionalPlain].filter(Boolean).join("\n"),
  };
}

function fromWorkday(company, info) {
  const locations = [info.location, ...(info.additionalLocations || [])].filter(Boolean);
  return {
    company,
    url: info.externalUrl,
    title: info.title,
    location: locations.join("; "),
    isRemote: locations.some((l) => /remote/i.test(l)),
    postedAt: info.startDate || null,
    payTopUsd: null,
    payText: null,
    text: htmlToText(info.jobDescription),
  };
}

function fromSmartRecruiters(company, job) {
  const where = job.location || {};
  const sections = Object.values(job.jobAd?.sections || {}).map((s) => `${s.title || ""}\n${htmlToText(s.text)}`);
  return {
    company,
    url: job.postingUrl,
    title: job.name,
    location: where.fullLocation || "",
    isRemote: where.remote === true,
    country: (where.country || "").toUpperCase(),
    postedAt: job.releasedDate || null,
    payTopUsd: null,
    payText: null,
    text: sections.join("\n").trim(),
  };
}

// Y Combinator's job board (ycombinator.com/jobs) keeps each page's data as JSON in a data-page attribute.
function inertiaProps(html) {
  const m = html.match(/data-page="([^"]+)"/);
  if (!m) throw new Error("no data-page JSON on the page (has the layout changed?)");
  return JSON.parse(decodeHtml(m[1])).props;
}

const YC_BASE = "https://www.ycombinator.com";
const AGE_UNIT_DAYS = { minute: 0, hour: 0, day: 1, month: 30, year: 365 };

// YC gives a posting's age in words ("27 days", "about 2 months", "over 1 year").
function postedFromAge(age, now) {
  const m = /(\d+)\s*(minute|hour|day|month|year)/.exec(age || "");
  if (!m) return null;
  return new Date(now.getTime() - Number(m[1]) * AGE_UNIT_DAYS[m[2]] * 86400000).toISOString();
}

// YC writes "Remote (US; CA)" for remote within whole countries and "Remote (Berkeley, CA, US)" for remote
// near those offices only; the second needs the posting read, like any other unclear location.
function ycRemote(location) {
  let anywhere = false;
  let near = false;
  for (const part of location.split(" / ")) {
    const m = /^\s*remote\s*(?:\(([^)]*)\))?\s*$/i.exec(part);
    if (!m) continue;
    if (!m[1] || m[1].split(";").every((p) => /^[A-Z]{2}$/.test(p.trim()))) anywhere = true;
    else near = true;
  }
  return { anywhere, nearOfficesOnly: near && !anywhere };
}

function fromYc(job, now = new Date()) {
  // The experience ask is its own field; written as a sentence, the 5+ years rule in screen() reads it.
  const asks = /\d/.test(job.minExperience || "") ? `Asks for ${job.minExperience} of experience.` : "";
  const remote = ycRemote(job.location || "");
  return {
    company: job.companyName,
    url: YC_BASE + job.url,
    title: job.title,
    location: job.location || "",
    isRemote: remote.anywhere,
    remoteNearOfficesOnly: remote.nearOfficesOnly,
    postedAt: postedFromAge(job.createdAt, now),
    payTopUsd: payTopFromText(job.salaryRange || ""),
    payText: job.salaryRange || null,
    // The description is markdown that still carries HTML entities after the page attribute is decoded.
    text: [job.companyOneLiner, asks, decodeHtml(job.description || "")].filter(Boolean).join("\n"),
  };
}

const NORMALIZERS = { ashby: fromAshby, greenhouse: fromGreenhouse, lever: fromLever };

function boardUrl({ ats, slug }) {
  if (ats === "ashby") return `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;
  if (ats === "greenhouse") return `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`;
  if (ats === "lever") return `https://api.lever.co/v0/postings/${slug}?mode=json`;
  if (ats === "smartrecruiters") return `https://api.smartrecruiters.com/v1/companies/${slug}/postings`;
  // YC slugs are its role pages, like "software-engineer/remote".
  if (ats === "yc") return `${YC_BASE}/jobs/role/${slug}`;
  // Workday slugs are "<tenant>.<wdN>.myworkdayjobs.com/<site>", copied from the careers page URL.
  if (ats === "workday") {
    const [host, site] = slug.split("/");
    return `https://${host}/wday/cxs/${host.split(".")[0]}/${site}`;
  }
  throw new Error(`Unknown ATS "${ats}" for ${slug}; expected ashby, greenhouse, lever, smartrecruiters, workday or yc`);
}

function normalizeBoard(board, body) {
  const jobs = board.ats === "lever" ? body : body.jobs;
  if (!Array.isArray(jobs)) throw new Error(`${board.company}: unexpected ${board.ats} response`);
  return jobs.filter((j) => board.ats !== "ashby" || j.isListed !== false).map((j) => NORMALIZERS[board.ats](board.company, j));
}

// ---------- finding a company's board ----------

const ATS_NAMES = ["ashby", "greenhouse", "lever", "smartrecruiters"];
const CORPORATE_SUFFIX = /^(inc|llc|pbc|corp|corporation|co|company|ltd)$/;
const GENERIC_LAST_WORD = /^(health|healthcare|labs|ai|technologies|technology|energy|hq|app|software|solutions|group)$/;
const DOMAIN_SUFFIX = /\.(com|org|io|co|ai|world|health)$/;
const DISCOVER_CONCURRENCY = 16;

// ATS slugs a company is likely to use: "Oak Street Health" -> oakstreethealth, oak-street-health, oakstreet, oak-street.
function slugCandidates(name) {
  const base = name.toLowerCase().replace(/['’]/g, "").replace(/&/g, " and ").trim();
  const slugs = [];
  for (const variant of [base, base.replace(DOMAIN_SUFFIX, "")]) {
    const allWords = variant.split(/[^a-z0-9]+/).filter(Boolean);
    const words = allWords.filter((w) => !CORPORATE_SUFFIX.test(w));
    slugs.push(allWords.join(""), allWords.join("-"), words.join(""), words.join("-"));
    if (words.length > 1 && GENERIC_LAST_WORD.test(words[words.length - 1])) {
      slugs.push(words.slice(0, -1).join(""), words.slice(0, -1).join("-"));
    }
  }
  return [...new Set(slugs.filter(Boolean))];
}

// Among the boards that answered, the one with the most open jobs (a company that moved ATS can leave a stale board).
function pickBoard(found) {
  return found.reduce((best, board) => (!best || board.jobs > best.jobs ? board : best), null);
}

// ---------- the mechanical criteria ----------

function usdRange(min, max) {
  const fmt = (n) => `$${Number(n).toLocaleString("en-US")}`;
  return min ? `${fmt(min)}-${fmt(max)}` : fmt(max);
}

function parseAmount(raw) {
  const isThousands = /k$/i.test(raw.trim());
  const n = parseFloat(raw.replace(/[$,\sk]/gi, ""));
  return isThousands ? n * 1000 : n;
}

// Highest annual base in any "$X - $Y" range in the text (zone tables list several), or null.
function payTopFromText(text) {
  const RANGE = /\$\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?\s?k)\s*(?:-|–|—|to)\s*\$?\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?\s?k)/gi;
  let top = null;
  for (const m of text.matchAll(RANGE)) {
    const high = parseAmount(m[2]);
    if (high >= 50000 && high <= 1000000 && (top === null || high > top)) top = high;
  }
  return top;
}

// 'ok' (remote US or your home area), 'unclear' (the model must read the posting), or 'reject'.
function classifyLocation(job) {
  const where = job.location || "";
  if ((HOME_AREA && HOME_AREA.test(where)) || ANYWHERE_IN_US.test(where)) return "ok";
  if (job.remoteNearOfficesOnly) return "unclear";
  const isUs = US.test(where) || job.country === "US";
  const isRemote = job.isRemote || /remote/i.test(where);
  if (isRemote && isUs) return "ok";
  if (NON_US.test(where) && !isUs) return "reject";
  // Remote-flagged with only a city ("San Francisco-HQ"), a bare "United States", or an office city whose
  // posting says it's remote: the posting text decides.
  if (isRemote || US_ONLY.test(where) || REMOTE_IN_TEXT.test(job.text || "")) return "unclear";
  return "reject";
}

function yearsOfExperienceAsked(text) {
  let most = 0;
  for (const m of text.matchAll(YEARS_OF_EXPERIENCE)) most = Math.max(most, Number(m[1]));
  return most;
}

function isSeniorEnough(job) {
  if (SENIOR.test(job.title)) return true;
  if (JUNIOR_OR_MID.test(job.title)) return false;
  return yearsOfExperienceAsked(job.text || "") >= MIN_SENIOR_YEARS;
}

// Workday and SmartRecruiters list postings without descriptions, so details are fetched only for these titles.
function titleCouldPass(title) {
  if (!ENGINEERING.test(title) || WRONG_LEVEL.test(title) || JUNIOR_OR_MID.test(title) || FORWARD_DEPLOYED.test(title)) return false;
  return !WRONG_TYPE.test(title) || FULL_STACK_OR_FRONTEND.test(title);
}

function screen(job) {
  if (WRONG_LEVEL.test(job.title)) return "manager/exec title";
  if (!ENGINEERING.test(job.title) || !isSeniorEnough(job)) return "not senior engineering";
  if (FORWARD_DEPLOYED.test(job.title)) return "excluded role type";
  if (WRONG_TYPE.test(job.title) && !FULL_STACK_OR_FRONTEND.test(job.title)) return "excluded role type";
  if (classifyLocation(job) === "reject") return "location";
  const payTop = job.payTopUsd ?? payTopFromText(job.text);
  if (payTop !== null && payTop < PAY_FLOOR_USD) return "pay below floor";
  return null;
}

// ---------- HiringCafe ----------

// The crawl screens in the browser with the same title rules as `screen`, so only plausible boards come back.
function hiringCafeConfig(since, { healthcareOnly = false } = {}) {
  return {
    since,
    healthcareOnly,
    payFloor: PAY_FLOOR_USD,
    rules: {
      engineering: ENGINEERING.source,
      wrongLevel: WRONG_LEVEL.source,
      juniorOrMid: JUNIOR_OR_MID.source,
      wrongType: WRONG_TYPE.source,
      fullStackOrFrontend: FULL_STACK_OR_FRONTEND.source,
      noGoIndustry: NO_GO_INDUSTRY.source,
      forwardDeployed: FORWARD_DEPLOYED.source,
      seniorOnly: SENIOR_ONLY.source,
      aboveSenior: ABOVE_SENIOR.source,
    },
  };
}

// Pure core of `hiringcafe`: the crawl's result in, boards to add, roles to judge and problems out.
function importHiringCafe(result, boards, { known, seen }) {
  if (!result || !Array.isArray(result.boards) || !Array.isArray(result.others) || !Array.isArray(result.queries)) {
    throw new Error("hiringcafe: expected the crawl result ({status, queries, boards, others}) from JSON.stringify(window.__hiringCafe).");
  }
  const listed = new Set(boards.map((b) => `${b.ats}|${b.slug.toLowerCase()}`));
  const newBoards = [];
  for (const board of result.boards) {
    const key = `${board.ats}|${board.slug.toLowerCase()}`;
    if (listed.has(key)) continue;
    listed.add(key);
    newBoards.push({ company: board.company, ats: board.ats, slug: board.slug, source: "hiring-cafe" });
  }
  const others = result.others.filter(
    (row) => !seen.postings[canonicalUrl(row.url)] && !(known && isKnown({ company: row.company || "", title: row.title || "", url: row.url }, known)),
  );
  const problems = [];
  if (result.status !== "done") problems.push(`crawl status "${result.status}"${result.error ? `: ${result.error}` : ""}`);
  for (const q of result.queries) {
    if (q.error) problems.push(`"${q.query}"${q.payFilter ? " (pay filter)" : ""}${q.healthcare ? " (healthcare industries)" : ""} stopped at ${q.error}`);
    else if (/^page cap/.test(q.ended || "")) problems.push(`"${q.query}" hit the ${q.ended}; recent postings may be missing`);
  }
  return { newBoards, others, problems };
}

// The local watchlist's boards in its own order, then any public boards it lacks (matched by ATS and slug).
function mergeBoards(local, shared) {
  const key = (b) => `${b.ats}|${b.slug.toLowerCase()}`;
  const have = new Set(local.map(key));
  return [...local, ...shared.filter((b) => !have.has(key(b)))];
}

function readBoards() {
  const shared = JSON.parse(fs.readFileSync(BOARDS_FILE, "utf8"));
  return fs.existsSync(LOCAL_BOARDS_FILE) ? mergeBoards(JSON.parse(fs.readFileSync(LOCAL_BOARDS_FILE, "utf8")), shared) : shared;
}

// Settings from scripts/sweep.local.json; anything it leaves out keeps its default.
function applyLocalConfig(config) {
  PAY_FLOOR_USD = Number(config.payFloorUsd ?? PAY_FLOOR_USD);
  HOME_AREA = config.homeArea ? new RegExp(config.homeArea, "i") : null;
  LOCATION_OK = HOME_AREA ? new RegExp(`remote|${HOME_AREA.source}`, "i") : /remote/i;
  SOURCE_ALIASES = config.sourceAliases ?? {};
}

function writeBoards(boards) {
  fs.writeFileSync(
    fs.existsSync(LOCAL_BOARDS_FILE) ? LOCAL_BOARDS_FILE : BOARDS_FILE,
    "[\n" + boards.map((b) => "  " + JSON.stringify(b).replace(/,"/g, ', "').replace(/":/g, '": ')).join(",\n") + "\n]\n",
  );
}

// ---------- the tracker and the seen ledger ----------

function normalizeTitle(title) {
  return title
    .toLowerCase()
    .replace(/\(remote\)/g, "")
    .replace(/\bsr\.?\b/g, "senior")
    .replace(/\b(software|level)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// Drops tracking params and apply suffixes, but keeps gh_jid: company-hosted Greenhouse pages differ only by it.
function canonicalUrl(url) {
  const jobId = String(url).match(/[?&]gh_jid=(\d+)/);
  const base = String(url)
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/(application|apply)$/, "")
    .replace(/\/$/, "")
    .toLowerCase();
  return jobId ? `${base}?gh_jid=${jobId[1]}` : base;
}

// What the tracker already knows: every row (hidden ones too), plus links named in Notes.
function readKnown(values) {
  const rows = Array.isArray(values) ? values : values.values;
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => header.indexOf(name);
  const known = { urls: new Set(), roles: new Set(), blockedCompanies: new Set() };
  for (const row of rows.slice(1)) {
    const cell = (name) => (row[col(name)] || "").trim();
    const company = cell("company").toLowerCase();
    if (/^https?:/.test(cell("link"))) known.urls.add(canonicalUrl(cell("link")));
    for (const url of cell("notes").match(/https?:\/\/[^\s,)]+/g) || []) known.urls.add(canonicalUrl(url.replace(/[.;:]+$/, "")));
    if (company && cell("role")) known.roles.add(`${company}|${normalizeTitle(cell("role"))}`);
    if (/not a fit - company/i.test(`${cell("status")} ${cell("notes")}`)) known.blockedCompanies.add(company);
  }
  return known;
}

function isKnown(job, known) {
  const company = job.company.toLowerCase();
  return known.urls.has(canonicalUrl(job.url)) || known.roles.has(`${company}|${normalizeTitle(job.title)}`) || known.blockedCompanies.has(company);
}

function readSeen() {
  if (!fs.existsSync(SEEN_FILE)) return { postings: {}, sources: {} };
  return JSON.parse(fs.readFileSync(SEEN_FILE, "utf8"));
}

function writeSeen(seen) {
  fs.writeFileSync(SEEN_FILE, JSON.stringify(seen, null, 1) + "\n");
}

function ageDays(postedAt, now) {
  return postedAt ? Math.floor((now - new Date(postedAt)) / 86400000) : null;
}

// Pure core of `fetch`: board jobs in, candidates and per-board counts out.
function selectCandidates(jobsByBoard, { known, seen, includeSeen = false, now = new Date() }) {
  const candidates = [];
  const counts = [];
  // One posting can sit on two boards (YC's remote and city pages); it's listed once.
  const listed = new Set();
  for (const { board, jobs, error } of jobsByBoard) {
    const count = { company: board.company, ats: board.ats, open: jobs.length, kept: 0, seen: 0, tracked: 0, error };
    for (const job of jobs) {
      if (screen(job)) continue;
      if (listed.has(canonicalUrl(job.url))) continue;
      listed.add(canonicalUrl(job.url));
      if (known && isKnown(job, known)) {
        count.tracked++;
        continue;
      }
      const seenEntry = seen.postings[canonicalUrl(job.url)];
      if (seenEntry && !includeSeen) {
        count.seen++;
        continue;
      }
      count.kept++;
      const payTop = job.payTopUsd ?? payTopFromText(job.text);
      candidates.push({
        ...job,
        payTopUsd: payTop,
        location_check: classifyLocation(job),
        level_from_years: !SENIOR.test(job.title),
        age_days: ageDays(job.postedAt, now),
        seen: seenEntry || undefined,
      });
    }
    counts.push(count);
  }
  candidates.sort((a, b) => (a.age_days ?? 999) - (b.age_days ?? 999));
  return { candidates, counts };
}

// ---------- source yield ----------

const SOURCE_PATTERNS = [
  ["ats-boards", /watchlist|careers page|greenhouse|ashby|lever|\bats\b/i],
  ["techjobsforgood", /techjobsforgood|tech jobs for good/i],
  ["climatebase", /climatebase/i],
  ["builtin-local", /built ?in/i],
  ["80000hours", /80,?000/i],
  ["hn-who-is-hiring", /\bhn\b|who is hiring/i],
  ["general-catalyst", /general catalyst/i],
  ["obvious", /obvious/i],
  ["wellfound", /wellfound/i],
  ["hiring-cafe", /hiring ?\.?cafe/i],
  ["yc-jobs", /y ?combinator|\byc\b|work at a startup/i],
];
const YC_SOURCE = SOURCE_PATTERNS.find(([name]) => name === "yc-jobs")[1];
const INTERVIEWING = /screen|interview|intro|call|onsite|final|offer/i;

// Rows, applications and interviews per source, from the "Source: ..." part of each row's Notes.
// A row found on two boards counts for both.
function sourceYield(values) {
  const rows = Array.isArray(values) ? values : values.values;
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const cell = (row, name) => (row[header.indexOf(name)] || "").trim();
  const totals = {};
  for (const row of rows.slice(1)) {
    const source = cell(row, "notes").match(/source:([^.]*)/i)?.[1] || "";
    const matched = SOURCE_PATTERNS.filter(([, pattern]) => pattern.test(source)).map(([name]) => name);
    for (const name of matched.length ? matched : ["not recorded"]) {
      const t = (totals[name] ||= { rows: 0, applied: 0, interviewing: 0 });
      t.rows++;
      if (cell(row, "date applied")) t.applied++;
      if (INTERVIEWING.test(cell(row, "status"))) t.interviewing++;
    }
  }
  return totals;
}

// ---------- feed coverage ----------

// Rows found since `since` through a browser source (not an ATS board), split by whether boards.json has the company.
function feedCoverage(values, boards, { since }) {
  const rows = Array.isArray(values) ? values : values.values;
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const cell = (row, name) => (row[header.indexOf(name)] || "").trim();
  const fed = new Set(boards.map((b) => b.company.toLowerCase()));
  const covered = [];
  const missing = [];
  for (const row of rows.slice(1)) {
    const notes = cell(row, "notes");
    const source = notes.match(/source:([^.]*)/i)?.[1] || "";
    const found = notes.match(/Found (\d{4}-\d{2}-\d{2})/)?.[1] || "";
    // ATS boards and YC are both read by the feed, so neither counts as browser-found.
    if (!source || SOURCE_PATTERNS[0][1].test(source) || YC_SOURCE.test(source) || found < since) continue;
    const entry = { company: cell(row, "company"), role: cell(row, "role"), source: source.trim() };
    (fed.has(entry.company.toLowerCase()) ? covered : missing).push(entry);
  }
  return { covered, missing };
}

// ---------- validating tracker rows ----------

function validateRows(values) {
  const rows = Array.isArray(values) ? values : values.values;
  const errors = [];
  rows.forEach((row, i) => {
    const [link, company, role, dateApplied, status, fit, comp, location, notes, glassdoor, whatTheyDo] = row.map((c) => (c ?? "").trim());
    const where = `row ${i + 1} (${company || "?"} - ${role || "?"})`;
    if (!/^https?:\/\//.test(link)) errors.push(`${where}: Link must be the posting URL`);
    for (const [name, value] of [
      ["Company", company],
      ["Role", role],
      ["Tier/Fit", fit],
      ["Comp", comp],
      ["Location/Remote", location],
      ["Notes", notes],
      ["Glassdoor", glassdoor],
      ["What they do", whatTheyDo],
    ]) {
      if (!value) errors.push(`${where}: ${name} is empty`);
    }
    if (dateApplied || status) errors.push(`${where}: Date Applied and Status must stay blank`);
    if (comp && comp !== "Not posted") {
      const top = payTopFromText(comp) ?? (/^\$[\d,]+$/.test(comp) ? parseAmount(comp) : null);
      if (top === null) errors.push(`${where}: Comp must look like "$182,000-$250,000" or be "Not posted"`);
      else if (top < PAY_FLOOR_USD) errors.push(`${where}: Comp tops out at $${top}, below the $${PAY_FLOOR_USD} floor`);
    }
    if (location && !LOCATION_OK.test(location)) errors.push(`${where}: Location/Remote must quote remote or home-area wording`);
    if (glassdoor && !/^(\d\.\d \([\d,]+(, unverified)?\)|None found|Not verified)$/.test(glassdoor)) {
      errors.push(`${where}: Glassdoor must be "4.2 (334)", "4.0 (24, unverified)", "None found" or "Not verified"`);
    }
    if (notes && !/Found \d{4}-\d{2}-\d{2}/.test(notes)) errors.push(`${where}: Notes must end with "Found YYYY-MM-DD"`);
  });
  return errors;
}

// ---------- CLI ----------

const DETAIL_CONCURRENCY = 8;
const WORKDAY_PAGE_SIZE = 20;
const SMARTRECRUITERS_PAGE_SIZE = 100;
const WORKDAY_SEARCHES = ["engineer", "developer", "technical staff"];

async function requestJson(url, body) {
  const options = body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {};
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchWorkday(board) {
  const api = boardUrl(board);
  const listed = new Map();
  for (const searchText of WORKDAY_SEARCHES) {
    // Workday reports the total only on the first page.
    let total = Infinity;
    for (let offset = 0; offset < total; offset += WORKDAY_PAGE_SIZE) {
      const page = await requestJson(`${api}/jobs`, { limit: WORKDAY_PAGE_SIZE, offset, searchText, appliedFacets: {} });
      if (offset === 0) total = page.total;
      if (!page.jobPostings?.length) break;
      for (const posting of page.jobPostings) listed.set(posting.externalPath, posting);
    }
  }
  const wanted = [...listed.values()].filter((p) => titleCouldPass(p.title));
  return inBatches(wanted, DETAIL_CONCURRENCY, async (p) => fromWorkday(board.company, (await requestJson(api + p.externalPath)).jobPostingInfo));
}

async function fetchSmartRecruiters(board) {
  const api = boardUrl(board);
  const listed = [];
  for (let offset = 0, total = Infinity; offset < total; offset += SMARTRECRUITERS_PAGE_SIZE) {
    const page = await requestJson(`${api}?limit=${SMARTRECRUITERS_PAGE_SIZE}&offset=${offset}`);
    total = page.totalFound;
    if (!page.content.length) break;
    listed.push(...page.content);
  }
  const wanted = listed.filter((p) => titleCouldPass(p.name));
  return inBatches(wanted, DETAIL_CONCURRENCY, async (p) => fromSmartRecruiters(board.company, await requestJson(`${api}/${p.id}`)));
}

async function requestText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

// A YC role page lists postings without descriptions, so each passing title's own page is read too.
// A posting page that's gone (404 while the list still shows it) leaves the listing's own fields.
async function fetchYc(board) {
  const listed = inertiaProps(await requestText(boardUrl(board))).jobPostings || [];
  const wanted = listed.filter((p) => titleCouldPass(p.title));
  return inBatches(wanted, DETAIL_CONCURRENCY, async (p) => {
    const page = await requestText(YC_BASE + p.url).catch(() => null);
    return fromYc(page ? { ...p, ...inertiaProps(page).job } : p);
  });
}

async function fetchBoardJobs(board) {
  if (board.ats === "yc") return fetchYc(board);
  if (board.ats === "workday") return fetchWorkday(board);
  if (board.ats === "smartrecruiters") return fetchSmartRecruiters(board);
  return normalizeBoard(board, await requestJson(boardUrl(board)));
}

async function fetchBoards(boards) {
  return Promise.all(
    boards.map(async (board) => {
      try {
        return { board, jobs: await fetchBoardJobs(board) };
      } catch (e) {
        return { board, jobs: [], error: e.message };
      }
    }),
  );
}

async function probeBoard(ats, slug) {
  try {
    const res = await fetch(boardUrl({ ats, slug }), { signal: AbortSignal.timeout(30000) });
    if (!res.ok) return null;
    const body = await res.json();
    // SmartRecruiters answers any slug with an empty list, so an empty one isn't a match.
    if (ats === "smartrecruiters") {
      return body.totalFound > 0 ? { ats, slug, jobs: body.totalFound, titles: body.content.map((j) => j.name) } : null;
    }
    const jobs = ats === "lever" ? body : body.jobs;
    return Array.isArray(jobs) ? { ats, slug, jobs: jobs.length, titles: jobs.map((j) => j.title || j.text) } : null;
  } catch {
    return null;
  }
}

// Greenhouse is the only ATS whose API names the company, which catches a slug that belongs to someone else.
async function greenhouseBoardName(slug) {
  try {
    const res = await fetch(`https://boards-api.greenhouse.io/v1/boards/${slug}`, { signal: AbortSignal.timeout(30000) });
    return res.ok ? (await res.json()).name : null;
  } catch {
    return null;
  }
}

async function discoverBoard(company) {
  const probes = slugCandidates(company).flatMap((slug) => ATS_NAMES.map((ats) => probeBoard(ats, slug)));
  const best = pickBoard((await Promise.all(probes)).filter(Boolean));
  if (!best) return null;
  const boardName = best.ats === "greenhouse" ? await greenhouseBoardName(best.slug) : null;
  return { ...best, boardName };
}

async function inBatches(items, size, work) {
  const results = [];
  for (let i = 0; i < items.length; i += size) results.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  return results;
}

function argValue(args, flag) {
  const i = args.indexOf(flag);
  return i === -1 ? null : args[i + 1];
}

function readJson(file, what) {
  if (!file || !fs.existsSync(file)) throw new Error(`${what}: file not found (${file}).`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// A run's problems live in candidates.json beside the feed's board errors, so the next fetch starts them fresh.
function addProblem(run, source, message, at = new Date().toISOString()) {
  return { ...run, problems: [...(run.problems || []), { source, message, at }] };
}

async function main(args) {
  const [command, ...rest] = args;
  const seen = readSeen();
  if (command === "fetch") {
    const knownFile = argValue(rest, "--known");
    if (!knownFile) throw new Error("fetch needs --known <tracker.json> (the get_values result for Untitled!A:K) so tracked roles are skipped.");
    const known = readKnown(readJson(knownFile, "--known"));
    const boards = readBoards();
    const jobsByBoard = await fetchBoards(boards);
    const dumpFile = argValue(rest, "--dump");
    if (dumpFile) {
      const all = jobsByBoard.flatMap(({ jobs }) => jobs.map((job) => ({ ...job, dropped_by: screen(job) || "kept" })));
      fs.writeFileSync(dumpFile, JSON.stringify(all) + "\n");
    }
    const { candidates, counts } = selectCandidates(jobsByBoard, { known, seen, includeSeen: rest.includes("--include-seen") });
    fs.writeFileSync(CANDIDATES_FILE, JSON.stringify({ fetchedAt: new Date().toISOString(), counts, candidates }, null, 1) + "\n");
    for (const c of counts) {
      console.log(`${c.company} (${c.ats}): ${c.error ? `ERROR ${c.error}` : `${c.open} open, ${c.kept} new, ${c.tracked} tracked, ${c.seen} seen`}`);
    }
    console.log(`\n${candidates.length} candidates -> ${path.relative(process.cwd(), CANDIDATES_FILE)}`);
    for (const c of candidates) {
      console.log(
        `- [${c.age_days ?? "?"}d] ${c.company}: ${c.title} | ${c.location} | ${c.payTopUsd ? `top $${c.payTopUsd}` : "pay not posted"}${c.location_check === "unclear" ? " | LOCATION UNCLEAR" : ""}${c.level_from_years ? " | LEVEL FROM YEARS ASKED" : ""}`,
      );
    }
    return 0;
  }
  if (command === "mark") {
    const [url, verdict, ...reason] = rest;
    if (!url || !VERDICTS.includes(verdict) || !reason.length) {
      throw new Error(`usage: mark <url> <${VERDICTS.join("|")}> <reason>`);
    }
    const candidate = fs.existsSync(CANDIDATES_FILE)
      ? JSON.parse(fs.readFileSync(CANDIDATES_FILE, "utf8")).candidates.find((c) => canonicalUrl(c.url) === canonicalUrl(url))
      : null;
    seen.postings[canonicalUrl(url)] = {
      company: candidate?.company,
      title: candidate?.title,
      verdict,
      reason: reason.join(" "),
      date: new Date().toISOString().slice(0, 10),
    };
    writeSeen(seen);
    console.log(`marked ${verdict}: ${candidate ? `${candidate.company} - ${candidate.title}` : url}`);
    return 0;
  }
  if (command === "sources") {
    const now = Date.now();
    for (const source of BROWSER_SOURCES) {
      const last = seen.sources[source] ?? seen.sources[Object.keys(SOURCE_ALIASES).find((old) => SOURCE_ALIASES[old] === source)];
      const hours = last ? (now - new Date(last)) / 3600000 : null;
      const recheckHours = LIST_RECHECK_HOURS[source] ?? SOURCE_RECHECK_HOURS;
      const due = hours === null || hours >= recheckHours;
      console.log(`${source}: ${last ? `checked ${hours.toFixed(1)}h ago (${last})` : "never checked"} -> ${due ? "DUE" : "skip"}`);
    }
    return 0;
  }
  if (command === "checked") {
    const source = SOURCE_ALIASES[rest[0]] ?? rest[0];
    if (!BROWSER_SOURCES.includes(source)) throw new Error(`Unknown source "${source}"; expected one of: ${BROWSER_SOURCES.join(", ")}`);
    seen.sources[source] = new Date().toISOString();
    writeSeen(seen);
    console.log(`recorded ${source} checked at ${seen.sources[source]}`);
    return 0;
  }
  if (command === "problem") {
    const [source, ...message] = rest;
    if (!source || !message.length) throw new Error("usage: problem <source> <what went wrong>");
    const run = fs.existsSync(CANDIDATES_FILE) ? JSON.parse(fs.readFileSync(CANDIDATES_FILE, "utf8")) : { counts: [], candidates: [] };
    fs.writeFileSync(CANDIDATES_FILE, JSON.stringify(addProblem(run, source, message.join(" ")), null, 1) + "\n");
    console.log(`recorded problem with ${source}`);
    return 0;
  }
  if (command === "yield") {
    for (const [source, t] of Object.entries(sourceYield(readJson(rest[0], "yield")))) {
      console.log(`${source}: ${t.rows} rows, ${t.applied} applied, ${t.interviewing} interviewing`);
    }
    return 0;
  }
  if (command === "coverage") {
    const since = argValue(rest, "--since") || new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const boards = readBoards();
    const { covered, missing } = feedCoverage(readJson(rest[0], "coverage"), boards, { since });
    const total = covered.length + missing.length;
    console.log(`Browser-found rows since ${since}: ${total}; company already in the feed: ${covered.length}${total ? ` (${Math.round((100 * covered.length) / total)}%)` : ""}`);
    for (const r of missing) console.log(`  not in feed: ${r.company} - ${r.role} (${r.source})`);
    return 0;
  }
  if (command === "validate") {
    const errors = validateRows(readJson(rest[0], "validate"));
    for (const e of errors) console.log(e);
    console.log(errors.length ? `${errors.length} problem(s)` : "all rows pass");
    return errors.length ? 1 : 0;
  }
  if (command === "discover") {
    if (!rest[0] || !fs.existsSync(rest[0])) throw new Error('usage: discover <companies.txt> (one company per line; text after "|" is ignored)');
    const boards = readBoards();
    const listed = new Set(boards.map((b) => b.company.toLowerCase()));
    const source = argValue(rest, "--source");
    const names = fs
      .readFileSync(rest[0], "utf8")
      .split("\n")
      .map((line) => line.split("|")[0].trim())
      .filter(Boolean);
    const newNames = [...new Set(names)].filter((name) => !listed.has(name.toLowerCase()));
    const results = await inBatches(newNames, DISCOVER_CONCURRENCY, async (company) => ({ company, board: await discoverBoard(company) }));
    for (const { company, board } of results) {
      if (!board) {
        console.log(`none   ${company}`);
        continue;
      }
      const sample =
        board.titles
          .filter((t) => ENGINEERING.test(t))
          .slice(0, 2)
          .join("; ") || board.titles.slice(0, 2).join("; ");
      console.log(`found  ${company} -> ${board.ats}/${board.slug} (${board.jobs} jobs${board.boardName ? `, board "${board.boardName}"` : ""}) ${sample}`);
      boards.push({ company, ats: board.ats, slug: board.slug, ...(source ? { source } : {}) });
    }
    writeBoards(boards);
    const added = results.filter((r) => r.board).length;
    console.log(
      `\n${added} of ${newNames.length} added to boards.json (${names.length - newNames.length} already listed). Check the board names and samples; remove any that belong to a different company.`,
    );
    return 0;
  }
  if (command === "hiringcafe-script") {
    const since = argValue(rest, "--since") || new Date(Date.now() - HIRING_CAFE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10);
    // The block keeps the crawl's consts out of the page's global scope, so a second paste doesn't throw.
    process.stdout.write(
      `window.HIRING_CAFE_CONFIG = ${JSON.stringify(hiringCafeConfig(since, { healthcareOnly: rest.includes("--healthcare") }))};\n{\n${fs.readFileSync(HIRING_CAFE_CRAWL_FILE, "utf8")}}\n`,
    );
    return 0;
  }
  if (command === "hiringcafe") {
    const knownFile = argValue(rest, "--known");
    if (!rest[0] || !knownFile) throw new Error("usage: hiringcafe <result.json> --known <tracker.json>");
    const result = readJson(rest[0], "hiringcafe");
    const boards = readBoards();
    const { newBoards, others, problems } = importHiringCafe(result, boards, { known: readKnown(readJson(knownFile, "--known")), seen });
    for (const q of result.queries) {
      console.log(
        `"${q.query}"${q.payFilter ? " (pay filter)" : ""}${q.healthcare ? " (healthcare industries)" : ""}: ${q.pages} pages, ${q.hits} hits, ${q.kept} kept, ${q.error ? `ERROR ${q.error}` : `ended: ${q.ended}`}`,
      );
    }
    writeBoards([...boards, ...newBoards]);
    console.log(`\n${newBoards.length} new boards added to boards.json (of ${result.boards.length} in the crawl); run fetch to read them.`);
    for (const b of newBoards) console.log(`  + ${b.company} (${b.ats}/${b.slug})`);
    console.log(`\n${others.length} roles on other ATSs to judge (not tracked or seen):`);
    for (const r of others) {
      console.log(`- [${r.posted}] ${r.company}: ${r.title} | ${r.source} | ${r.pay ? `$${r.pay}` : "pay not posted"} | ${r.url}`);
    }
    if (problems.length) console.log(`\nPARTIAL CRAWL (after fetch, record with: problem hiring-cafe <...>):\n${problems.map((p) => `  ${p}`).join("\n")}`);
    return problems.length ? 1 : 0;
  }
  throw new Error(
    "usage: sweep.js fetch|mark|sources|checked|problem|validate|yield|discover|coverage|hiringcafe-script|hiringcafe (see the comment at the top of scripts/sweep.js)",
  );
}

if (require.main === module) {
  if (fs.existsSync(LOCAL_CONFIG_FILE)) applyLocalConfig(JSON.parse(fs.readFileSync(LOCAL_CONFIG_FILE, "utf8")));
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e.message);
      process.exit(2);
    },
  );
}

module.exports = {
  applyLocalConfig,
  mergeBoards,
  hiringCafeConfig,
  importHiringCafe,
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
  isKnown,
  selectCandidates,
  validateRows,
  canonicalUrl,
};
