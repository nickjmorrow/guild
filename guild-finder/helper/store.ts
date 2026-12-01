import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { stageOf } from "./tracker.ts";
import type { TrackerRow } from "./tracker.ts";

export type JobStatus = "queued" | "preparing" | "ready" | "blocked" | "submitted" | "interviewing" | "offer" | "rejected" | "skipped";
export type Job = {
  id: number;
  url: string;
  urlKey: string;
  company: string;
  role: string;
  status: JobStatus;
  note: string;
  jd: string;
  pdfPath: string | null;
  createdAt: string;
  updatedAt: string;
  /** 0–100 against the facts ledger, null until prepared. */
  fitScore: number | null;
  fitReason: string;
  /** What tailoring changed from the base resume, one line each. */
  changes: string[];
  /** Requirements the posting asks for that the ledger can't back. */
  gaps: string[];
  /** The application record (the columns of the user's old tracker sheet). dateApplied is YYYY-MM-DD or "". */
  dateApplied: string;
  statusNote: string;
  tier: string;
  comp: string;
  location: string;
  notes: string;
  glassdoor: string;
  what: string;
  linkText: string;
  sheetRow: number | null;
};
export type AnswerStatus = "needed" | "candidate" | "approved" | "denied";
export type Answer = {
  id: number;
  key: string;
  question: string;
  options: string[];
  value: string;
  status: AnswerStatus;
  jobId: number | null;
  updatedAt: string;
};
/** Where a question as worded on some form (its questionKey) gets its answer: `key` is the group, the wording itself
 *  when it's a question of its own. Claude decides the first time a wording turns up; the user can split it back out. */
export type QuestionGroup = { wording: string; key: string; question: string; source: "claude" | "nick"; oneOff: boolean; at: string };
export type SkipReason = "duplicate" | "staff-level";
type JobPatch = Partial<
  Pick<
    Job,
    | "status"
    | "note"
    | "jd"
    | "pdfPath"
    | "company"
    | "role"
    | "fitScore"
    | "fitReason"
    | "changes"
    | "dateApplied"
    | "statusNote"
    | "tier"
    | "comp"
    | "location"
    | "notes"
    | "glassdoor"
    | "what"
    | "linkText"
    | "sheetRow"
  >
>;

const STAFF_TITLE = /\b(staff|principal)\b/i;
// "Senior/Staff" titles hire at Senior too, so they're kept; "Senior Staff" is above Staff.
const SENIOR_OR_STAFF_TITLE = /\b(senior|sr\.?)\s*\/\s*staff\b/i;
/** Query parameters that name the job itself; every other parameter (tracking, utm) is dropped. */
const ID_PARAMS = new Set(["id", "jobid", "job_id", "jid", "job", "token", "posting", "positionid"]);

/** Greenhouse job ids are unique across Greenhouse, so the board page, the embed frame a company's careers
 *  page shows, and that page's ?gh_jid= link are all one job. */
