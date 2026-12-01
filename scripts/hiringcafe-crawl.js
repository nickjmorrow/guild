// HiringCafe crawl, run inside the built-in browser on https://hiringcafe.com/classic (Cloudflare blocks
// plain Node requests, so it can't live in sweep.js). Don't paste this file directly: run
// `node scripts/sweep.js hiringcafe-script`, which prepends the config (date window and sweep.js's title rules),
// and paste its output into javascript_tool. The crawl runs in the background; read
// `JSON.stringify(window.__hiringCafe)` in later calls until status is "done", save it to the scratchpad and
// run `sweep.js hiringcafe <file>`.
//
// It returns little on purpose: the boards (Greenhouse/Ashby/Lever/Workday) behind recent senior US hits, which
// `fetch` then reads in full with the usual dedupe, plus compact rows for hits on other ATSs.

const HC_HEALTHCARE_INDUSTRIES = [
  "Health Insurance & Managed Care",
  "Hospitals & Health Systems",
  "Physician Practices & Outpatient Clinics",
  "Behavioral & Mental Health",
  "Home Healthcare",
  "Home Care & Senior Care Services",
  "Hospice & Palliative Care",
  "Skilled Nursing & Long-Term Care",
  "Dental Care",
  "Pharmacies & Drug Retail",
  "Pharmaceutical Manufacturing",
  "Medical Labs & Diagnostics",
  "Medical Device Manufacturing",
  "Biotechnology",
  "Life Sciences Tools & Diagnostics",
  "Public Health Agencies",
];
const HC_QUERIES = [
  ...["senior software engineer", "senior full stack engineer", "senior frontend engineer", "senior product engineer"].map((searchQuery) => ({
    searchQuery,
    restrictJobsToTransparentSalaries: true,
    maxCompensationLowEnd: String(globalThis.HIRING_CAFE_CONFIG?.payFloor ?? 150000),
  })),
  { searchQuery: "senior software engineer" },
  { searchQuery: "senior full stack engineer" },
  // Healthcare is the top mission area, so one
  // query reads every healthcare company HiringCafe labels, whatever the title wording. Labels checked 2026-11-04.
  { searchQuery: "software engineer", industries: HC_HEALTHCARE_INDUSTRIES },
];
const HC_BASE_STATE = {
  workplaceTypes: ["Remote"],
  seniorityLevel: ["Senior Level"],
  roleTypes: ["Individual Contributor"],
  sortBy: "date",
};
// Date-sorted pages still mix in older postings; stop once two pages in a row are mostly old.
const HC_STOP_RECENT_SHARE = 0.1;
const HC_MAX_PAGES = 40;
// No pause between pages: requests are sequential and a crawl is ~40 of them, and a hidden pane stretches
// timers to about a minute. When it's rate limiting, HiringCafe holds some requests open for over 10s and
// answers others in ~1s (2026-11-04), so a request that hangs is abandoned and retried.
const HC_REQUEST_TIMEOUT_MS = 45000;
// It can also answer with an HTML page instead of JSON when it throttles a burst (seen 2026-11-04).
const HC_RETRY_DELAYS_MS = [5000, 15000, 45000];
const HC_ATS = { grnhse: "greenhouse", ashby: "ashby", lever: "lever", workday: "workday" };

// "<tenant>.wdN.myworkdayjobs.com/<site>" from an apply URL, skipping a locale segment like "en-US".
function hcWorkdaySlug(applyUrl) {
  const m = String(applyUrl).match(/^https?:\/\/([^/]+\.myworkdayjobs\.com)\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)/);
  return m ? `${m[1].toLowerCase()}/${m[2]}` : null;
}

function hcBoard(hit) {
  const ats = HC_ATS[hit.source];
  if (!ats) return null;
  const slug = ats === "workday" ? hcWorkdaySlug(hit.apply_url) : decodeURIComponent(hit.board_token || "");
  return slug ? { ats, slug } : null;
}

// null when the hit is worth keeping, else why not.
function hcSkipReason(hit, config) {
  const v = hit.v5_processed_job_data || {};
  const title = hit.job_information?.title || "";
  const rx = (name) => new RegExp(config.rules[name], "i");
  if ((v.estimated_publish_date || "").slice(0, 10) < config.since) return "old";
  const countries = v.workplace_countries || [];
  if (countries.length && !countries.some((c) => /^(us|usa|united states)$/i.test(c))) return "not US";
  const states = v.workplace_states || [];
  if (states.length && !states.some((s) => /illinois/i.test(s))) return "states exclude IL";
  if (!rx("engineering").test(title) || rx("wrongLevel").test(title) || rx("juniorOrMid").test(title)) return "title";
  if (rx("forwardDeployed").test(title)) return "title";
  if (rx("wrongType").test(title) && !rx("fullStackOrFrontend").test(title)) return "title";
  if (v.yearly_max_compensation && v.yearly_max_compensation < config.payFloor) return "pay";
  if (rx("noGoIndustry").test((hit.attributed_org_card?.industries || []).join(" / "))) return "no-go industry";
  return null;
}

