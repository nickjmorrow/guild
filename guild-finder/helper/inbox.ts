import { readFileSync } from "node:fs";
import vm from "node:vm";
import type { Store, Job } from "./store.ts";

/** One hiring-system email, as the Apps Script inbox feed hands it over. */
export type EmailEvent = { id: string; threadId: string; date: string; kind: "applied" | "rejected"; subject: string; from: string; body: string };

type Row = { index: number; company: string; role: string; dateApplied: string; status: string };
/** What one email did to the applications, for the Check email button's report. */
export type InboxChange = { action: "fill-date" | "decline" | "add-row"; company: string; role: string };
/** configured is false until inboxUrl and inboxKey are set. */
export type InboxResult = { configured: boolean; changes: InboxChange[] };

type Decision = { action: "fill-date" | "decline" | "add-row" | "skip" | "log"; row?: Row; company?: string; role?: string; reason: string };
export type Matcher = {
  decide(kind: string, rows: Row[], email: { subject: string; from: string; body: string }): Decision;
  declinedStatus(date: string): string;
  threadsToArchive(outcomes: { threadId: string; kind: string; action: string }[]): string[];
};

/** The matching rules live in the Apps Script (apps-script/tracker-autofill.gs, tested there); this loads that
 *  same file so the Guild app and the script never disagree about which application an email is about. */
export function loadMatcher(gsPath: string): Matcher {
  const sandbox = { module: { exports: {} as Matcher } };
  vm.runInNewContext(readFileSync(gsPath, "utf8"), sandbox);
  return sandbox.module.exports;
}

const IN_PREP = new Set(["queued", "preparing", "ready", "blocked"]);
/** Stages that already say how an application ended up, so a later email doesn't overwrite them. */
const DECIDED = new Set(["interviewing", "offer", "rejected", "skipped"]);

/** A job as one of the script's tracker rows: its "status" is whatever already settled the application. */
const asRow = (j: Job): Row => ({ index: j.id, company: j.company, role: j.role, dateApplied: j.dateApplied, status: j.statusNote || (DECIDED.has(j.status) ? j.status : "") });

/** Applies each email to the applications: rejections mark them DECLINED, confirmations fill Date Applied or add the
 *  application. Emails already handled are skipped. Returns the threads that may be archived (matched confirmations
 *  only; the script refuses any thread holding a rejection). */
export function applyEvents(events: EmailEvent[], store: Store, matcher: Matcher): { archive: string[]; changes: InboxChange[] } {
  const outcomes: { threadId: string; kind: string; action: string }[] = [];
  const changes: InboxChange[] = [];
  for (const e of events) {
    if (store.emailHandled(e.id)) continue;
    const result = matcher.decide(e.kind, store.listJobs().map(asRow), { subject: e.subject, from: e.from, body: e.body });
    let jobId = result.row?.index ?? null;
    if (result.action === "fill-date" && jobId !== null) {
      const job = store.listJobs().find((j) => j.id === jobId)!;
      store.updateJob(jobId, { dateApplied: e.date, ...(IN_PREP.has(job.status) ? { status: "submitted" as const } : {}) });
    } else if (result.action === "decline" && jobId !== null) {
      store.updateJob(jobId, { status: "rejected", statusNote: matcher.declinedStatus(e.date) });
    } else if (result.action === "add-row") {
      const r = store.addJob({ url: `email:${e.id}`, company: result.company ?? "", role: result.role || "Role not named in the email", status: "submitted" });
      if ("job" in r) {
        jobId = r.job.id;
        store.updateJob(jobId, { dateApplied: e.date, notes: `Added from a confirmation email: "${e.subject}"` });
      }
    }
    const changed = jobId !== null ? store.listJobs().find((j) => j.id === jobId) : undefined;
    if (changed && (result.action === "fill-date" || result.action === "decline" || result.action === "add-row")) {
      changes.push({ action: result.action, company: changed.company, role: changed.role });
    }
    store.logEmail(e, result.action, result.reason, jobId);
    outcomes.push({ threadId: e.threadId, kind: e.kind, action: result.action });
  }
  // Copied out of the script's sandbox, whose arrays belong to another realm.
  return { archive: [...matcher.threadsToArchive(outcomes)], changes };
}

const CURSOR = "inbox_cursor";
let defaultMatcher: Matcher | null = null;

/** One pass: fetch the events after the saved cursor, apply them, ask the script to archive matched confirmations,
 *  then save the cursor. scan asks the script to search Gmail first instead of serving what its timer recorded.
 *  Does nothing until inboxUrl and inboxKey are set in config.local.json. */
export async function pollInbox(
  config: { inboxUrl: string; inboxKey: string; matcherPath?: string },
  store: Store,
  fetchFn: typeof fetch,
  { scan = false }: { scan?: boolean } = {},
): Promise<InboxResult> {
  if (!config.inboxUrl || !config.inboxKey) return { configured: false, changes: [] };
  const cursor = Number(store.getMeta(CURSOR) ?? 0);
  const res = await fetchFn(`${config.inboxUrl}?key=${encodeURIComponent(config.inboxKey)}&cursor=${cursor}${scan ? "&scan=1" : ""}`);
  // A web app deployed with access other than Anyone answers with Google's sign-in page.
  const feed = (await res.json().catch(() => ({ error: "the script's web app didn't answer with JSON (is it deployed with access Anyone?)" }))) as {
    events?: EmailEvent[];
    cursor?: number;
    error?: string;
  };
  if (feed.error || !Array.isArray(feed.events) || typeof feed.cursor !== "number") throw new Error(`Inbox feed: ${feed.error ?? "unexpected reply"}`);
  const matcher = config.matcherPath ? loadMatcher(config.matcherPath) : (defaultMatcher ??= loadMatcher(DEFAULT_GS));
  const { archive, changes } = applyEvents(feed.events, store, matcher);
  if (archive.length) {
    await fetchFn(config.inboxUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: config.inboxKey, archive }) });
  }
  store.setMeta(CURSOR, String(feed.cursor));
  return { configured: true, changes };
}

const DEFAULT_GS = new URL("../../apps-script/tracker-autofill.gs", import.meta.url).pathname;
