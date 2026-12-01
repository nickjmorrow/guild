import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ask } from "./claude.ts";
import type { Config } from "./config.ts";
import { draftAnswer } from "./answer.ts";
import type { AnswerContext } from "./answer.ts";
import { fillFromAnswers, questionKey, recordNeeded } from "./answers.ts";
import { groupQuestions } from "./group.ts";
import { slug } from "./company.ts";
import { assessFit } from "./fit.ts";
import { salaryTarget } from "./salary.ts";
import { ruleFill } from "./fill.ts";
import type { Field, FillValue, Profile } from "./fill.ts";
import { parseLedger } from "./ledger.ts";
import { llmFill } from "./llm-fill.ts";
import { fetchPosting, parsePostingUrl } from "./posting.ts";
import type { Store, Job } from "./store.ts";
import { type buildPdf, sameLayout } from "./tailor/build.ts";
import { summarizeChanges } from "./tailor/changes.ts";
import type { Layout } from "./tailor/build.ts";
import { proposeTailor, shortenTailor } from "./tailor/propose.ts";
import { applyPlan } from "./tailor/tex.ts";
import type { TailorPlan } from "./tailor/types.ts";

export type PrepDeps = {
  store: Store;
  config: Config;
  ask: Ask;
  fetchFn: typeof fetch;
  build: typeof buildPdf;
  answerContext: (company: string, jobUrl: string, question: string) => Promise<AnswerContext>;
  /** Defaults to Claude's validated tailoring plan applied to the base resume; tests inject a fake. */
  tailor?: (jd: string) => Promise<Tailoring>;
};

/** A tailored resume's TeX, and a way to ask for a tighter version of it when it runs long. */
export type Tailoring = { tex: string; shorter?: (why: string) => Promise<Tailoring> };

/** Tighter rewordings tried before falling back to the base resume. */
const MAX_SHORTENINGS = 2;

export const NO_API_NOTE = "Prepared on open: this site has no posting API";
export const NO_JD_NOTE = "No job description found";
const LAYOUT_NOTE = "Tailoring changed the page layout, so the base resume is attached";
const TOO_LONG_NOTE = "The tailored resume didn't fit, so the base resume is attached";

const readText = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
const baseTex = (config: Config) => readFileSync(join(config.resumeDir, "main.tex"), "utf8");

/** The base resume's layout, built once per worker. It's a reference build, so it stays out of the Sync folder. */
const baseLayouts = new WeakMap<PrepDeps, Promise<Layout>>();
function baseLayout(deps: PrepDeps): Promise<Layout> {
  let layout = baseLayouts.get(deps);
  if (!layout) {
    layout = deps.build(baseTex(deps.config), join(tmpdir(), "guild-finder-base-layout"), deps.config.maxPages);
    // A failed build (Docker not running yet, a slow first start) is tried again for the next job, not cached.
    layout.catch(() => baseLayouts.delete(deps));
    baseLayouts.set(deps, layout);
  }
  return layout;
}

async function defaultTailor(jd: string, deps: PrepDeps): Promise<Tailoring> {
  const tex = baseTex(deps.config);
  const ledger = parseLedger(readText(deps.config.ledgerPath), deps.config.portfolioSections);
  const { config, ask } = deps;
  const tailoring = (plan: TailorPlan): Tailoring => ({
    tex: applyPlan(tex, plan),
    shorter: async (why) => tailoring(await shortenTailor(plan, why, ledger, tex, config.excluded, ask)),
  });
  return tailoring((await proposeTailor(jd, ledger, tex, config.excluded, ask)).plan);
}

/** Tailored resume when it keeps the base layout, else the base resume. Returns the PDF path, a note, and
 *  what tailoring changed (nothing, for the base resume). */
async function buildResume(job: Job, jd: string, deps: PrepDeps): Promise<{ pdfPath: string; note: string; changes: string[] }> {
  const outDir = join(deps.config.outDir, `${slug(job.company)}-${slug(job.role)}`);
  const base = await baseLayout(deps);
  let tailoring = await (deps.tailor ?? ((j: string) => defaultTailor(j, deps)))(jd);
  let note = LAYOUT_NOTE;
  // A version that runs long is reworded tighter (Claude is trusted to save the line) before giving up on tailoring.
  for (let shortened = 0; ; shortened++) {
    let why: string;
    try {
      const built = await deps.build(tailoring.tex, outDir, deps.config.maxPages);
      if (sameLayout(built, base)) return { pdfPath: built.pdfPath, note: "", changes: summarizeChanges(baseTex(deps.config), tailoring.tex) };
      note = LAYOUT_NOTE;
      why =
        built.pages > base.pages
          ? `runs to ${built.pages} pages instead of ${base.pages}`
          : "pushes text past a page break: something that ends on page 1 in the base resume now ends on page 2";
    } catch (e) {
      if (!(e instanceof Error && /must be at most/.test(e.message))) throw e;
      note = TOO_LONG_NOTE;
      why = `runs past the ${deps.config.maxPages}-page limit`;
    }
    if (shortened >= MAX_SHORTENINGS || !tailoring.shorter) break;
    tailoring = await tailoring.shorter(why);
  }
  const fallback = await deps.build(baseTex(deps.config), outDir, deps.config.maxPages);
  return { pdfPath: fallback.pdfPath, note, changes: [] };
}

