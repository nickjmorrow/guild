// Inbox feed for the Guild app: reads hiring-system emails in Gmail and hands them to the Guild app, which keeps
// your applications (a Google Sheet holds the email events).
// - Every 15 min run() records each new "thanks for applying" or rejection email as an event in the
//   "Email events" tab of the old spreadsheet.
// - doGet (the deployed web app, locked by the INBOX_KEY script property) hands the Guild app the events it
//   hasn't seen; with scan=1 (the app's Check email button) it runs run() first, so nothing waits for the timer. The app matches each one to an application with decide() below (it loads this file), marks
//   rejections DECLINED, fills Date Applied, and adds applications it didn't have.
// - doPost archives the confirmation threads the app matched. Rejections are never archived: a thread holding
//   one is refused here whatever the app asks, so the user always sees them.
// Install: paste into a project at script.google.com, set SPREADSHEET_ID below to your sheet's id, run setup() once and
// copy the key it logs, then Deploy > New deployment > Web app (execute as Me, access Anyone).

const SPREADSHEET_ID = "REPLACE_WITH_YOUR_SPREADSHEET_ID";
const EVENTS_TAB = "Email events";
const EVENTS_HEADER = ["Message ID", "Thread ID", "Email date", "Kind", "Subject", "From", "Body"];
const SEARCH_QUERY = 'newer_than:3d -from:me (applying OR application OR applied OR "your interest")';
const MAX_THREADS = 50;
const MAX_BODY_CHARS = 6000;
// Email dates are written in the script's own time zone (File > Project settings).
const TIME_ZONE = typeof Session === "undefined" ? "UTC" : Session.getScriptTimeZone();
const RUN_EVERY_MINUTES = 15;
const DECLINED = "DECLINED";
// Confirmation outcomes whose thread the Guild app asks to archive. 'log' (unmatched) stays in the inbox.
const ARCHIVED_ACTIONS = ["fill-date", "skip", "add-row"];
// A row's role counts as named in the email when this share of its words appears there.
const ROLE_MATCH = 0.75;

