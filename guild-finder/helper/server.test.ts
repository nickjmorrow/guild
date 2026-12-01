import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { startServer } from "./server.ts";
import { openStore } from "./store.ts";
import type { Store } from "./store.ts";
import { questionKey, recordNeeded } from "./answers.ts";
import type { Config } from "./config.ts";

const TOKEN = "t0ken";
const ORIGIN = "chrome-extension://abc";
let dir: string;
let server: Server;
let base: string;
let store: Store;

function config(extensionId: string): Config {
  return {
    ledgerPath: join(dir, "ledger.md"),
    resumeDir: dir,
    outDir: join(dir, "out"),
    profileDir: join(dir, "profile"),
    guildDir: dir,
    guildNotesPath: "",
    excluded: [],
    maxPages: 2,
    port: 4317,
    token: TOKEN,
    extensionId,
    portfolioSections: [],
    salaryCap: 150_000,
    backupDir: join(dir, "backups"),
    inboxUrl: "",
    inboxKey: "",
  };
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "guild-finder-server-"));
  mkdirSync(join(dir, "profile"));
  writeFileSync(join(dir, "profile", "profile.json"), JSON.stringify({ firstName: "Jane", lastName: "Doe", preferredName: "Jane", email: "n@example.com" }));
  writeFileSync(join(dir, "ledger.md"), "# Ledger\n");
  writeFileSync(
    join(dir, "main.tex"),
    String.raw`\begin{rSection}{Experience}
\begin{rSubsection}{Acme Analytics}{2021 -- 2025}{Senior Engineer}{Remote}
  \begin{itemize}
  \item Built the nightly billing export.
  \end{itemize}
\end{rSubsection}
\end{rSection}
\begin{rSection}{Skills}
\textbf{Languages:} TypeScript
\textbf{Technologies:} React
\end{rSection}`,
  );
  store = openStore(join(dir, "guild.db"));
  const ask = async () => {
    throw new Error("Claude Code isn't signed in (run `claude`, then /login)");
  };
  server = startServer(config("abc"), { store, ask, fetchFn: fetch, cacheDir: join(dir, "cache"), port: 0 });
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const auth = { "x-apply-token": TOKEN, origin: ORIGIN };