/** Fit score and gaps. A failed check leaves them empty rather than blocking the job: they inform, they don't gate. */
async function scoreFit(job: Job, jd: string, deps: PrepDeps): Promise<void> {
  try {
    const known = deps.store.gapCounts().map((g) => g.gap);
    const fit = await assessFit(jd, readText(deps.config.ledgerPath), known, deps.ask);
    deps.store.setGaps(job.id, fit.gaps);
    deps.store.updateJob(job.id, { fitScore: fit.score, fitReason: fit.reason });
  } catch (e) {
    console.error(`guild-finder: fit check failed for ${job.company}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function loadProfile(config: Config): Profile | null {
  const path = join(config.profileDir, "profile.json");
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

/** Answer the posting's questions ahead of time: approved answers and rules need nothing saved; Claude's values and
 *  drafted free text are saved as drafts for the fill on open. Returns the required questions nobody could answer. */
async function answerQuestions(job: Job, questions: Field[], jd: string, deps: PrepDeps): Promise<string[]> {
  const { store } = deps;
  await groupQuestions(questions, store, deps.ask);
  const fromAnswers = fillFromAnswers(questions, store);
  const stored = loadProfile(deps.config);
  // The salary ask depends on this posting's band, so it's worked out here rather than kept in the profile.
  const profile = stored && { ...stored, salary: salaryTarget(jd, deps.config.salaryCap) };
  // Questions the user answered in other words skip the rules and go to Claude, which picks this form's option.
  const theirs = fromAnswers.theirs;
  const ruleable = fromAnswers.rest.filter((f) => !(f.id in theirs));
  const ruled = profile ? ruleFill(ruleable, profile) : { filled: [], unmatched: ruleable };
  ruled.unmatched.push(...fromAnswers.rest.filter((f) => f.id in theirs));
  const essays = ruled.unmatched.filter((f) => f.type === "textarea");
  const short = ruled.unmatched.filter((f) => f.type !== "textarea");
  const values: FillValue[] = [...fromAnswers.filled, ...ruled.filled];
  for (const field of essays) {
    const ctx = await deps.answerContext(job.company, job.url, field.label);
    const { text } = await draftAnswer({ question: field.label, company: job.company, role: job.role, jd, maxLength: field.maxLength }, ctx, deps.ask);
    store.saveDraft(job.id, questionKey(field.label), text);
    values.push({ id: field.id, value: text, source: "draft" });
  }
  if (short.length && profile) {
    for (const v of await llmFill(short, profile, readText(deps.config.ledgerPath), deps.ask, theirs)) {
      const field = short.find((f) => f.id === v.id)!;
      if (v.value !== null) store.saveDraft(job.id, questionKey(field.label), v.value);
      values.push(v);
    }
  } else {
    values.push(...short.map((f) => ({ id: f.id, value: null, source: "skip" as const })));
  }
  recordNeeded(questions, values, store, job.id);
  const missing = new Set(values.filter((v) => v.value === null).map((v) => v.id));
  return questions.filter((q) => q.required && q.type !== "file" && missing.has(q.id)).map((q) => q.label);
}

export async function prepareJob(job: Job, deps: PrepDeps): Promise<Job> {
  const { store } = deps;
  store.updateJob(job.id, { status: "preparing", note: "" });
  try {
    if (!parsePostingUrl(job.url)) return store.updateJob(job.id, { status: "ready", note: NO_API_NOTE });
    const posting = await fetchPosting(job.url, deps.fetchFn);
    if (!posting) return store.updateJob(job.id, { status: "blocked", note: "The posting is no longer listed" });
    if (!posting.jd.trim()) return store.updateJob(job.id, { status: "blocked", note: NO_JD_NOTE });
    const current = store.updateJob(job.id, { jd: posting.jd, company: job.company || posting.company, role: job.role || posting.role });
    await scoreFit(current, posting.jd, deps);
    const resume = await buildResume(current, posting.jd, deps);
    const unanswered = await answerQuestions(current, posting.questions, posting.jd, deps);
    const notes = [resume.note, unanswered.length ? `Needs your answer: ${unanswered.join("; ")}` : ""].filter(Boolean).join(". ");
    return store.updateJob(job.id, { status: unanswered.length ? "blocked" : "ready", pdfPath: resume.pdfPath, note: notes, changes: resume.changes });
  } catch (e) {
    return store.updateJob(job.id, { status: "blocked", note: e instanceof Error ? e.message : String(e) });
  }
}

/** Prepares queued jobs one at a time: every intervalMs, and right away on kick(). */
export function startPrepWorker(deps: PrepDeps, intervalMs = 60_000): { stop(): void; kick(): Promise<void> } {
  // A job left "preparing" means the helper stopped mid-way; prepare it again.
  for (const job of deps.store.listJobs(["preparing"])) deps.store.updateJob(job.id, { status: "queued" });
  let running: Promise<void> | null = null;
  const drain = async () => {
    for (let job = deps.store.nextQueued(); job; job = deps.store.nextQueued()) await prepareJob(job, deps);
  };
  const kick = (): Promise<void> => {
    // .finally runs after this assignment even when the queue is empty, so the flag is always cleared.
    if (!running)
      running = drain().finally(() => {
        running = null;
      });
    return running;
  };
  const timer = setInterval(() => void kick(), intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer), kick };
}