const GREENHOUSE_ID = [/greenhouse\.io\/[^/?#]+\/jobs\/(\d+)/i, /greenhouse\.io\/embed\/job_app\?[^#]*\btoken=(\d+)/i, /[?&]gh_jid=(\d+)/i];

/** One key per job: a Greenhouse job by its id; anything else drops the query, a trailing /apply or
 *  /application and a trailing slash (like canonicalUrl in scripts/sweep.js). */
export function urlKey(url: string): string {
  for (const pattern of GREENHOUSE_ID) {
    const id = pattern.exec(String(url))?.[1];
    if (id) return `greenhouse:${id}`;
  }
  // Wellfound shows one job as /jobs/<id>-slug, /company/x/jobs/<id>-slug or /jobs?job_listing_slug=<id>-slug.
  const wellfound = /wellfound\.com\/(?:company\/[^/]+\/)?jobs(?:\/|\?[^#]*\bjob_listing_slug=)(\d+)/i.exec(String(url))?.[1];
  if (wellfound) return `wellfound:${wellfound}`;
  // Workday shows one job under several paths (with or without /en-US, the location spelled two ways, an /apply/<step>
  // tail); the tenant and the requisition id that ends the posting slug ("..._0012345") stay the same.
  const workday = /^https:\/\/([^./]+)\.(?:wd\d+\.)?myworkday(?:jobs|site)\.com\/.*?\/job\/[^/?#]+\/[^/?#]*_([a-z0-9-]+)(?:[/?#]|$)/i.exec(String(url).trim());
  if (workday) return `workday:${workday[1].toLowerCase()}:${workday[2].toLowerCase()}`;
  // iCIMS: /jobs/<id>/<slug>/job, /login, /candidate and the in_iframe copies of each are one job.
  const icims = /^https:\/\/([^./]+)\.icims\.com\/jobs\/(\d+)(?:[/?#]|$)/i.exec(String(url).trim());
  if (icims) return `icims:${icims[1].toLowerCase()}:${icims[2]}`;
  const trimmed = String(url).trim();
  const base = trimmed
    .replace(/[?#].*$/, "")
    .replace(/\/(application|apply)$/, "")
    .replace(/\/$/, "")
    .toLowerCase();
  let params: [string, string][] = [];
  try {
    params = [...new URL(trimmed).searchParams].filter(([k]) => ID_PARAMS.has(k.toLowerCase())).sort();
  } catch {
    // Not a URL (tracker:row-N): the base is the key.
  }
  return params.length ? `${base}?${params.map(([k, v]) => `${k.toLowerCase()}=${v}`).join("&")}` : base;
}

export function companyKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY, url TEXT NOT NULL, url_key TEXT NOT NULL UNIQUE, company TEXT NOT NULL,
  company_key TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  jd TEXT NOT NULL DEFAULT '', pdf_path TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL,
  value TEXT NOT NULL, status TEXT NOT NULL, job_id INTEGER, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS drafts (
  job_id INTEGER NOT NULL, key TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (job_id, key));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS inbox_log (
  message_id TEXT PRIMARY KEY, email_date TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL, from_addr TEXT NOT NULL,
  action TEXT NOT NULL, reason TEXT NOT NULL, job_id INTEGER, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS question_groups (
  wording TEXT PRIMARY KEY, key TEXT NOT NULL, question TEXT NOT NULL, source TEXT NOT NULL,
  one_off INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS job_gaps (
  job_id INTEGER NOT NULL, gap TEXT NOT NULL, PRIMARY KEY (job_id, gap));
`;
/** Columns added to jobs after the first release; a database made before them gets them on open. */
const ADDED_JOB_COLUMNS: Record<string, string> = {
  fit_score: "INTEGER",
  fit_reason: "TEXT NOT NULL DEFAULT ''",
  changes: "TEXT NOT NULL DEFAULT '[]'",
  date_applied: "TEXT NOT NULL DEFAULT ''",
  status_note: "TEXT NOT NULL DEFAULT ''",
  tier: "TEXT NOT NULL DEFAULT ''",
  comp: "TEXT NOT NULL DEFAULT ''",
  location: "TEXT NOT NULL DEFAULT ''",
  notes: "TEXT NOT NULL DEFAULT ''",
  glassdoor: "TEXT NOT NULL DEFAULT ''",
  what: "TEXT NOT NULL DEFAULT ''",
  link_text: "TEXT NOT NULL DEFAULT ''",
  sheet_row: "INTEGER",
};
/** Job fields stored in a column of their own name, snake_cased. */
const JOB_COLUMNS: Record<string, string> = {
  status: "status",
  note: "note",
  jd: "jd",
  pdfPath: "pdf_path",
  company: "company",
  role: "role",
  fitScore: "fit_score",
  fitReason: "fit_reason",
  changes: "changes",
  dateApplied: "date_applied",
  statusNote: "status_note",
  tier: "tier",
  comp: "comp",
  location: "location",
  notes: "notes",
  glassdoor: "glassdoor",
  what: "what",
  linkText: "link_text",
  sheetRow: "sheet_row",
};
/** Every job read carries its gaps, alphabetical. */
const JOB_SELECT = "SELECT jobs.*, (SELECT json_group_array(gap) FROM (SELECT gap FROM job_gaps WHERE job_id = jobs.id ORDER BY gap)) AS gaps FROM jobs";

const toJob = (r: any): Job => ({
  id: r.id,
  url: r.url,
  urlKey: r.url_key,
  company: r.company,
  role: r.role,
  status: r.status,
  note: r.note,
  jd: r.jd,
  pdfPath: r.pdf_path,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  fitScore: r.fit_score ?? null,
  fitReason: r.fit_reason ?? "",
  changes: JSON.parse(r.changes ?? "[]"),
  gaps: JSON.parse(r.gaps ?? "[]"),
  dateApplied: r.date_applied ?? "",
  statusNote: r.status_note ?? "",
  tier: r.tier ?? "",
  comp: r.comp ?? "",
  location: r.location ?? "",
  notes: r.notes ?? "",
  glassdoor: r.glassdoor ?? "",
  what: r.what ?? "",
  linkText: r.link_text ?? "",
  sheetRow: r.sheet_row ?? null,
});
const toAnswer = (r: any): Answer => ({
  id: r.id,
  key: r.key,
  question: r.question,
  options: JSON.parse(r.options),
  value: r.value,
  status: r.status,
  jobId: r.job_id,
  updatedAt: r.updated_at,
});
const toGroup = (r: any): QuestionGroup => ({
  wording: r.wording,
  key: r.key,
  question: r.question,
  source: r.source,
  oneOff: r.one_off === 1,
  at: r.at,
});

export type Store = ReturnType<typeof openStore>;

export function openStore(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL;");
  db.exec(SCHEMA);
  const have = new Set((db.prepare("PRAGMA table_info(jobs)").all() as { name: string }[]).map((c) => c.name));
  for (const [name, type] of Object.entries(ADDED_JOB_COLUMNS)) if (!have.has(name)) db.exec(`ALTER TABLE jobs ADD COLUMN ${name} ${type}`);
  const now = () => new Date().toISOString();
  const jobById = (id: number) => toJob(db.prepare(`${JOB_SELECT} WHERE id = ?`).get(id));
  const answerById = (id: number) => toAnswer(db.prepare("SELECT * FROM answers WHERE id = ?").get(id));

  /** Several roles at one company are fine: only the same job, or a Staff/Principal title, is skipped. */
  function skipReason(role: string, key: string): SkipReason | null {
    if (db.prepare("SELECT 1 FROM jobs WHERE url_key = ?").get(key)) return "duplicate";
    if (STAFF_TITLE.test(role) && !SENIOR_OR_STAFF_TITLE.test(role)) return "staff-level";
    return null;
  }

  return {
    addJob(input: { url: string; company: string; role: string; status?: JobStatus; at?: string }): { job: Job } | { skipped: SkipReason } {
      const key = urlKey(input.url);
      const status = input.status ?? "queued";
      const reason = status === "queued" ? skipReason(input.role, key) : db.prepare("SELECT 1 FROM jobs WHERE url_key = ?").get(key) ? "duplicate" : null;
      if (reason) return { skipped: reason };
      const created = now();
      const { lastInsertRowid } = db
        .prepare("INSERT INTO jobs (url, url_key, company, company_key, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(input.url, key, input.company, companyKey(input.company), input.role, status, created, input.at ?? created);
      return { job: jobById(Number(lastInsertRowid)) };
    },
    nextQueued(): Job | undefined {
      const r = db.prepare(`${JOB_SELECT} WHERE status = 'queued' ORDER BY id LIMIT 1`).get();
      return r ? toJob(r) : undefined;
    },
    updateJob(id: number, patch: JobPatch): Job {
      const columns = JOB_COLUMNS;
      const entries = Object.entries(patch)
        .filter(([k]) => k in columns)
        .map(([k, v]): [string, unknown] => [k, k === "changes" ? JSON.stringify(v) : v]);
      if (entries.length) {
        const sets = entries.map(([k]) => `${columns[k as keyof typeof columns]} = ?`).join(", ");
        db.prepare(`UPDATE jobs SET ${sets}, updated_at = ? WHERE id = ?`).run(...entries.map(([, v]) => v as any), now(), id);
        if (patch.company !== undefined) db.prepare("UPDATE jobs SET company_key = ? WHERE id = ?").run(companyKey(patch.company), id);
      }
      return jobById(id);
    },
    listJobs(statuses?: JobStatus[]): Job[] {
      const rows = statuses?.length
        ? db.prepare(`${JOB_SELECT} WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY id`).all(...statuses)
        : db.prepare(`${JOB_SELECT} ORDER BY id`).all();
      return rows.map(toJob);
    },
    jobByUrl(url: string): Job | undefined {
      const r = db.prepare(`${JOB_SELECT} WHERE url_key = ?`).get(urlKey(url));
      return r ? toJob(r) : undefined;
    },
    answerFor(key: string): Answer | undefined {
      const r = db.prepare("SELECT * FROM answers WHERE key = ? AND status != 'denied' ORDER BY status = 'approved' DESC, updated_at DESC, id DESC LIMIT 1").get(key);
      return r ? toAnswer(r) : undefined;
    },
    /** Every answer kept for a question, approved ones first and newest first: a question can hold several approved
     *  answers at once (a phone number for a text box, "Yes, I consent" for a radio), and the form decides which fits. */
    answersFor(key: string): Answer[] {
      return db.prepare("SELECT * FROM answers WHERE key = ? AND status != 'denied' ORDER BY status = 'approved' DESC, updated_at DESC, id DESC").all(key).map(toAnswer);
    },
    upsertAnswer(a: { key: string; question: string; options: string[]; value: string; status: AnswerStatus; jobId?: number | null }): Answer {
      const existing = db.prepare("SELECT id FROM answers WHERE key = ? AND status = ? AND value = ?").get(a.key, a.status, a.value) as { id: number } | undefined;
      if (existing) {
        // A form page often can't see a dropdown's options; keep the ones the posting gave.
        const options = a.options.length ? a.options : answerById(existing.id).options;
        db.prepare("UPDATE answers SET question = ?, options = ?, updated_at = ? WHERE id = ?").run(a.question, JSON.stringify(options), now(), existing.id);
        return answerById(existing.id);
      }
      const { lastInsertRowid } = db
        .prepare("INSERT INTO answers (key, question, options, value, status, job_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(a.key, a.question, JSON.stringify(a.options), a.value, a.status, a.jobId ?? null, now());
      return answerById(Number(lastInsertRowid));
    },
    /** Recomputes every answer's key from its question (after the key rules change), then keeps one needed row
     *  per key, the one with the most options, and none where the key already has an approved answer. */
    rekeyAnswers(keyOf: (question: string) => string): void {
      const update = db.prepare("UPDATE answers SET key = ? WHERE id = ?");
      for (const a of this.listAnswers()) if (keyOf(a.question) !== a.key) update.run(keyOf(a.question), a.id);
      const byKey = new Map<string, Answer[]>();
      for (const a of this.listAnswers("needed")) byKey.set(a.key, [...(byKey.get(a.key) ?? []), a]);
      const drop = db.prepare("DELETE FROM answers WHERE id = ?");
      for (const [key, rows] of byKey) {
        const answered = this.answerFor(key)?.status === "approved";
        const keep = answered ? null : [...rows].sort((x, y) => y.options.length - x.options.length || x.id - y.id)[0];
        for (const r of rows) if (r !== keep) drop.run(r.id);
      }
    },
    groupFor(wording: string): QuestionGroup | undefined {
      const r = db.prepare("SELECT * FROM question_groups WHERE wording = ?").get(wording);
      return r ? toGroup(r) : undefined;
    },
    setGroup(g: Omit<QuestionGroup, "at">): QuestionGroup {
      db.prepare(
        "INSERT INTO question_groups (wording, key, question, source, one_off, at) VALUES (?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(wording) DO UPDATE SET key = excluded.key, question = excluded.question, source = excluded.source, one_off = excluded.one_off, at = excluded.at",
      ).run(g.wording, g.key, g.question, g.source, g.oneOff ? 1 : 0, now());
      return this.groupFor(g.wording)!;
    },
    listGroups(): QuestionGroup[] {
      return db.prepare("SELECT * FROM question_groups ORDER BY at, wording").all().map(toGroup);
    },
    listAnswers(status?: AnswerStatus): Answer[] {
      const rows = status ? db.prepare("SELECT * FROM answers WHERE status = ? ORDER BY id").all(status) : db.prepare("SELECT * FROM answers ORDER BY id").all();
      return rows.map(toAnswer);
    },
    setAnswer(id: number, status: AnswerStatus, value?: string): Answer {
      const current = answerById(id);
      db.prepare("UPDATE answers SET status = ?, value = ?, updated_at = ? WHERE id = ?").run(status, value ?? current.value, now(), id);
      if (status === "approved") {
        // Approving adds to the question's approved answers; it replaces none. A needed row of the same kind (a pick
        // from options, or typed text) that the user has now answered is resolved, not left waiting.
        const choice = answerById(id).options.length > 0;
        for (const n of this.listAnswers("needed")) {
          if (n.key === current.key && n.id !== id && n.options.length > 0 === choice) db.prepare("DELETE FROM answers WHERE id = ?").run(n.id);
        }
      }
      return answerById(id);
    },
    /** Replaces a job's gaps, so preparing it again never counts a gap twice. */
    setGaps(jobId: number, gaps: string[]): void {
      db.prepare("DELETE FROM job_gaps WHERE job_id = ?").run(jobId);
      const insert = db.prepare("INSERT OR IGNORE INTO job_gaps (job_id, gap) VALUES (?, ?)");
      for (const gap of gaps) insert.run(jobId, gap);
    },
    /** Each gap with how many jobs asked for it, most asked first. */
    gapCounts(): { gap: string; count: number }[] {
      return db
        .prepare("SELECT gap, COUNT(*) AS count FROM job_gaps GROUP BY gap ORDER BY count DESC, gap")
        .all()
        .map((r: any) => ({ gap: r.gap, count: Number(r.count) }));
    },
    /** Recomputes every job's stored link key with today's rules (they've grown: Greenhouse ids, Wellfound ids),
     *  so older jobs match their links. A key another job already holds is left alone. */
    rekeyJobs(): void {
      const clash = db.prepare("SELECT 1 FROM jobs WHERE url_key = ? AND id != ?");
      const update = db.prepare("UPDATE jobs SET url_key = ? WHERE id = ?");
      for (const r of db.prepare("SELECT id, url, url_key FROM jobs").all() as { id: number; url: string; url_key: string }[]) {
        const key = urlKey(r.url);
        if (key !== r.url_key && !clash.get(key, r.id)) update.run(key, r.id);
      }
    },
    /** Brings the old tracker sheet's rows in (the app is the source of truth from 2026-10-27). A row matches the job
     *  it was imported as before, the job at its link, or the job imported earlier as tracker:row-N; it fills that
     *  job's sheet columns and moves its stage. Rows that match nothing become jobs. */
    importTracker(rows: TrackerRow[]): { updated: number; added: number } {
      let updated = 0;
      let added = 0;
      for (const row of rows) {
        const key = row.link ? urlKey(row.link) : null;
        // Its own placeholder before its link: the sheet lists some links twice, and each row is its own job.
        const found = (db.prepare(`${JOB_SELECT} WHERE sheet_row = ?`).get(row.row) ??
          db.prepare(`${JOB_SELECT} WHERE url = ?`).get(`tracker:row-${row.row}`) ??
          (key && db.prepare(`${JOB_SELECT} WHERE url_key = ? AND sheet_row IS NULL`).get(key))) as any;
        const stage = stageOf(row.status, row.dateApplied);
        const fields: JobPatch = {
          dateApplied: row.dateApplied,
          statusNote: row.status,
          tier: row.tier,
          comp: row.comp,
          location: row.location,
          notes: row.notes,
          glassdoor: row.glassdoor,
          what: row.what,
          linkText: row.linkText,
          sheetRow: row.row,
        };
        if (found) {
          const job = toJob(found);
          this.updateJob(job.id, { ...fields, ...(stage ? { status: stage } : {}) });
          const taken = key && db.prepare("SELECT 1 FROM jobs WHERE url_key = ? AND id != ?").get(key, job.id);
          if (row.link && job.url.startsWith("tracker:") && !taken) {
            db.prepare("UPDATE jobs SET url = ?, url_key = ? WHERE id = ?").run(row.link, key, job.id);
          }
          updated++;
          continue;
        }
        const input = { url: row.link || `tracker:row-${row.row}`, company: row.company, role: row.role };
        let r = this.addJob({ ...input, status: stage ?? "queued" });
        // A never-applied row the queue's rules turn away (staff title, open application) is kept, as skipped.
        if ("skipped" in r && r.skipped !== "duplicate") r = this.addJob({ ...input, status: "skipped" });
        if ("job" in r) {
          this.updateJob(r.job.id, fields);
          added++;
        }
      }
      return { updated, added };
    },
    getMeta(key: string): string | null {
      return (db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined)?.value ?? null;
    },
    setMeta(key: string, value: string): void {
      db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
    },
    emailHandled(messageId: string): boolean {
      return Boolean(db.prepare("SELECT 1 FROM inbox_log WHERE message_id = ?").get(messageId));
    },
    /** What the inbox did with one email, so it's never applied twice and an unmatched one can be looked up. */
    logEmail(e: { id: string; date: string; kind: string; subject: string; from: string }, action: string, reason: string, jobId: number | null): void {
      db.prepare("INSERT OR IGNORE INTO inbox_log (message_id, email_date, kind, subject, from_addr, action, reason, job_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
        e.id,
        e.date,
        e.kind,
        e.subject,
        e.from,
        action,
        reason,
        jobId,
        now(),
      );
    },
    /** A consistent copy of the whole database, safe while the helper is writing. */
    backupTo(path: string): void {
      db.prepare("VACUUM INTO ?").run(path);
    },
    saveDraft(jobId: number, key: string, text: string): void {
      db.prepare("INSERT INTO drafts (job_id, key, text) VALUES (?, ?, ?) ON CONFLICT (job_id, key) DO UPDATE SET text = excluded.text").run(jobId, key, text);
    },
    drafts(jobId: number): Record<string, string> {
      const rows = db.prepare("SELECT key, text FROM drafts WHERE job_id = ?").all(jobId) as { key: string; text: string }[];
      return Object.fromEntries(rows.map((r) => [r.key, r.text]));
    },
  };
}
