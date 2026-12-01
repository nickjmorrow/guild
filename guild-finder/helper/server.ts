import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Config, resumeBasename } from "./config.ts";
import { NOT_SIGNED_IN } from "./claude.ts";
import type { Ask } from "./claude.ts";
import { parseLedger } from "./ledger.ts";
import { ruleFill } from "./fill.ts";
import type { Field, FillValue, Profile } from "./fill.ts";
import { llmFill } from "./llm-fill.ts";
import { proposeTailor } from "./tailor/propose.ts";
import { applyPlan } from "./tailor/tex.ts";
import { buildPdf } from "./tailor/build.ts";
import type { TailorPlan } from "./tailor/types.ts";
import { draftAnswer } from "./answer.ts";
import { slug } from "./company.ts";
import type { readVoice } from "./vox.ts";
import { extensionVersion } from "./ext-version.ts";
import { makeAnswerContext } from "./context.ts";
import { fillFromAnswers, recordNeeded } from "./answers.ts";
import { salaryTarget } from "./salary.ts";
import type { Answer, Store, JobStatus, AnswerStatus } from "./store.ts";
import { answerKey, isOneOff, questionKey } from "./answers.ts";
import { groupQuestions } from "./group.ts";
import { pollInbox } from "./inbox.ts";
import { parseExperience } from "./experience.ts";
import { jobPageUrl } from "./posting.ts";

export type ServerDeps = {
  store: Store;
  ask: Ask;
  fetchFn: typeof fetch;
  cacheDir: string;
  /** Defaults to the pdflatex-in-Docker build; tests inject a fake. */
  buildPdf?: typeof buildPdf;
  /** Job-sweep seen.json; defaults to guildDir/sweeps/seen.json. */
  seenPath?: string;
  /** Defaults to the voice kit, then profile/voice; tests inject a fake. */
  readVoice?: typeof readVoice;
  /** The unpacked extension's folder, fingerprinted by /extension-version; defaults to this repo's extension/. */
  extensionDir?: string;
  /** Called after jobs are added, so the prep worker starts on them right away. */
  kick?: () => void;
  /** Test-only: 0 picks a free port. */
  port?: number;
};

const MAX_BODY = 2 * 1024 * 1024;
const EXTENSION_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "app");
const STARTED_AT = Date.now().toString(36);
const APP_FILES: Record<string, { file: string; type: string }> = {
  "/app": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/app/app-logic.js": { file: "app-logic.js", type: "text/javascript; charset=utf-8" },
  "/app/field.js": { file: "field.js", type: "text/javascript; charset=utf-8" },
};
/** A too-big body is drained (and discarded) up to this size so the 413 reaches the client. */
const DRAIN_LIMIT = 16 * 1024 * 1024;
const NO_PROFILE = "Copy profile.example/profile.json to profile/profile.json and fill it in";

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type StoredPlan = { plan: TailorPlan; company: string; role: string; pdfPath?: string };

function readBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (tooBig) {
        // Past this, stop draining and drop the connection.
        if (size > DRAIN_LIMIT) {
          req.destroy();
          reject(new HttpError(413, "Request body over 2 MB"));
        }
        return;
      }
      if (size > MAX_BODY) {
        tooBig = true;
        chunks.length = 0;
      } else chunks.push(c);
    });
    req.on("end", () => {
      // Answer the 413 only after the whole body is read: replying (and closing)
      // mid-upload makes the client's write fail with EPIPE before it sees the 413.
      if (tooBig) return reject(new HttpError(413, "Request body over 2 MB"));
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new HttpError(400, "Request body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sameToken(given: string | undefined, expected: string): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function requireString(body: any, key: string): string {
  if (typeof body?.[key] !== "string" || !body[key]) throw new HttpError(400, `Missing "${key}"`);
  return body[key];
}

/** Stages the user can set on an application in History; the earlier ones belong to prep. */
const APPLICATION_STAGES = ["submitted", "interviewing", "offer", "rejected", "skipped"];
/** Application fields History may edit, all free text but the stage and the date. */
const APPLICATION_TEXT = ["statusNote", "notes", "comp", "location", "tier", "glassdoor", "what"];

/** A History edit, checked field by field: anything else (paths, prep fields) is refused. */
function applicationPatch(patch: unknown): Record<string, string> {
  if (!patch || typeof patch !== "object") throw new HttpError(400, 'Missing "patch"');
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (typeof value !== "string") throw new HttpError(400, `${key} must be text`);
    if (key === "status") {
      if (!APPLICATION_STAGES.includes(value)) throw new HttpError(400, `status must be one of ${APPLICATION_STAGES.join(", ")}`);
    } else if (key === "dateApplied") {
      if (value && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, "dateApplied must be YYYY-MM-DD or empty");
    } else if (!APPLICATION_TEXT.includes(key)) {
      throw new HttpError(400, `${key} can't be edited here`);
    } else if (value.length > 5000) {
      throw new HttpError(400, `${key} is too long`);
    }
    out[key] = value.trim();
  }
  return out;
}

/** Today on this Mac, as YYYY-MM-DD. */
function localDate(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function startServer(config: Config, deps: ServerDeps): Server {
  const plans = new Map<string, StoredPlan>();
  const answerContext = makeAnswerContext(config, deps);

  const port = () => (server.address() as { port: number } | null)?.port ?? config.port;
  const localHosts = () => [`127.0.0.1:${port()}`, `localhost:${port()}`];
  const appOrigin = (origin: string) => localHosts().some((h) => origin === `http://${h}`);
  const originAllowed = (origin: string) =>
    appOrigin(origin) || (config.extensionId ? origin === `chrome-extension://${config.extensionId}` : origin.startsWith("chrome-extension://"));

  const readText = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const ledgerText = () => readText(config.ledgerPath);
  const baseTex = () => readFileSync(join(config.resumeDir, "main.tex"), "utf8");
  const loadProfile = (): Profile => {
    const path = join(config.profileDir, "profile.json");
    if (!existsSync(path)) throw new HttpError(400, NO_PROFILE);
    return JSON.parse(readFileSync(path, "utf8"));
  };

  /** Claude-backed routes: a signed-out Claude Code is a 503, not a crash. */
  const claude = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof Error && e.message === NOT_SIGNED_IN) throw new HttpError(503, NOT_SIGNED_IN);
      throw e;
    }
  };

  /** Each answer with the other wordings Claude grouped into its question (`alsoAsked`), and, when its own wording
   *  was grouped into another question, that question (`groupedWith`), so the Guild app can show and split them. */
  function withGroups(answers: Answer[]) {
    const merged = deps.store.listGroups().filter((g) => g.source === "claude" && g.key !== g.wording);
    const all = deps.store.listAnswers();
    // The group's question as first worded: an answer saved under its own wording.
    const questionOf = (key: string) => all.find((x) => x.key === key && questionKey(x.question) === key)?.question ?? key;
    return answers.map((a) => {
      const own = questionKey(a.question);
      const alsoAsked = merged.filter((g) => g.key === a.key && g.wording !== own).map((g) => ({ wording: g.wording, question: g.question }));
      const into = merged.find((g) => g.wording === own && g.key === a.key);
      return { ...a, alsoAsked, groupedWith: into ? { wording: own, question: questionOf(a.key) } : null };
    });
  }

  async function fillPlan(body: any) {
    const fields: Field[] = Array.isArray(body?.fields) ? body.fields : [];
    const job = typeof body?.url === "string" ? deps.store.jobByUrl(body.url) : undefined;
    // The instant pass uses what's known; the Claude pass first sorts new wordings into questions he's answered.
    if (body?.claude !== false) await groupQuestions(fields, deps.store, deps.ask);
    const fromAnswers = fillFromAnswers(fields, deps.store, job ? deps.store.drafts(job.id) : {});
    // The salary ask depends on the job's posted band, so it's worked out per job rather than stored.
    const profile = { ...loadProfile(), salary: salaryTarget(job?.jd ?? "", config.salaryCap) };
    // Fields the user answered in other words skip the rules (which skip demographics) and go to Claude to translate.
    const theirs = fromAnswers.theirs;
    const { filled, unmatched: ruleless } = ruleFill(
      fromAnswers.rest.filter((f) => !(f.id in theirs)),
      profile,
    );
    const unmatched = [...ruleless, ...fromAnswers.rest.filter((f) => f.id in theirs)];
    let rest: FillValue[] = [];
    // claude: false is the extension's first, instant pass; it asks again with Claude for what's left.
    if (body?.claude === false) {
      return { values: [...fromAnswers.filled, ...filled, ...unmatched.map((f) => ({ id: f.id, value: null, source: "skip" as const }))] };
    }
    if (unmatched.length) {
      try {
        rest = await llmFill(unmatched, profile, ledgerText(), deps.ask, theirs);
      } catch (e) {
        const note = e instanceof Error ? e.message : String(e);
        rest = unmatched.map((f) => ({ id: f.id, value: null, source: "skip" as const, note }));
      }
    }
    const values = [...fromAnswers.filled, ...filled, ...rest];
    recordNeeded(fields, values, deps.store, job?.id ?? null);
    return { values };
  }

  async function tailor(body: any) {
    const jd = requireString(body, "jd");
    const company = requireString(body, "company");
    const role = requireString(body, "role");
    const { plan, rejected, diff } = await claude(() => proposeTailor(jd, parseLedger(ledgerText(), config.portfolioSections), baseTex(), config.excluded, deps.ask));
    const planId = randomBytes(12).toString("hex");
    plans.set(planId, { plan, company, role });
    return { planId, diff, rejected };
  }

  async function tailorBuild(body: any) {
    const stored = plans.get(requireString(body, "planId"));
    if (!stored) throw new HttpError(404, "Unknown planId");
    const outDir = join(config.outDir, `${slug(stored.company)}-${slug(stored.role)}`);
    const { pdfPath } = await (deps.buildPdf ?? buildPdf)(applyPlan(baseTex(), stored.plan), outDir, config.maxPages);
    stored.pdfPath = pdfPath;
    return { pdfPath, fileName: `${resumeBasename(config.profileDir)}.pdf` };
  }

  async function answer(body: any) {
    const question = requireString(body, "question");
    const company = typeof body.company === "string" ? body.company.trim() : "";
    const role = typeof body.role === "string" ? body.role : "";
    const jd = typeof body.jd === "string" ? body.jd : "";
    const jobUrl = typeof body.jobUrl === "string" ? body.jobUrl : "";
    return claude(async () => {
      const ctx = await answerContext(company, jobUrl, question);
      const maxLength = typeof body.maxLength === "number" ? body.maxLength : undefined;
      const concision = typeof body.concision === "number" ? body.concision : undefined;
      const casual = typeof body.casual === "number" ? body.casual : undefined;
      const draft = await draftAnswer({ question, company, role, jd, maxLength, concision, casual }, ctx, deps.ask);
      return { ...draft, companyContext: ctx.companyContext.trim() ? "ok" : "none" };
    });
  }

  /** A job blocked on a question the user just answered is prepared again, so it can become ready. */
  function requeueBlockedOn(question: string) {
    const blocked = deps.store.listJobs(["blocked"]).filter((j) => j.note.includes(question));
    for (const job of blocked) deps.store.updateJob(job.id, { status: "queued" });
    if (blocked.length) deps.kick?.();
  }
  const statusList = (v: unknown): JobStatus[] | undefined => (Array.isArray(v) ? v.filter((x): x is JobStatus => typeof x === "string") : undefined);
  const jobHandlers: Record<string, (b: any) => Promise<unknown>> = {
    "/jobs": async (b) => ({ jobs: deps.store.listJobs(statusList(b?.statuses)) }),
    "/gaps": async () => ({ gaps: deps.store.gapCounts() }),
    "/sweep": async () => {
      // The latest sweep's file: the feed's board errors plus the problems Claude recorded with browser sources.
      const path = join(config.guildDir, "sweeps", "candidates.json");
      const run = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
      const counts: { company: string; ats: string; error?: string }[] = Array.isArray(run.counts) ? run.counts : [];
      return {
        folder: config.guildDir,
        fetchedAt: run.fetchedAt ?? null,
        boards: counts.length,
        failed: counts.filter((c) => c.error).map((c) => ({ company: c.company, ats: c.ats, error: c.error })),
        problems: Array.isArray(run.problems) ? run.problems : [],
      };
    },
    "/jobs/update": async (b) => {
      if (typeof b?.id !== "number") throw new HttpError(400, 'Missing "id"');
      if (!deps.store.listJobs().some((j) => j.id === b.id)) throw new HttpError(404, "No job with that id");
      return { job: deps.store.updateJob(b.id, applicationPatch(b.patch)) };
    },
    "/jobs/add": async (b) => {
      const added = [];
      const skipped = [];
      for (const j of Array.isArray(b?.jobs) ? b.jobs : []) {
        const r = deps.store.addJob({ url: requireString(j, "url"), company: requireString(j, "company"), role: requireString(j, "role"), status: j.status, at: j.at });
        if ("job" in r) added.push(r.job);
        else skipped.push({ url: j.url, reason: r.skipped });
      }
      if (added.length) deps.kick?.();
      return { added, skipped };
    },
    // Work history for forms that ask job by job (Workday): from this job's tailored resume, else the base one.
    "/experience": async (b) => {
      const job = typeof b?.url === "string" ? deps.store.jobByUrl(b.url) : undefined;
      const tailored = job?.pdfPath ? job.pdfPath.replace(/\.pdf$/, ".tex") : "";
      return { jobs: parseExperience(tailored && existsSync(tailored) ? readFileSync(tailored, "utf8") : baseTex()) };
    },
    "/jobs/for-page": async (b) => {
      const job = deps.store.jobByUrl(requireString(b, "url")) ?? null;
      return { job, hasPdf: Boolean(job?.pdfPath && existsSync(job.pdfPath)) };
    },
    "/jobs/submitted": async (b) => {
      const url = requireString(b, "url");
      const job = deps.store.jobByUrl(url);
      if (job) return { job: deps.store.updateJob(job.id, { status: "submitted", ...(job.dateApplied ? {} : { dateApplied: localDate() }) }) };
      // An application Guild didn't have (found on hiring.cafe or elsewhere): record it from the page.
      const company = typeof b?.company === "string" ? b.company.trim() : "";
      const role = typeof b?.role === "string" ? b.role.trim() : "";
      if (!company || !role) return { job: null };
      const added = deps.store.addJob({ url, company, role, status: "submitted" });
      if (!("job" in added)) return { job: null };
      return { job: deps.store.updateJob(added.job.id, { dateApplied: localDate(), notes: `Added when submitted ${localDate()}.` }) };
    },
    // The Check email button: the script searches Gmail now, and what it found is applied as the timer would.
    "/inbox/check": async () => pollInbox(config, deps.store, deps.fetchFn, { scan: true }),
    "/answers": async (b) => ({ answers: withGroups(deps.store.listAnswers(typeof b?.status === "string" ? (b.status as AnswerStatus) : undefined)) }),
    "/answers/split": async (b) => {
      // The user says this wording isn't the question Claude grouped it with: it becomes its own question again.
      const group = deps.store.groupFor(requireString(b, "wording"));
      if (!group) throw new HttpError(404, "No grouped question with that wording");
      deps.store.setGroup({ ...group, key: group.wording, source: "nick", oneOff: false });
      deps.store.rekeyAnswers((question) => answerKey(question, deps.store));
      return { ok: true };
    },
    "/answers/one-off": async (b) => {
      // The user says this question's answer changes every time (a security code): it's never asked or saved again.
      if (typeof b?.id !== "number") throw new HttpError(400, 'Missing "id"');
      const answer = deps.store.listAnswers().find((a) => a.id === b.id);
      if (!answer) throw new HttpError(404, "No answer with that id");
      deps.store.setGroup({ wording: questionKey(answer.question), key: answer.key, question: answer.question, source: "nick", oneOff: true });
      for (const a of deps.store.listAnswers()) {
        if (a.key === answer.key && (a.status === "needed" || a.status === "candidate")) deps.store.setAnswer(a.id, "denied");
      }
      return { ok: true };
    },
    "/answers/set": async (b) => {
      if (typeof b?.id !== "number") throw new HttpError(400, 'Missing "id"');
      const answer = deps.store.setAnswer(b.id, requireString(b, "status") as AnswerStatus, typeof b.value === "string" ? b.value : undefined);
      if (answer.status === "approved") requeueBlockedOn(answer.question);
      return { answer };
    },
    "/answers/candidates": async (b) => {
      const job = typeof b?.url === "string" ? deps.store.jobByUrl(b.url) : undefined;
      const entries = (Array.isArray(b?.entries) ? b.entries : []).filter((e: any) => typeof e?.label === "string" && typeof e?.value === "string" && e.value.trim());
      await groupQuestions(
        entries.map((e: any) => ({ label: e.label, options: Array.isArray(e.options) ? e.options : [] })),
        deps.store,
        deps.ask,
      );
      let saved = 0;
      for (const e of entries) {
        if (isOneOff(e.label, deps.store)) continue;
        const key = answerKey(e.label, deps.store);
        // What he typed is what he'd already approved for this question, however this form worded it.
        const typed = e.value.trim().toLowerCase();
        if (deps.store.answersFor(key).some((a) => a.status === "approved" && a.value.trim().toLowerCase() === typed)) continue;
        deps.store.upsertAnswer({ key, question: e.label, options: Array.isArray(e.options) ? e.options : [], value: e.value, status: "candidate", jobId: job?.id ?? null });
        saved++;
      }
      return { saved };
    },
  };

  async function route(req: IncomingMessage, res: ServerResponse, send: (s: number, b: unknown) => void) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    if (req.method === "GET" && path === "/health") return send(200, { ok: true });
    // Hands the token to the user's own extension so he never pastes it.
    // Only when the extension ID is pinned: browsers set Origin themselves, so web pages
    // can't pose as chrome-extension://<id>; a local process could, but it can read the file anyway.
    if ((req.method === "GET" || req.method === "POST") && path === "/pair") {
      const pinned = config.extensionId && req.headers.origin === `chrome-extension://${config.extensionId}`;
      return pinned ? send(200, { token: config.token }) : send(403, { error: "Pairing needs extensionId set in config.local.json" });
    }
    if (!sameToken(req.headers["x-apply-token"] as string | undefined, config.token)) return send(401, { error: "Missing or wrong token" });
    if ((req.method === "GET" || req.method === "POST") && path.startsWith("/tailor/pdf/")) {
      const stored = plans.get(decodeURIComponent(path.slice("/tailor/pdf/".length)));
      if (!stored?.pdfPath || !existsSync(stored.pdfPath)) return send(404, { error: "No built PDF for that planId" });
      const bytes = readFileSync(stored.pdfPath);
      res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": bytes.length, ...corsFor(req) });
      return void res.end(bytes);
    }
    if (req.method === "POST" && path === "/jobs/pdf") {
      const body = await readBody(req);
      const job = deps.store.listJobs().find((j) => j.id === body?.jobId);
      if (!job?.pdfPath || !existsSync(job.pdfPath)) return send(404, { error: "No resume PDF for that job" });
      const bytes = readFileSync(job.pdfPath);
      res.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": bytes.length, ...corsFor(req) });
      return void res.end(bytes);
    }
    if (req.method !== "POST") return send(404, { error: "Not found" });
    const handlers: Record<string, (b: any) => Promise<unknown>> = {
      "/fill-plan": fillPlan,
      "/tailor": tailor,
      "/tailor/build": tailorBuild,
      "/answer": answer,
      "/extension-version": async () => ({ version: extensionVersion(deps.extensionDir ?? EXTENSION_DIR) }),
      // Changes when an app file is edited or the helper restarts, so an open page knows to reload.
      "/app-version": async () => ({ version: `${extensionVersion(APP_DIR)}.${STARTED_AT}` }),
      ...jobHandlers,
    };
    const handler = handlers[path];
    if (!handler) return send(404, { error: "Not found" });
    const body = await readBody(req);
    // The extension sends the page it's on; a SmartRecruiters form is filed under its posting page.
    if (typeof body?.url === "string") body.url = await jobPageUrl(body.url, deps.fetchFn);
    send(200, await handler(body));
  }

  function corsFor(req: IncomingMessage): Record<string, string> {
    const origin = req.headers.origin;
    return origin && originAllowed(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {};
  }

  const server = createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      const json = JSON.stringify(body);
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(json),
        ...corsFor(req),
        ...(status === 413 ? { Connection: "close" } : {}),
      });
      res.end(json);
    };
    // Only local Host names: a DNS-rebinding page on another name can't reach the API or the token in /app.
    if (!localHosts().includes(String(req.headers.host ?? ""))) return send(403, { error: "Host not allowed" });
    const appFile = req.method === "GET" ? APP_FILES[(req.url ?? "").split("?")[0]] : undefined;
    if (appFile) {
      if (!existsSync(join(APP_DIR, appFile.file))) return send(404, { error: "Not found" });
      let text = readFileSync(join(APP_DIR, appFile.file), "utf8");
      if (appFile.file === "index.html") text = text.replace("{{TOKEN}}", config.token);
      res.writeHead(200, { "Content-Type": appFile.type, "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
      return void res.end(text);
    }
    const origin = req.headers.origin;
    const isHealth = req.method === "GET" && (req.url ?? "").split("?")[0] === "/health";
    if (origin ? !originAllowed(origin) : !isHealth && req.method !== "OPTIONS") {
      console.error(`403 ${req.method} ${(req.url ?? "").split("?")[0]} origin=${origin ?? "none"}`);
      return send(403, { error: "Origin not allowed" });
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        ...corsFor(req),
        "Access-Control-Allow-Headers": "X-Apply-Token, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST",
        "Access-Control-Max-Age": "600",
      });
      return void res.end();
    }
    route(req, res, send).catch((e) => {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      console.error(e instanceof Error ? e.stack : e);
      send(500, { error: e instanceof Error ? e.message : String(e) });
    });
  });
  server.listen(deps.port ?? config.port, "127.0.0.1");
  return server;
}