const REJECTION_PATTERNS = [
  /regret to inform/,
  /(did not|decided not to|unable to) (select|move forward|proceed)/,
  /not (to )?(be )?mov(e|ing) forward with your/,
  /(not been|was not|were not) selected/,
  /(move|moving) forward with other candidates/,
  /decided to (pursue|proceed with) other candidates/,
  /no longer (under consideration|being considered)/,
  /(position|role) has (been filled|closed)/,
];
const APPLIED_PATTERNS = [
  /thanks? (you )?for (applying|your application|submitting your application)/,
  /(received|submitted|receipt of) your application/,
  /application (has been |was )?(successfully )?(received|submitted)/,
  /(taking the time to|decided to|time you('ve| have)? taken to) apply/,
  /^your application (for|to) /,
];
const GENERIC_COMPANY_WORDS = ["health", "inc", "labs", "ai", "technologies", "technology", "co", "the", "pbc", "hq", "clinic"];
const ROLE_STOPWORDS = ["remote", "the", "and", "of", "a", "us", "usa"];
const LEVEL_WORDS = ["junior", "mid", "senior", "staff", "principal", "lead"];

// ---------- pure logic (tested in tracker-autofill.test.js) ----------

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/&amp;/g, "&")
    .replace(/&#39;|’/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function words(text) {
  return normalize(text)
    .split(/[^a-z0-9+#]+/)
    .filter(Boolean);
}

/** 'rejected', 'applied' or null. Rejection wins: rejections often open with "thank you for applying". */
function classifyEmail(subject, body) {
  const text = normalize(subject + "\n" + body);
  if (REJECTION_PATTERNS.some((p) => p.test(text))) return "rejected";
  const subjectText = normalize(subject);
  if (APPLIED_PATTERNS.some((p) => p.test(text) || p.test(subjectText))) return "applied";
  return null;
}

function hasWord(text, phrase) {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp("(^|[^a-z0-9])" + escaped + "($|[^a-z0-9])").test(text);
}

/**
 * The tracker company this email is about, or null. Full names match anywhere; short names ("Zephyr" for
 * "Zephyr Health") only in the subject, the sender, or right after "to/at/in/with/join" in the body.
 */
function findCompany(companies, subject, from, body) {
  const head = normalize(subject + " " + from);
  const all = normalize(subject + " " + from + " " + body);
  const unique = [...new Set(companies.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const company of unique) {
    if (hasWord(all, normalize(company))) return company;
  }
  for (const company of unique) {
    const core = words(company)
      .filter((w) => !GENERIC_COMPANY_WORDS.includes(w))
      .join(" ");
    if (core.length < 3) continue;
    const isCued = new RegExp("(to|at|in|with|join) " + core + "($|[^a-z0-9])").test(all);
    if (hasWord(head, core) || head.includes("@" + core.replace(/ /g, "")) || isCued) return company;
  }
  return null;
}

/** Best-effort company name from the subject (then the body), for rows the tracker doesn't have yet. */
function extractCompany(subject, body) {
  const s = String(subject || "")
    .replace(/[!.]+$/, "")
    .trim();
  const patterns = [
    / at ([^,!-]+?)$/i,
    /(?:applying|application|applied|apply) (?:to|with|at) ([^,!]+?)(?:,| - |$)/i,
    /^your (.+?) application$/i,
    /^(.+?) application (?:confirmation|received)$/i,
    /interest in ([^,!]+?)(?:,| - |$)/i,
  ];
  for (const p of patterns) {
    const m = s.match(p);
    if (m && !/^(our|the|this|a|work at)\b/i.test(m[1])) return m[1].replace(/^work at /i, "").trim();
  }
  const inBody = String(body || "").match(/(?:interest in|applying to|apply to|joining) ([A-Z][\w&'.-]*(?: [A-Z][\w&'.-]*)*)/);
  return inBody ? inBody[1] : "";
}

/** Best-effort role title from the email, or ''. */
function extractRole(subject, body) {
  const text = String(subject || "") + "\n" + String(body || "").replace(/&amp;/g, "&");
  const patterns = [
    /for (?:the|our) (.+?) (?:role|position|opportunity)\b/i,
    /position of (.+?) at /i,
    /application for (.+?)(?:[.,!]| at | - |\n|$)/i,
    /applying (?:for|to) (?:the |our )?(.+?) (?:role|position)\b/i,
    / - (.+?)$/m,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m && /engineer|developer|software|staff|lead/i.test(m[1])) return m[1].trim();
  }
  return "";
}

function shareFound(needleWords, haystackText) {
  if (needleWords.length === 0) return 0;
  const haystack = new Set(words(haystackText));
  return needleWords.filter((w) => haystack.has(w)).length / needleWords.length;
}

/**
 * How well a tracker role matches the email (0..1).
 * Mainly the share of the row role's words found anywhere in the email. When the email names its own
 * role title, the title's words found in the row also count, so "Principal Software Engineer" matches a
 * "Principal Software Engineer (Claims Processing)" row; that reverse share is scaled just under 1 so a
 * row whose every word is in the email still wins a tie. Level words must agree exactly, so "Senior"
 * never matches a "Senior Staff" row.
 */
function roleScore(rowRole, emailText, emailRole) {
  const roleWords = words(rowRole).filter((w) => !ROLE_STOPWORDS.includes(w));
  const rowShare = shareFound(roleWords, emailText);
  if (!emailRole) return rowShare;
  const levels = (text) =>
    words(text)
      .filter((w) => LEVEL_WORDS.includes(w))
      .sort()
      .join(" ");
  if (levels(rowRole) !== levels(emailRole)) return 0;
  const titleShare = shareFound(
    words(emailRole).filter((w) => !ROLE_STOPWORDS.includes(w)),
    rowRole,
  );
  return Math.max(rowShare, titleShare * 0.99);
}

/**
 * Decide what to do with one classified email.
 * rows: [{index, company, role, dateApplied, status}] (index = sheet row number).
 * Returns {action: 'fill-date'|'decline'|'add-row'|'skip'|'log', row?, company?, role?, reason}.
 */
function decide(kind, rows, email) {
  const company = findCompany(
    rows.map((r) => r.company),
    email.subject,
    email.from,
    email.body,
  );
  const emailRole = extractRole(email.subject, email.body);
  if (!company) {
    if (kind === "rejected") return { action: "log", reason: "rejection for a company not in the tracker" };
    const newCompany = extractCompany(email.subject, email.body);
    if (!newCompany) return { action: "log", reason: "applied, but couldn't tell the company" };
    return { action: "add-row", company: newCompany, role: emailRole, reason: "company not in tracker" };
  }

  const candidates = rows.filter((r) => normalize(r.company) === normalize(company));
  const emailText = email.subject + " " + email.body;
  const scored = candidates.map((r) => ({ row: r, score: roleScore(r.role, emailText, emailRole) }));
  const best = Math.max(...scored.map((s) => s.score));
  const top = scored.filter((s) => s.score === best);

  let row = null;
  if (best >= ROLE_MATCH && top.length === 1) {
    row = top[0].row;
  } else if (best >= ROLE_MATCH) {
    return { action: "log", reason: `${company}: email matches ${top.length} rows equally` };
  } else if (emailRole && kind === "applied") {
    return { action: "add-row", company, role: emailRole, reason: `new role at ${company}` };
  } else if (candidates.length === 1) {
    row = candidates[0];
  } else {
    return { action: "log", reason: `${company}: ${candidates.length} rows and the email doesn't say which role` };
  }

  if (kind === "applied") {
    if (row.dateApplied) return { action: "skip", row, reason: "Date Applied already set" };
    return { action: "fill-date", row, reason: "confirmation email" };
  }
  if (row.status) return { action: "skip", row, reason: `Status already "${row.status}"` };
  return { action: "decline", row, reason: "rejection email" };
}

/** Status text for a rejection, dated by the email (yyyy-MM-dd) so he can see when it came. */
function declinedStatus(emailDate) {
  return `${DECLINED} ${emailDate}`;
}

/**
 * Thread ids to archive: threads with a handled confirmation and no rejection in this run, so a decline
 * that lands in the same thread as its confirmation is never hidden.
 * outcomes: [{threadId, kind, action}]
 */
function threadsToArchive(outcomes) {
  const rejectedThreads = new Set(outcomes.filter((o) => o.kind === "rejected").map((o) => o.threadId));
  const handled = outcomes.filter((o) => o.kind === "applied" && ARCHIVED_ACTIONS.includes(o.action));
  return [...new Set(handled.map((o) => o.threadId))].filter((id) => !rejectedThreads.has(id));
}

/**
 * The events recorded after `cursor` (a count of event rows already handed out), and the new cursor.
 * rows: the Email events tab's values below its header.
 */
function eventsAfter(rows, cursor) {
  const events = rows.slice(cursor).map(([id, threadId, date, kind, subject, from, body]) => ({
    id: String(id),
    threadId: String(threadId),
    date: String(date),
    kind: String(kind),
    subject: String(subject),
    from: String(from),
    body: String(body),
  }));
  return { events, cursor: rows.length };
}

/** The requested threads that may be archived: ones with a recorded confirmation and no recorded rejection. */
function safeToArchive(threadIds, rows) {
  const kinds = new Map();
  for (const [, threadId, , kind] of rows) kinds.set(String(threadId), [...(kinds.get(String(threadId)) || []), String(kind)]);
  return [...new Set(threadIds)].filter((id) => (kinds.get(id) || []).includes("applied") && !(kinds.get(id) || []).includes("rejected"));
}

/** A request carries the INBOX_KEY; with no key set, nothing is served. */
function authorized(params, key) {
  return Boolean(key) && params && params.key === key;
}

// ---------- Apps Script entry points ----------

/** Run once: makes the key and the events tab, installs the 15-minute trigger, and does a first pass. */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty("INBOX_KEY")) props.setProperty("INBOX_KEY", Utilities.getUuid() + Utilities.getUuid());
  Logger.log("INBOX_KEY (goes in guild-finder/config.local.json as inboxKey): " + props.getProperty("INBOX_KEY"));
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === "run")
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("run").timeBased().everyMinutes(RUN_EVERY_MINUTES).create();
  run();
}