test("listens only on 127.0.0.1", () => {
  assert.equal((server.address() as AddressInfo).address, "127.0.0.1");
});
test("/extension-version needs the token and returns the extension's fingerprint", async () => {
  assert.equal((await post("/extension-version", {}, { origin: ORIGIN })).status, 401);
  const r = await post("/extension-version", {}, auth);
  assert.equal(r.status, 200);
  assert.match((await r.json()).version, /^[0-9a-f]{16}$/);
});
test("/app-version needs the token and fingerprints the app files and this run", async () => {
  assert.equal((await post("/app-version", {}, { origin: ORIGIN })).status, 401);
  const r = await post("/app-version", {}, auth);
  assert.equal(r.status, 200);
  assert.match((await r.json()).version, /^[0-9a-f]{16}\.[0-9a-z]+$/);
});
test("/health needs no token", async () => {
  const r = await fetch(base + "/health");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
});
test("/pair gives the token only to the pinned extension", async () => {
  const ok = await fetch(base + "/pair", { headers: { origin: ORIGIN } });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { token: TOKEN });
  assert.equal((await fetch(base + "/pair", { headers: { origin: "chrome-extension://other" } })).status, 403);
  assert.equal((await fetch(base + "/pair", { headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await fetch(base + "/pair")).status, 403);
});
test("/pair refuses everyone while no extensionId is pinned", async () => {
  const s = startServer(config(""), { store, ask: async () => "", fetchFn: fetch, cacheDir: join(dir, "cache"), port: 0 });
  await new Promise((r) => s.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/pair`, { headers: { origin: "chrome-extension://zzz" } });
  assert.equal(r.status, 403);
  assert.doesNotMatch(await r.text(), new RegExp(TOKEN));
  s.close();
});
test("no token gets 401", async () => {
  assert.equal((await post("/fill-plan", { fields: [] }, { origin: ORIGIN })).status, 401);
});
test("a token without an Origin gets 403", async () => {
  assert.equal((await post("/fill-plan", { fields: [] }, { "x-apply-token": TOKEN })).status, 403);
  assert.equal((await fetch(base + "/tailor/pdf/x", { headers: { "x-apply-token": TOKEN } })).status, 403);
});
test("wrong token gets 401", async () => {
  assert.equal((await post("/fill-plan", { fields: [] }, { ...auth, "x-apply-token": "nope" })).status, 401);
});
test("wrong origin gets 403", async () => {
  assert.equal((await post("/fill-plan", { fields: [] }, { ...auth, origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/fill-plan", { fields: [] }, { ...auth, origin: "chrome-extension://other" })).status, 403);
});
test("preflight answers for the allowed origin only", async () => {
  const ok = await fetch(base + "/fill-plan", { method: "OPTIONS", headers: { origin: ORIGIN } });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(ok.headers.get("access-control-allow-headers"), "X-Apply-Token, Content-Type");
  assert.equal(ok.headers.get("access-control-allow-methods"), "GET, POST");
  assert.equal((await fetch(base + "/fill-plan", { method: "OPTIONS", headers: { origin: "https://evil.example" } })).status, 403);
});
test("/fill-plan returns rule values and nulls the fields the LLM could not fill", async () => {
  const fields = [
    { id: "a", label: "First name", type: "text", required: true },
    { id: "b", label: "Why do you want to work here?", type: "textarea", required: true },
  ];
  const r = await post("/fill-plan", { fields }, auth);
  assert.equal(r.status, 200);
  const { values } = (await r.json()) as { values: any[] };
  assert.equal(values.find((v) => v.id === "a").value, "Jane");
  const b = values.find((v) => v.id === "b");
  assert.equal(b.value, null);
  assert.match(b.note, /isn't signed in/);
});
test("/fill-plan fills from an approved answer before rules or Claude", async () => {
  store.upsertAnswer({ key: questionKey("Pronouns"), question: "Pronouns", options: [], value: "he/him", status: "approved" });
  const r = await post("/fill-plan", { fields: [{ id: "p", label: "Pronouns", type: "text", required: false }] }, auth);
  assert.deepEqual((await r.json()).values, [{ id: "p", value: "he/him", source: "answer" }]);
});
test("/fill-plan logs a required question nobody could answer", async () => {
  await post("/fill-plan", { fields: [{ id: "s", label: "Security clearance level", type: "text", required: true }] }, auth);
  assert.ok(store.listAnswers("needed").some((a) => a.question === "Security clearance level"));
});
test("bad JSON gets 400", async () => {
  assert.equal((await post("/fill-plan", "{nope", auth)).status, 400);
});
test("Claude-backed routes give 503 without a key", async () => {
  const r = await post("/tailor", { jd: "x", company: "Acme", role: "Eng" }, auth);
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: "Claude Code isn't signed in (run `claude`, then /login)" });
});
test("unknown plan id gets 404", async () => {
  assert.equal((await post("/tailor/build", { planId: "missing" }, auth)).status, 404);
});
test("empty extensionId accepts any chrome-extension origin but still needs the token", async () => {
  const s = startServer(config(""), { store, ask: async () => "", fetchFn: fetch, cacheDir: join(dir, "cache"), port: 0 });
  await new Promise((r) => s.once("listening", r));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/fill-plan`;
  const body = JSON.stringify({ fields: [] });
  const h = { "content-type": "application/json", origin: "chrome-extension://zzz" };
  assert.equal((await fetch(url, { method: "POST", headers: h, body })).status, 401);
  assert.equal((await fetch(url, { method: "POST", headers: { ...h, "x-apply-token": TOKEN }, body })).status, 200);
  assert.equal((await fetch(url, { method: "POST", headers: { ...h, origin: "https://evil.example", "x-apply-token": TOKEN }, body })).status, 403);
  s.close();
});

test("/tailor stores the plan and returns an id and diff", async () => {
  const plan = {
    roles: [{ company: "Acme Analytics", bullets: [{ text: "Built the nightly billing export.", source: "Built the nightly billing export." }] }],
    skills: { languages: ["TypeScript"], technologies: ["React"] },
  };
  const s = startServer(config(""), { store, ask: async () => JSON.stringify(plan), fetchFn: fetch, cacheDir: join(dir, "cache"), port: 0 });
  await new Promise((r) => s.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/tailor`, {
    method: "POST",
    headers: { "x-apply-token": TOKEN, origin: ORIGIN },
    body: JSON.stringify({ jd: "x", company: "Acme", role: "Eng", jobUrl: "" }),
  });
  const body = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.match(body.planId, /^[0-9a-f]{24}$/);
  assert.equal(body.diff[0].company, "Acme Analytics");
  s.close();
});

test("oversized body gets a real 413", async () => {
  const r = await post("/fill-plan", JSON.stringify({ fields: [], pad: "x".repeat(3 * 1024 * 1024) }), auth);
  assert.equal(r.status, 413);
  assert.equal(r.headers.get("connection"), "close");
});
test("missing profile gets 400", async () => {
  const d = mkdtempSync(join(tmpdir(), "guild-finder-noprofile-"));
  const s = startServer({ ...config(""), profileDir: join(d, "profile"), ledgerPath: join(d, "l.md") }, { store, ask: async () => "", fetchFn: fetch, cacheDir: d, port: 0 });
  await new Promise((r) => s.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/fill-plan`, {
    method: "POST",
    headers: { "x-apply-token": TOKEN, origin: ORIGIN },
    body: JSON.stringify({ fields: [] }),
  });
  assert.equal(r.status, 400);
  assert.match(((await r.json()) as any).error, /profile\.example/);
  s.close();
  rmSync(d, { recursive: true, force: true });
});
test("/tailor/build keeps the output directory inside outDir", async () => {
  const plan = {
    roles: [{ company: "Acme Analytics", bullets: [{ text: "Built the nightly billing export.", source: "Built the nightly billing export." }] }],
    skills: { languages: ["TypeScript"], technologies: ["React"] },
  };
  let builtIn = "";
  const fakeBuild = async (_tex: string, outDir: string) => {
    builtIn = outDir;
    return { pdfPath: join(outDir, "x.pdf"), pages: 1, rolePages: [] };
  };
  const s = startServer(config(""), { store, ask: async () => JSON.stringify(plan), fetchFn: fetch, cacheDir: join(dir, "cache"), buildPdf: fakeBuild, port: 0 });
  await new Promise((r) => s.once("listening", r));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  const h = { "x-apply-token": TOKEN, origin: ORIGIN };
  const { planId } = (await (
    await fetch(url + "/tailor", { method: "POST", headers: h, body: JSON.stringify({ jd: "x", company: "../../x", role: "../Eng", jobUrl: "" }) })
  ).json()) as any;
  const r = await fetch(url + "/tailor/build", { method: "POST", headers: h, body: JSON.stringify({ planId }) });
  assert.equal(r.status, 200);
  const out = join(dir, "out");
  assert.ok(builtIn.startsWith(out + "/"), builtIn);
  assert.ok(!builtIn.slice(out.length + 1).includes("/"), builtIn);
  s.close();
});
test("startServer on a taken port emits a clear error instead of throwing", async () => {
  const taken = (server.address() as AddressInfo).port;
  const s = startServer(config(""), { store, ask: async () => "", fetchFn: fetch, cacheDir: dir, port: taken });
  const e = await new Promise<NodeJS.ErrnoException>((r) => s.once("error", r));
  assert.equal(e.code, "EADDRINUSE");
});

test("/answer: company research goes in <company>, about.md in <about_candidate>, and the name is the company", async () => {
  const d = mkdtempSync(join(tmpdir(), "guild-finder-answer-"));
  mkdirSync(join(d, "profile"));
  writeFileSync(join(d, "profile", "about.md"), "ABOUT-ME: I want to work on clean energy.");
  writeFileSync(join(d, "profile", "stories.md"), "STORIES: I interviewed users first.");
  const calls: { system: string; user: string; webSearch?: unknown }[] = [];
  const ask = async (args: { system: string; user: string; webSearch?: unknown }) => {
    calls.push(args);
    return args.webSearch ? "RESEARCH: Acme sells grid software to utilities." : "Drafted answer.";
  };
  const s = startServer(
    { ...config(""), profileDir: join(d, "profile") },
    {
      store,
      ask,
      fetchFn: fetch,
      cacheDir: join(d, "cache"),
      seenPath: join(d, "none.json"),
      port: 0,
    },
  );
  await new Promise((r) => s.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/answer`, {
    method: "POST",
    headers: { "x-apply-token": TOKEN, origin: ORIGIN },
    body: JSON.stringify({ question: "Why Acme?", company: "Acme", role: "Eng", jd: "Build grid things.", jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1" }),
  });
  const body = (await r.json()) as any;
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.text, "Drafted answer.");
  assert.equal(body.companyContext, "ok");
  const draft = calls.find((c) => !c.webSearch)!;
  const company = /<company name="([^"]*)">\n([\s\S]*?)\n<\/company>/.exec(draft.user);
  const about = /<about_candidate>\n([\s\S]*?)\n<\/about_candidate>/.exec(draft.user);
  assert.ok(company && about, draft.user);
  assert.match(draft.user, /<stories>\nSTORIES: I interviewed users first\.\n<\/stories>/);
  assert.equal(company[1], "Acme");
  assert.match(company[2], /RESEARCH: Acme sells grid software/);
  assert.doesNotMatch(company[2], /ABOUT-ME/);
  assert.match(about[1], /ABOUT-ME: I want to work on clean energy\./);
  assert.doesNotMatch(about[1], /RESEARCH/);
  s.close();
  rmSync(d, { recursive: true, force: true });
});

test("/answer reports companyContext none when research finds nothing, and handles an empty jobUrl", async () => {
  const d = mkdtempSync(join(tmpdir(), "guild-finder-answer-none-"));
  const ask = async (args: { webSearch?: unknown }) => {
    if (args.webSearch) throw Object.assign(new Error("search unavailable"), { status: 500 });
    return "Drafted from the JD.";
  };
  const s = startServer(
    { ...config(""), profileDir: join(d, "profile") },
    {
      store,
      ask,
      fetchFn: fetch,
      cacheDir: join(d, "cache"),
      seenPath: join(d, "none.json"),
      port: 0,
    },
  );
  await new Promise((r) => s.once("listening", r));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/answer`;
  const h = { "x-apply-token": TOKEN, origin: ORIGIN };
  const errors = console.error;
  console.error = () => {};
  try {
    for (const extra of [
      { company: "Acme", jobUrl: "" },
      { company: "", jobUrl: "https://acme.example/jobs/1" },
    ]) {
      const r = await fetch(url, { method: "POST", headers: h, body: JSON.stringify({ question: "Why?", role: "Eng", jd: "Build.", ...extra }) });
      const body = (await r.json()) as any;
      assert.equal(r.status, 200, JSON.stringify(body));
      assert.equal(body.companyContext, "none", JSON.stringify(extra));
      assert.equal(body.text, "Drafted from the JD.");
    }
  } finally {
    console.error = errors;
    s.close();
    rmSync(d, { recursive: true, force: true });
  }
});

// ---- jobs, answers and the Guild app ----------------------------------------

import { request as httpRequest } from "node:http";

/** A GET with an arbitrary Host header (fetch won't let tests set Host). */
function rawGet(path: string, host: string): Promise<{ status: number; body: string }> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, headers: { host } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("/jobs/add adds jobs, reports skips, and /jobs lists them", async () => {
  const r = await post(
    "/jobs/add",
    {
      jobs: [
        { url: "https://jobs.lever.co/routes/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Routes Co", role: "Senior Software Engineer" },
        { url: "https://jobs.lever.co/routes/bbbbbbbb-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Other Co", role: "Staff Software Engineer" },
      ],
    },
    auth,
  );
  const { added, skipped } = await r.json();
  assert.equal(added.length, 1);
  assert.deepEqual(skipped, [{ url: "https://jobs.lever.co/routes/bbbbbbbb-aaaa-aaaa-aaaa-aaaaaaaaaaaa", reason: "staff-level" }]);
  const { jobs } = await (await post("/jobs", { statuses: ["queued"] }, auth)).json();
  assert.ok(jobs.some((j: any) => j.company === "Routes Co"));
});

test("/jobs/for-page matches a job by URL and says whether it has a PDF", async () => {
  const added = store.addJob({ url: "https://jobs.lever.co/forpage/cccccccc-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "For Page", role: "Senior Engineer" });
  assert.ok("job" in added);
  const pdfPath = join(dir, "for-page.pdf");
  writeFileSync(pdfPath, "%PDF-1.4 fake");
  store.updateJob(added.job.id, { status: "ready", pdfPath });
  const hit = await (await post("/jobs/for-page", { url: "https://jobs.lever.co/forpage/cccccccc-aaaa-aaaa-aaaa-aaaaaaaaaaaa/apply" }, auth)).json();
  assert.equal(hit.job.id, added.job.id);
  assert.equal(hit.hasPdf, true);
  const miss = await (await post("/jobs/for-page", { url: "https://jobs.lever.co/forpage/none" }, auth)).json();
  assert.deepEqual(miss, { job: null, hasPdf: false });
  const pdf = await post("/jobs/pdf", { jobId: added.job.id }, auth);
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  assert.equal(await pdf.text(), "%PDF-1.4 fake");
});

test("/jobs/submitted marks the page's job submitted", async () => {
  const added = store.addJob({ url: "https://jobs.lever.co/sub/dddddddd-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Sub Co", role: "Senior Engineer" });
  assert.ok("job" in added);
  const { job } = await (await post("/jobs/submitted", { url: added.job.url }, auth)).json();
  assert.equal(job.status, "submitted");
});

test("/answers lists by status and /answers/set approves", async () => {
  const a = store.upsertAnswer({ key: "routes q", question: "Routes Q", options: [], value: "", status: "needed" });
  const { answers } = await (await post("/answers", { status: "needed" }, auth)).json();
  assert.ok(answers.some((x: any) => x.id === a.id));
  const { answer } = await (await post("/answers/set", { id: a.id, status: "approved", value: "Yes" }, auth)).json();
  assert.equal(answer.status, "approved");
  assert.equal(answer.value, "Yes");
});

test("/answers/one-off drops a question's pending answers and it's never logged or saved again", async () => {
  const label = "Security code two";
  const needed = store.upsertAnswer({ key: questionKey(label), question: label, options: [], value: "", status: "needed" });
  assert.equal((await post("/answers/one-off", { id: needed.id }, auth)).status, 200);
  assert.ok(!store.listAnswers().some((a) => a.key === needed.key && a.status !== "denied"));
  assert.equal(store.groupFor(questionKey(label))?.oneOff, true);
  recordNeeded([{ id: "q", label, type: "text", required: true } as any], [{ id: "q", value: null, source: "skip" }], store, null);
  await post("/answers/candidates", { url: "https://x.test/job", entries: [{ label, options: [], value: "481516" }] }, auth);
  assert.ok(!store.listAnswers().some((a) => a.key === needed.key && a.status !== "denied"));
  assert.equal((await post("/answers/one-off", { id: 99999 }, auth)).status, 404);
});

test("/answers/candidates saves what the user typed, except values already approved", async () => {
  store.upsertAnswer({ key: questionKey("Pronouns two"), question: "Pronouns two", options: [], value: "he/him", status: "approved" });
  const r = await post(
    "/answers/candidates",
    {
      url: "https://x.test/job",
      entries: [
        { label: "Pronouns two", options: [], value: "he/him" },
        { label: "Hometown", options: [], value: "Springfield" },
      ],
    },
    auth,
  );
  assert.deepEqual(await r.json(), { saved: 1 });
  assert.ok(store.listAnswers("candidate").some((a) => a.question === "Hometown" && a.value === "Springfield"));
});

test("the Guild app's own origin may call the API with the token", async () => {
  const { port } = server.address() as AddressInfo;
  const r = await post("/answers", {}, { "x-apply-token": TOKEN, origin: `http://127.0.0.1:${port}` });
  assert.equal(r.status, 200);
});

test("GET /app serves the page with the token, only on a local Host", async () => {
  const { port } = server.address() as AddressInfo;
  const ok = await rawGet("/app", `127.0.0.1:${port}`);
  assert.equal(ok.status, 200);
  assert.ok(ok.body.includes(`content="${TOKEN}"`));
  assert.equal((await rawGet("/app", `localhost:${port}`)).status, 200);
  assert.equal((await rawGet("/app", "evil.example")).status, 403);
});

test("GET /app serves every script the page loads", async () => {
  const { port } = server.address() as AddressInfo;
  const page = (await rawGet("/app", `127.0.0.1:${port}`)).body;
  const scripts = [...page.matchAll(/<script[^>]*src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(scripts.includes("/app/field.js"));
  for (const src of [...scripts, "/app/app-logic.js"]) assert.equal((await rawGet(src, `127.0.0.1:${port}`)).status, 200, src);
});

test("every route refuses a request whose Host isn't local", async () => {
  assert.equal((await rawGet("/health", "evil.example")).status, 403);
});

test("approving an answer re-queues jobs blocked on that question", async () => {
  const added = store.addJob({ url: "https://jobs.lever.co/requeue/eeeeeeee-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Requeue Co", role: "Senior Engineer" });
  assert.ok("job" in added);
  store.updateJob(added.job.id, { status: "blocked", note: "Needs your answer: Phone number; Are you an employee?" });
  const needed = store.upsertAnswer({ key: questionKey("Phone number"), question: "Phone number", options: [], value: "", status: "needed", jobId: added.job.id });
  await post("/answers/set", { id: needed.id, status: "approved", value: "312-555-0100" }, auth);
  assert.equal(store.listJobs().find((j) => j.id === added.job.id)?.status, "queued");
});

test("/fill-plan with claude: false fills from answers and rules only, without logging needed questions", async () => {
  const fields = [
    { id: "a", label: "First name", type: "text", required: true },
    { id: "z", label: "Favorite fast-mode question", type: "text", required: true },
  ];
  const { values } = await (await post("/fill-plan", { fields, claude: false }, auth)).json();
  assert.equal(values.find((v: any) => v.id === "a").value, "Jane");
  assert.deepEqual(
    values.find((v: any) => v.id === "z"),
    { id: "z", value: null, source: "skip" },
  );
  assert.ok(!store.listAnswers("needed").some((a) => a.question === "Favorite fast-mode question"));
});

test("/gaps lists each gap with how many jobs asked for it", async () => {
  const added = store.addJob({ url: "https://jobs.lever.co/gaps/dddddddd-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Gaps Co", role: "Senior Engineer" });
  assert.ok("job" in added);
  store.setGaps(added.job.id, ["Rust"]);
  assert.equal((await post("/gaps", {}, { origin: ORIGIN })).status, 401);
  const { gaps } = await (await post("/gaps", {}, auth)).json();
  assert.deepEqual(
    gaps.find((g: { gap: string }) => g.gap === "Rust"),
    { gap: "Rust", count: 1 },
  );
});

test("/fill-plan answers salary from the job's posted band, or the cap without one", async () => {
  const url = "https://jobs.lever.co/salary/eeeeeeee-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const added = store.addJob({ url, company: "Salary Co", role: "Senior Engineer" });
  assert.ok("job" in added);
  store.updateJob(added.job.id, { jd: "The range is $120,000 - $140,000." });
  const fields = [{ id: "s", label: "Desired salary", type: "text", required: true }];
  const plan = async (u: string) => (await (await post("/fill-plan", { fields, url: u, claude: false }, auth)).json()).values[0].value;
  assert.equal(await plan(url), "$140,000");
  assert.equal(await plan("https://jobs.lever.co/unknown/ffffffff-aaaa-aaaa-aaaa-aaaaaaaaaaaa"), "$150,000");
});

test("/fill-plan maps an approved answer onto a form that words the option differently", async () => {
  store.upsertAnswer({ key: "gender", question: "Gender", options: ["Male", "Female"], value: "Male", status: "approved" });
  const ask = async (a: { user: string }) => JSON.stringify({ values: /"candidate_answer": "Male"/.test(a.user) ? [{ id: "g", value: "Man", note: "" }] : [] });
  const s = startServer(config(""), { store, ask, fetchFn: fetch, cacheDir: join(dir, "cache"), port: 0 });
  await new Promise((r) => s.once("listening", r));
  try {
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/fill-plan`;
    const fields = [{ id: "g", label: "How would you describe your gender identity?", type: "checkbox", options: ["Man", "Woman"], required: false }];
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-apply-token": TOKEN, origin: ORIGIN }, body: JSON.stringify({ fields }) });
    assert.deepEqual((await r.json()).values, [{ id: "g", value: "Man", source: "llm" }]);
  } finally {
    s.close();
  }
});

test("/jobs/update edits an application's stage and sheet columns, and refuses anything else", async () => {
  const added = store.addJob({ url: "https://jobs.lever.co/edit/abababab-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Edit Co", role: "Senior Engineer", status: "submitted" });
  assert.ok("job" in added);
  const id = added.job.id;
  const ok = await post("/jobs/update", { id, patch: { status: "interviewing", statusNote: "Onsite 11/4", notes: "liked them", dateApplied: "2026-10-20" } }, auth);
  assert.equal(ok.status, 200);
  const { job } = await ok.json();
  assert.equal(job.status, "interviewing");
  assert.equal(job.statusNote, "Onsite 11/4");
  assert.equal(job.dateApplied, "2026-10-20");
  assert.equal((await post("/jobs/update", { id, patch: { status: "ready" } }, auth)).status, 400);
  assert.equal((await post("/jobs/update", { id, patch: { dateApplied: "next tuesday" } }, auth)).status, 400);
  assert.equal((await post("/jobs/update", { id, patch: { pdfPath: "/etc/passwd" } }, auth)).status, 400);
  assert.equal((await post("/jobs/update", { id: 99999, patch: { notes: "x" } }, auth)).status, 404);
});

test("/sweep reports the latest run's failed boards and source problems", async () => {
  const sweeps = join(dir, "sweeps");
  mkdirSync(sweeps, { recursive: true });
  writeFileSync(
    join(sweeps, "candidates.json"),
    JSON.stringify({
      fetchedAt: "2026-10-28T13:00:00.000Z",
      counts: [
        { company: "Ok Co", ats: "lever", open: 4 },
        { company: "Gone Co", ats: "ashby", open: 0, error: "HTTP 404" },
      ],
      candidates: [],
      problems: [{ source: "wellfound", message: "signed out", at: "2026-10-28T13:05:00.000Z" }],
    }),
  );
  const r = await (await post("/sweep", {}, auth)).json();
  assert.equal(r.folder, dir);
  assert.equal(r.boards, 2);
  assert.deepEqual(r.failed, [{ company: "Gone Co", ats: "ashby", error: "HTTP 404" }]);
  assert.equal(r.problems[0].source, "wellfound");
  rmSync(join(sweeps, "candidates.json"));
  assert.deepEqual(await (await post("/sweep", {}, auth)).json(), { folder: dir, fetchedAt: null, boards: 0, failed: [], problems: [] });
});

test("/jobs/update lets Today's Pass move a ready job to skipped", async () => {
  const added = store.addJob({ url: "https://jobs.lever.co/pass/efefefef-aaaa-aaaa-aaaa-aaaaaaaaaaaa", company: "Pulled Co", role: "Senior Engineer", status: "ready" });
  assert.ok("job" in added);
  const { job } = await (await post("/jobs/update", { id: added.job.id, patch: { status: "skipped" } }, auth)).json();
  assert.equal(job.status, "skipped");
});

test("/jobs/submitted sets Date Applied to today when it's empty", async () => {
  const url = "https://jobs.lever.co/sub/cdcdcdcd-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  store.addJob({ url, company: "Dated Co", role: "Senior Engineer" });
  const { job } = await (await post("/jobs/submitted", { url }, auth)).json();
  assert.equal(job.status, "submitted");
  assert.match(job.dateApplied, /^\d{4}-\d{2}-\d{2}$/);
});
test("/jobs/submitted adds a job Guild didn't have, applied today", async () => {
  const url = "https://jobs.ashbyhq.com/newco/eeeeeeee-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const { job } = await (await post("/jobs/submitted", { url, company: "NewCo", role: "Senior Software Engineer" }, auth)).json();
  assert.equal(job.company, "NewCo");
  assert.equal(job.status, "submitted");
  assert.match(job.dateApplied, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(store.jobByUrl(url)?.id, job.id);
});

test("/jobs/submitted without company and role adds nothing", async () => {
  const url = "https://jobs.ashbyhq.com/newco/ffffffff-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const { job } = await (await post("/jobs/submitted", { url }, auth)).json();
  assert.equal(job, null);
  assert.equal(store.jobByUrl(url), undefined);
});

test("/answers/candidates files what the user typed under the question Claude grouped it with, and skips one-offs", async () => {
  const nda = "Agreements with a former employer two";
  const bound = "Bound by a non-compete two?";
  store.upsertAnswer({ key: questionKey(nda), question: nda, options: [], value: "No", status: "approved" });
  store.setGroup({ wording: questionKey(bound), key: questionKey(nda), question: bound, source: "claude", oneOff: false });
  store.setGroup({ wording: questionKey("Acme employee two?"), key: questionKey("Acme employee two?"), question: "Acme employee two?", source: "claude", oneOff: true });
  const r = await post(
    "/answers/candidates",
    {
      url: "https://x.test/job",
      entries: [
        { label: bound, options: [], value: "no" },
        { label: "Acme employee two?", options: [], value: "No" },
      ],
    },
    auth,
  );
  assert.deepEqual(await r.json(), { saved: 0 });
});

test("/answers shows grouped wordings and /answers/split makes one its own question again", async () => {
  const q = "Visa question three";
  const reworded = "Will you need a visa three?";
  store.upsertAnswer({ key: questionKey(q), question: q, options: [], value: "No", status: "approved" });
  store.upsertAnswer({ key: questionKey(q), question: reworded, options: [], value: "Nope", status: "candidate" });
  store.setGroup({ wording: questionKey(reworded), key: questionKey(q), question: reworded, source: "claude", oneOff: false });
  const { answers } = await (await post("/answers", {}, auth)).json();
  const approved = answers.find((a: any) => a.question === q && a.status === "approved");
  const candidate = answers.find((a: any) => a.question === reworded);
  assert.deepEqual(approved.alsoAsked, [{ wording: questionKey(reworded), question: reworded }]);
  assert.deepEqual(candidate.groupedWith, { wording: questionKey(reworded), question: q });
  assert.equal((await post("/answers/split", { wording: questionKey(reworded) }, auth)).status, 200);
  assert.equal(store.listAnswers("candidate").find((a) => a.question === reworded)!.key, questionKey(reworded));
  assert.equal(store.groupFor(questionKey(reworded))!.source, "nick");
});

test("/inbox/check says email checking isn't set up until the inbox address and key are", async () => {
  const res = await post("/inbox/check", {}, auth);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { configured: false, changes: [] });
});
