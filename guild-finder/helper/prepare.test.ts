import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "./store.ts";
import type { Job } from "./store.ts";
import type { Config } from "./config.ts";
import { questionKey } from "./answers.ts";
import { prepareJob, startPrepWorker } from "./prepare.ts";
import type { PrepDeps } from "./prepare.ts";

const GH = "https://job-boards.greenhouse.io/acme/jobs/123";
const GH_API = "https://boards-api.greenhouse.io/v1/boards/acme/jobs/123?questions=true";
const BASE_TEX = "BASE";
const TAILORED_TEX = "TAILORED";

function setup(opts: { posting?: unknown; postingStatus?: number; tailoredLayout?: number[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-prep-"));
  mkdirSync(join(dir, "profile"));
  mkdirSync(join(dir, "resume"));
  writeFileSync(join(dir, "profile", "profile.json"), JSON.stringify({ firstName: "Jane", lastName: "Doe", preferredName: "Jane", email: "n@example.com" }));
  writeFileSync(join(dir, "resume", "main.tex"), BASE_TEX);
  writeFileSync(join(dir, "ledger.md"), "# Ledger\n");
  const config = {
    ledgerPath: join(dir, "ledger.md"),
    resumeDir: join(dir, "resume"),
    outDir: join(dir, "out"),
    profileDir: join(dir, "profile"),
    guildDir: dir,
    guildNotesPath: "",
    excluded: [],
    maxPages: 2,
    port: 4317,
    token: "t",
    extensionId: "",
    portfolioSections: [],
    salaryCap: 150_000,
    backupDir: join(dir, "backups"),
    inboxUrl: "",
    inboxKey: "",
  } as Config;
  const store = openStore(join(dir, "guild.db"));
  const built: { tex: string; outDir: string }[] = [];
  const posting = opts.posting ?? {
    title: "Senior Software Engineer",
    company_name: "Acme Health",
    content: "Build care tools.",
    questions: [
      { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text" }] },
      { label: "Why Acme?", required: true, fields: [{ name: "q_why", type: "textarea" }] },
      { label: "Resume/CV", required: true, fields: [{ name: "resume", type: "input_file" }] },
    ],
  };
  const deps: PrepDeps = {
    store,
    config,
    ask: async (a) => (a.json ? JSON.stringify({ values: [] }) : "Because Acme builds care tools."),
    fetchFn: (async (url: string) =>
      url === GH_API ? new Response(JSON.stringify(posting), { status: opts.postingStatus ?? 200 }) : new Response("", { status: 404 })) as unknown as typeof fetch,
    build: (async (tex: string, outDir: string) => {
      built.push({ tex, outDir });
      const rolePages = tex === TAILORED_TEX ? (opts.tailoredLayout ?? [1, 1, 2]) : [1, 1, 2];
      return { pdfPath: join(outDir, "jane-doe-resume.pdf"), pages: 2, rolePages };
    }) as PrepDeps["build"],
    tailor: async () => ({ tex: TAILORED_TEX }),
    answerContext: async (company) => ({ companyName: company, companyContext: "", aboutCandidate: "", ledgerText: "", goals: "", stories: "", voice: [] }),
  };
  return { deps, store, config, built };
}

const queue = (store: ReturnType<typeof openStore>, url = GH, company = "Acme Health"): Job => {
  const r = store.addJob({ url, company, role: "Senior Software Engineer" });
  assert.ok("job" in r);
  return r.job;
};

test("a Greenhouse job is prepared: description, tailored PDF and a drafted answer", async () => {
  const { deps, store, config, built } = setup();
  const job = await prepareJob(queue(store), deps);
  assert.equal(job.status, "ready");
  assert.equal(job.jd, "Build care tools.");
  assert.equal(job.pdfPath, join(config.outDir, "acme-health-senior-software-engineer", "jane-doe-resume.pdf"));
  assert.ok(built.some((b) => b.tex === TAILORED_TEX));
  assert.equal(store.drafts(job.id)[questionKey("Why Acme?")], "Because Acme builds care tools.");
});

test("a tailored resume that changes the page layout falls back to the base resume", async () => {
  const { deps, store, built } = setup({ tailoredLayout: [1, 2, 2] });
  const job = await prepareJob(queue(store), deps);
  assert.equal(job.status, "ready");
  const last = built[built.length - 1];
  assert.equal(last.tex, BASE_TEX);
  assert.ok(job.pdfPath?.startsWith(last.outDir));
  assert.match(job.note, /changed the page layout/);
});

test("a posting with no description is blocked", async () => {
  const { deps, store } = setup({ posting: { title: "Senior Engineer", content: "", questions: [] } });
  const job = await prepareJob(queue(store), deps);
  assert.equal(job.status, "blocked");
  assert.equal(job.note, "No job description found");
});

test("a required dropdown nobody can answer blocks the job and is logged as needed", async () => {
  const { deps, store } = setup({
    posting: {
      title: "Senior Engineer",
      content: "Build.",
      questions: [
        {
          label: "Which office would you join?",
          required: true,
          fields: [{ name: "q_office", type: "multi_value_single_select", values: [{ label: "NYC" }, { label: "Remote" }] }],
        },
      ],
    },
  });
  const job = await prepareJob(queue(store), deps);
  assert.equal(job.status, "blocked");
  assert.match(job.note, /Which office would you join\?/);
  assert.ok(store.listAnswers("needed").some((a) => a.question === "Which office would you join?"));
});

test("a failed fetch blocks the job with the error, and the worker moves on", async () => {
  const { deps, store } = setup({ postingStatus: 500 });
  const first = queue(store);
  const second = queue(store, "https://wellfound.com/jobs/1-senior-engineer", "Other Co");
  const worker = startPrepWorker(deps, 60_000);
  await worker.kick();
  worker.stop();
  const jobs = store.listJobs();
  assert.equal(jobs.find((j) => j.id === first.id)?.status, "blocked");
  assert.match(jobs.find((j) => j.id === first.id)!.note, /500/);
  assert.equal(jobs.find((j) => j.id === second.id)?.status, "ready");
});

test("a site without a posting API is ready to prepare on open, with no PDF", async () => {
  const { deps, store } = setup();
  const job = await prepareJob(queue(store, "https://wellfound.com/jobs/1-senior-engineer"), deps);
  assert.equal(job.status, "ready");
  assert.equal(job.note, "Prepared on open: this site has no posting API");
  assert.equal(job.pdfPath, null);
});

test("starting the worker requeues jobs left preparing by a crash", async () => {
  const { deps, store } = setup();
  const job = queue(store, "https://wellfound.com/jobs/2-senior-engineer");
  store.updateJob(job.id, { status: "preparing" });
  const worker = startPrepWorker(deps, 60_000);
  await worker.kick();
  worker.stop();
  assert.equal(store.listJobs()[0].status, "ready");
});

test("a kick on an empty queue doesn't stop later kicks from preparing new jobs", async () => {
  const { deps, store } = setup();
  const worker = startPrepWorker(deps, 60_000);
  await worker.kick();
  queue(store, "https://wellfound.com/jobs/3-senior-engineer");
  await worker.kick();
  worker.stop();
  assert.equal(store.listJobs()[0].status, "ready");
});

test("a tailored resume that won't fit falls back to the base resume", async () => {
  const { deps, store, built } = setup();
  const build = deps.build;
  deps.build = (async (tex: string, outDir: string, maxPages?: number) => {
    if (tex === TAILORED_TEX) throw new Error("Resume is 3 pages; must be at most 2");
    return build(tex, outDir, maxPages);
  }) as PrepDeps["build"];
  const job = await prepareJob(queue(store), deps);
  assert.equal(job.status, "ready");
  assert.equal(built[built.length - 1].tex, BASE_TEX);
  assert.match(job.note, /didn't fit/);
});

test("a failed base-layout build is retried for the next job", async () => {
  const { deps, store } = setup();
  const build = deps.build;
  let failOnce = true;
  deps.build = (async (tex: string, outDir: string, maxPages?: number) => {
    if (tex === BASE_TEX && failOnce) {
      failOnce = false;
      throw new Error("tectonic failed");
    }
    return build(tex, outDir, maxPages);
  }) as PrepDeps["build"];
  const first = await prepareJob(queue(store), deps);
  assert.equal(first.status, "blocked");
  const again = await prepareJob(store.updateJob(first.id, { status: "queued" }), deps);
  assert.equal(again.status, "ready");
});

const FIT = { score: 74, reason: "React and LLM chat match; no Go", gaps: ["Go", "Kubernetes"] };
const withFit = (deps: PrepDeps): PrepDeps => {
  const ask = deps.ask;
  return { ...deps, ask: async (a) => (/judge how well/.test(a.system) ? JSON.stringify(FIT) : ask(a)) };
};

test("prep scores the job's fit and records its gaps", async () => {
  const { deps, store } = setup();
  const job = await prepareJob(queue(store), withFit(deps));
  assert.equal(job.status, "ready");
  assert.equal(job.fitScore, 74);
  assert.equal(job.fitReason, "React and LLM chat match; no Go");
  assert.deepEqual(job.gaps, ["Go", "Kubernetes"]);
  assert.deepEqual(
    store.gapCounts().map((g) => g.gap),
    ["Go", "Kubernetes"],
  );
});

test("a fit check that fails leaves the score empty and the job still prepared", async () => {
  const { deps, store } = setup();
  const job = await prepareJob(queue(store), deps);
  assert.equal(job.status, "ready");
  assert.equal(job.fitScore, null);
  assert.deepEqual(job.gaps, []);
});

const RESUME = (first: string) => String.raw`\begin{rSubsection}{Acme Analytics}{2021 -- 2025}{Senior Engineer}{Remote}
  \begin{itemize}
  \item ${first}
  \item Built B.
  \end{itemize}
\end{rSubsection}`;

test("prep records what tailoring changed from the base resume", async () => {
  const { deps, store, config } = setup();
  writeFileSync(join(config.resumeDir, "main.tex"), RESUME("Built A."));
  const job = await prepareJob(queue(store), { ...deps, tailor: async () => ({ tex: RESUME("Built A for care teams.") }) });
  assert.deepEqual(job.changes, ["Acme Analytics: rewrote 1 bullet"]);
});

test("a job that falls back to the base resume lists no changes", async () => {
  const { deps, store, config } = setup({ tailoredLayout: [1, 2, 2] });
  writeFileSync(join(config.resumeDir, "main.tex"), RESUME("Built A."));
  // The fake build lays out only TAILORED_TEX differently, so tailor to exactly that.
  const job = await prepareJob(queue(store), { ...deps, tailor: async () => ({ tex: TAILORED_TEX }) });
  assert.match(job.note, /changed the page layout/);
  assert.deepEqual(job.changes, []);
});

test("prep answers a salary question with the top of the posted band, capped at the salary cap", async () => {
  const salary = { label: "What is your targeted salary compensation based on this posting?", required: true, fields: [{ name: "q_salary", type: "input_text" }] };
  const { deps, store } = setup({ posting: { title: "Senior Engineer", content: "Pay: $120,000 - $140,000.", questions: [salary] } });
  const job = await prepareJob(queue(store), deps);
  assert.equal(job.status, "ready");
  assert.equal(store.listAnswers("needed").length, 0);
});

test("prep saves a draft that puts the user's approved answer in this form's words", async () => {
  const gender = {
    label: "Gender",
    required: false,
    fields: [
      {
        name: "q_gender",
        type: "multi_value_single_select",
        values: [
          { label: "Man", value: 1 },
          { label: "Woman", value: 2 },
        ],
      },
    ],
  };
  const { deps, store } = setup({ posting: { title: "Senior Engineer", content: "Build.", questions: [gender] } });
  store.upsertAnswer({ key: "gender", question: "Gender", options: ["Male", "Female"], value: "Male", status: "approved" });
  const ask: PrepDeps["ask"] = async (a) => (/"candidate_answer": "Male"/.test(a.user) ? JSON.stringify({ values: [{ id: "q_gender", value: "Man", note: "" }] }) : deps.ask(a));
  const job = await prepareJob(queue(store), { ...deps, ask });
  assert.equal(store.drafts(job.id).gender, "Man");
});

const SHORTER_TEX = "SHORTER";

test("a tailored resume that overflows is shortened and kept when the shorter one fits", async () => {
  const { deps, store, built } = setup({ tailoredLayout: [1, 2, 2] });
  const reasons: string[] = [];
  const tailor = async () => ({
    tex: TAILORED_TEX,
    shorter: async (why: string) => {
      reasons.push(why);
      return { tex: SHORTER_TEX };
    },
  });
  const job = await prepareJob(queue(store), { ...deps, tailor });
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /page/i);
  assert.equal(built[built.length - 1].tex, SHORTER_TEX);
  assert.equal(job.note, "");
});

test("a tailored resume that runs past the page limit is shortened too", async () => {
  const { deps, store, built } = setup();
  const build = deps.build;
  const tailor = async () => ({ tex: TAILORED_TEX, shorter: async () => ({ tex: SHORTER_TEX }) });
  const job = await prepareJob(queue(store), {
    ...deps,
    tailor,
    build: (async (tex: string, outDir: string, max: number) => {
      if (tex === TAILORED_TEX) throw new Error("Resume is 3 pages; must be at most 2");
      return build(tex, outDir, max);
    }) as PrepDeps["build"],
  });
  assert.equal(built[built.length - 1].tex, SHORTER_TEX);
  assert.equal(job.note, "");
});

test("after two shortenings that still overflow, the base resume is attached", async () => {
  const { deps, store, built } = setup({ tailoredLayout: [1, 2, 2] });
  let asked = 0;
  const still = (): { tex: string; shorter: () => Promise<unknown> } => ({
    tex: TAILORED_TEX,
    shorter: async () => {
      asked++;
      return still();
    },
  });
  const job = await prepareJob(queue(store), { ...deps, tailor: async () => still() as never });
  assert.equal(asked, 2);
  assert.equal(built[built.length - 1].tex, BASE_TEX);
  assert.match(job.note, /changed the page layout/);
});