// For hits whose board the feed can't read: the title must say Senior (not Staff or above), since there's no
// posting text to check the years asked.
function hcIsSeniorTitle(title, config) {
  return new RegExp(config.rules.seniorOnly, "i").test(title) && !new RegExp(config.rules.aboveSenior, "i").test(title);
}

// HiringCafe's own date filter, wide enough to cover config.since (7 days by default; --since widens a backfill).
function hcWindowDays(since, now = new Date()) {
  return Math.max(1, Math.ceil((now - new Date(`${since}T00:00:00Z`)) / 86400000) + 1);
}

function hcShouldStop(recentShares) {
  const last = recentShares.slice(-2);
  return last.length === 2 && last.every((share) => share < HC_STOP_RECENT_SHARE);
}

// Kept small: the result travels back through a tool call, and the posting page has the details.
function hcRow(hit) {
  const v = hit.v5_processed_job_data || {};
  return {
    company: v.company_name,
    title: hit.job_information?.title,
    url: hit.apply_url,
    source: hit.source,
    pay: v.yearly_max_compensation ? `${v.yearly_min_compensation || ""}-${v.yearly_max_compensation}` : null,
    posted: (v.estimated_publish_date || "").slice(0, 10),
  };
}

async function hcCrawl(config) {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const state = { status: "running", since: config.since, queries: [], boards: {}, others: {}, startedAt: new Date().toISOString() };
  window.__hiringCafe = state;
  let buildId = window.__NEXT_DATA__?.buildId;

  async function refreshBuildId() {
    const html = await (await fetch("/classic")).text();
    buildId = (html.match(/"buildId":"([^"]+)"/) || [])[1] || buildId;
  }

  async function readPage(searchState, page) {
    for (let attempt = 0; attempt <= HC_RETRY_DELAYS_MS.length; attempt++) {
      try {
        const url = `/_next/data/${buildId}/classic.json?searchState=${encodeURIComponent(JSON.stringify(searchState))}&page=${page}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(HC_REQUEST_TIMEOUT_MS) });
        if (res.status === 404) {
          await refreshBuildId();
          throw new Error("404 (new build id?)");
        }
        const body = await res.json();
        return body.pageProps?.ssrHits || [];
      } catch (e) {
        if (attempt === HC_RETRY_DELAYS_MS.length) throw e;
        await sleep(HC_RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  for (const query of HC_QUERIES.filter((q) => !config.healthcareOnly || q.industries)) {
    const searchState = { ...HC_BASE_STATE, dateFetchedPastNDays: hcWindowDays(config.since), ...query };
    const report = {
      query: query.searchQuery,
      payFilter: !!query.restrictJobsToTransparentSalaries,
      healthcare: !!query.industries,
      pages: 0,
      hits: 0,
      kept: 0,
      ended: null,
      error: null,
    };
    state.queries.push(report);
    const recentShares = [];
    for (let page = 0; page < HC_MAX_PAGES; page++) {
      let hits;
      try {
        hits = await readPage(searchState, page);
      } catch (e) {
        report.error = `page ${page}: ${e.message}`;
        break;
      }
      report.pages++;
      state.lastPageAt = new Date().toISOString();
      if (!hits.length) {
        report.ended = "no more results";
        break;
      }
      report.hits += hits.length;
      const recent = hits.filter((h) => (h.v5_processed_job_data?.estimated_publish_date || "").slice(0, 10) >= config.since);
      recentShares.push(recent.length / hits.length);
      for (const hit of hits) {
        if (hcSkipReason(hit, config)) continue;
        report.kept++;
        const board = hcBoard(hit);
        const company = hit.v5_processed_job_data?.company_name || hit.board_token;
        if (board) state.boards[`${board.ats}|${board.slug.toLowerCase()}`] = { company, ...board };
        else if (hcIsSeniorTitle(hit.job_information?.title || "", config)) state.others[hit.apply_url] = hcRow(hit);
      }
      if (hcShouldStop(recentShares)) {
        report.ended = "past the date window";
        break;
      }
    }
    if (!report.ended && !report.error) report.ended = `page cap (${HC_MAX_PAGES})`;
  }
  state.boards = Object.values(state.boards);
  state.others = Object.values(state.others);
  state.status = "done";
  state.finishedAt = new Date().toISOString();
  return state;
}

if (typeof module !== "undefined") {
  module.exports = { hcWorkdaySlug, hcBoard, hcSkipReason, hcIsSeniorTitle, hcShouldStop, hcRow, hcWindowDays, HC_QUERIES, HC_HEALTHCARE_INDUSTRIES };
} else {
  hcCrawl(window.HIRING_CAFE_CONFIG).catch((e) => {
    window.__hiringCafe = { ...window.__hiringCafe, status: "failed", error: String(e) };
  });
  ('HiringCafe crawl started; read JSON.stringify(window.__hiringCafe) until status is "done"');
}
