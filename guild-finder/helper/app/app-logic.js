// What the Guild app shows, kept apart from the DOM so node can test it.

const byId = (a, b) => a.id - b.id;

const HEALTHCARE = /health|medic|clinic|patient|hospital|pharma|therap|mental|dental|veterinar|\bcare\b/i;
const OTHER_MISSION =
  /climate|clean energy|renewable|solar|\benergy\b|environment|sustainab|food security|food waste|food access|agricultur|farm|peace|human rights|equality|poverty|economic development|public infrastructure|public service|civic|government|education|edtech|school|learning/i;

/** The industry a job's notes name ("Industry: healthcare. ..."), else its plain-language `what`. */
const industryText = (j) => (j.notes || "").match(/Industry:\s*([^.]*)/i)?.[1] ?? j.what ?? "";

/** 0 for healthcare, 1 for the other mission areas, 2 for everything else. */
export function missionRank(j) {
  const text = industryText(j);
  if (HEALTHCARE.test(text)) return 0;
  return OTHER_MISSION.test(text) ? 1 : 2;
}

const DAY_MS = 86400000;
/** A bare date reads as that day; a timestamp as its local day. */
const shortDate = (iso) => new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** One line for a Today card: the industry the notes name and how old the posting is. The sweep writes
 *  "Posted 2026-10-02" (or "Posted ~2 weeks ago" with "Found <date>"); with neither, when Guild got the job. */
export function postingLine(j, now = new Date()) {
  const notes = j.notes || "";
  const industry = notes.match(/Industry:\s*([^.]*)/i)?.[1]?.trim() ?? "";
  const postedIso = notes.match(/Posted (\d{4}-\d{2}-\d{2})/)?.[1];
  const postedText = notes.match(/Posted (~?[^.,(]*ago)/)?.[1]?.trim();
  const found = notes.match(/Found (\d{4}-\d{2}-\d{2})/)?.[1];
  let age;
  if (postedIso) {
    const days = Math.max(0, Math.floor((now - new Date(`${postedIso}T00:00:00`)) / DAY_MS));
    age = `Posted ${shortDate(postedIso)} (${days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`})`;
  } else if (postedText) {
    age = found ? `Posted ${postedText} as of ${shortDate(found)}` : `Posted ${postedText}`;
  } else if (j.createdAt) {
    age = `Added ${shortDate(j.createdAt)}`;
  }
  return [industry && industry[0].toUpperCase() + industry.slice(1), age].filter(Boolean).join(" · ");
}

const byMission = (a, b) => missionRank(a) - missionRank(b);
/** Mission roles first, then best fit, oldest first among equals. */
const byFit = (a, b) => byMission(a, b) || b.fitScore - a.fitScore || byId(a, b);
const isScored = (j) => typeof j.fitScore === "number";

/** Today's list: the `limit` ready jobs that rank highest (mission first, then fit) and how many more there are,
 *  ready jobs that couldn't be scored (sites with no posting API) so they never sink out of sight, and
 *  everything blocked or still waiting to be prepared. */
export function todayList(jobs, limit = 10) {
  const sorted = [...jobs].sort(byId);
  const ready = sorted.filter((j) => j.status === "ready");
  const scored = ready.filter(isScored).sort(byFit);
  return {
    ready: scored.slice(0, limit),
    moreReady: Math.max(0, scored.length - limit),
    unscored: ready.filter((j) => !isScored(j)).sort((a, b) => byMission(a, b) || byId(a, b)),
    blocked: sorted.filter((j) => j.status === "blocked"),
    preparing: sorted.filter((j) => j.status === "preparing" || j.status === "queued"),
  };
}

/** Answers by what the user needs to do. A candidate for a question that already has approved answers carries
 *  `alongside` (their values: approving adds to them, it replaces none) and is listed after the candidates for new questions. */
export function groupAnswers(answers) {
  const approved = answers.filter((a) => a.status === "approved").sort(byId);
  const approvedValues = new Map();
  for (const a of approved) approvedValues.set(a.key, [...(approvedValues.get(a.key) || []), a.value]);
  const candidates = answers
    .filter((a) => a.status === "candidate")
    .map((a) => (approvedValues.has(a.key) ? { ...a, alongside: approvedValues.get(a.key) } : a))
    .sort((a, b) => Number("alongside" in a) - Number("alongside" in b) || byId(a, b));
  return { needed: answers.filter((a) => a.status === "needed").sort(byId), candidates, approved };
}

/** Jobs still on the way to being applied to; History lists everything else. */
const IN_PREP = new Set(["queued", "preparing", "ready", "blocked"]);

/** Applications for the History tab: newest Date Applied first (undated last, newest first), narrowed to one
 *  stage and/or to applications whose text contains `text`. */
export function historyList(jobs, { stage = "", text = "" } = {}) {
  const q = text.trim().toLowerCase();
  return jobs
    .filter((j) => !IN_PREP.has(j.status))
    .filter((j) => !stage || j.status === stage)
    .filter((j) => !q || [j.company, j.role, j.statusNote, j.notes, j.location, j.tier, j.what].some((v) => (v || "").toLowerCase().includes(q)))
    .sort((a, b) => (b.dateApplied || "").localeCompare(a.dateApplied || "") || b.id - a.id);
}

const INBOX_VERBS = { "add-row": "added", "fill-date": "marked applied", decline: "marked rejected" };

/** One line for the Check email button: what the emails changed, grouped by what was done. */
export function inboxSummary(changes) {
  if (!changes.length) return "Checked email: no new application or rejection emails.";
  const parts = Object.entries(INBOX_VERBS)
    .map(([action, verb]) => [verb, changes.filter((c) => c.action === action).map((c) => c.company)])
    .filter(([, companies]) => companies.length)
    .map(([verb, companies]) => `${verb} ${companies.join(", ")}`);
  return `Checked email: ${parts.join("; ")}.`;
}