/** Records each new confirmation or rejection email as an event. It changes nothing in Gmail. The lock keeps the
 *  timer and a Check email scan from recording the same email twice. */
function run() {
  const lock = LockService.getScriptLock();
  lock.waitLock(60 * 1000);
  try {
    recordNewEmails();
  } finally {
    lock.releaseLock();
  }
}

function recordNewEmails() {
  const tab = getEventsTab();
  const seenIds = new Set(eventRows(tab).map((r) => String(r[0])));
  const messages = GmailApp.search(SEARCH_QUERY, 0, MAX_THREADS)
    .flatMap((thread) => thread.getMessages())
    .filter((m) => !seenIds.has(m.getId()))
    .sort((a, b) => a.getDate() - b.getDate());
  for (const message of messages) {
    const subject = message.getSubject();
    const body = message.getPlainBody().slice(0, MAX_BODY_CHARS);
    const kind = classifyEmail(subject, body);
    if (!kind) continue;
    const emailDate = Utilities.formatDate(message.getDate(), TIME_ZONE, "yyyy-MM-dd");
    tab.appendRow([message.getId(), message.getThread().getId(), emailDate, kind, subject, message.getFrom(), body]);
  }
}

/** GET ?key=...&cursor=N[&scan=1]: the events after the cursor, as JSON; scan=1 checks Gmail first. */
function doGet(e) {
  if (!authorized(e.parameter, PropertiesService.getScriptProperties().getProperty("INBOX_KEY"))) return json({ error: "unauthorized" });
  if (e.parameter.scan === "1") run();
  return json(eventsAfter(eventRows(getEventsTab()), Number(e.parameter.cursor) || 0));
}

/** POST {key, archive: [threadId]}: archives the confirmation threads the Guild app matched, never a rejection's. */
function doPost(e) {
  const body = JSON.parse(e.postData.contents || "{}");
  if (!authorized(body, PropertiesService.getScriptProperties().getProperty("INBOX_KEY"))) return json({ error: "unauthorized" });
  const ids = safeToArchive(Array.isArray(body.archive) ? body.archive.map(String) : [], eventRows(getEventsTab()));
  for (const id of ids) GmailApp.getThreadById(id).moveToArchive();
  return json({ archived: ids });
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function getEventsTab() {
  const book = SpreadsheetApp.openById(SPREADSHEET_ID);
  let tab = book.getSheetByName(EVENTS_TAB);
  if (!tab) {
    tab = book.insertSheet(EVENTS_TAB);
    tab.appendRow(EVENTS_HEADER);
  }
  return tab;
}

/** The events tab's rows below its header. */
function eventRows(tab) {
  const last = tab.getLastRow();
  return last < 2 ? [] : tab.getRange(2, 1, last - 1, EVENTS_HEADER.length).getValues();
}

if (typeof module !== "undefined") {
  module.exports = { classifyEmail, findCompany, extractCompany, extractRole, roleScore, decide, declinedStatus, threadsToArchive, eventsAfter, safeToArchive, authorized };
}
