import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLedger } from "../ledger.ts";
import { planFromTex } from "./tex.ts";
import { validatePlan } from "./validate.ts";
import type { TailorPlan } from "./types.ts";

// A made-up resume and facts ledger with the shapes the validator reads.
const BASE_TEX = String.raw`\begin{rSection}{Experience}
    \begin{rSubsection}{Acme Analytics}{2022 -- 2025}{Senior Software Engineer}{Remote}
        \begin{itemize}
        \item Rebuilt the report scheduler around a job queue.
        \item Owned the dashboard editor end to end.
        \end{itemize}
    \end{rSubsection}
    \begin{rSubsection}{Globex}{2019 -- 2022}{Software Engineer}{Remote}
        \begin{itemize}
        \item Sped up the search page by 30\%.
        \end{itemize}
    \end{rSubsection}
    \begin{rSubsection}{Initech}{2017 -- 2019}{Software Engineer}{Austin, TX}
        \begin{itemize}
        \item Moved the admin app to React.
        \end{itemize}
    \end{rSubsection}
    \begin{rSubsection}{Hooli}{2015 -- 2017}{QA Engineer}{Austin, TX}
        \begin{itemize}
        \item Automated the regression suite.
        \end{itemize}
    \end{rSubsection}
\end{rSection}
\begin{rSection}{Skills}
\textbf{Languages:} TypeScript, Python
\\
\textbf{Technologies:} React, PostgreSQL
\end{rSection}
\begin{rSection}{Portfolio}
{\bf Trailmap}
\begin{itemize}
\item Route planner that splits saved places into walks.
\end{itemize}
\end{rSection}
`;
const LEDGER = [
  "- ## Experience",
  "  - ### Acme Analytics — Senior Software Engineer (Remote, 2022 – 2025)",
  "    - Rebuilt the report scheduler around a job queue.",
  "    - Owned the dashboard editor end to end.",
  "  - ### Globex — Software Engineer (Remote)",
  "    - Sped up the search page by 30%.",
  "  - ### Initech — Software Engineer (Austin, TX)",
  "    - Moved the admin app to React.",
  "  - ### Hooli — QA Engineer (Austin, TX)",
  "    - Automated the regression suite.",
  "- ## Skills & tools",
  "  - TypeScript, Python, React, RTK Query, PostgreSQL",
  "- ## Portfolio projects",
  "  - Trailmap: route planner that splits saved places into walks.",
].join("\n");
const EXCLUDED = ["Rust"];

function setup() {
  const baseTex = BASE_TEX;
  const ledger = parseLedger(LEDGER);
  const base = planFromTex(baseTex);
  const run = (plan: TailorPlan) => validatePlan(plan, ledger, baseTex, EXCLUDED);
  const withBullet = (text: string, source: string, company = "Acme Analytics"): TailorPlan => ({
    roles: [{ company, bullets: [{ text, source }] }],
    skills: { languages: [], technologies: [] },
  });
  return { base, run, withBullet };
}

test("base bullets keep everything", () => {
  const { base, run } = setup();
  assert.ok(base.roles.length >= 5);
  const r = run(base);
  assert.deepEqual(r.rejected, []);
  assert.equal(r.plan.roles.length, base.roles.length);
});

test("invented number is rejected with the number in the reason", () => {
  const { run, withBullet } = setup();
  const src = "Rebuilt the report scheduler around a job queue";
  const r = run(withBullet("Rebuilt the report scheduler and cut latency 45%", src));
  assert.equal(r.rejected.length >= 1, true);
  assert.match(r.rejected[0].reason, /45%/);
  assert.equal(r.plan.roles.length, 0);
});

test("skill Rust is rejected, RTK Query accepted", () => {
  const { base, run } = setup();
  const plan: TailorPlan = { ...base, skills: { languages: ["Rust", "Python"], technologies: ["RTK Query"] } };
  const r = run(plan);
  assert.deepEqual(r.plan.skills, { languages: ["Python"], technologies: ["RTK Query"] });
  assert.equal(r.rejected.length, 1);
  assert.equal(r.rejected[0].item, "Rust");
});

test("invented source is rejected", () => {
  const { run, withBullet } = setup();
  const r = run(withBullet("Led a team of engineers", "led a team of 12"));
  assert.match(r.rejected[0].reason, /source/i);
});

test("company outside the base resume is rejected", () => {
  const { base, run } = setup();
  const plan: TailorPlan = {
    ...base,
    roles: [...base.roles, { company: "Umbrella Health", bullets: [{ text: "x", source: "x" }] }],
  };
  const r = run(plan);
  assert.ok(r.rejected.some((x) => x.item === "Umbrella Health"));
  assert.ok(!r.plan.roles.some((x) => x.company === "Umbrella Health"));
});

test("excluded term in a bullet is rejected (whole word)", () => {
  const { run, withBullet } = setup();
  const src = "Rebuilt the report scheduler around a job queue";
  const r = run(withBullet("Rebuilt the report scheduler with Rust", src));
  assert.match(r.rejected[0].reason, /Rust/);
});

test("more than 6 bullets per role are trimmed", () => {
  const { run } = setup();
  const src = "Rebuilt the report scheduler around a job queue";
  const bullets = Array.from({ length: 8 }, () => ({ text: "Rebuilt the report scheduler", source: src }));
  const r = run({ roles: [{ company: "Acme Analytics", bullets }], skills: { languages: [], technologies: [] } });
  assert.equal(r.plan.roles[0].bullets.length, 6);
  assert.equal(r.rejected.length, 2);
});

const ZSRC = "Rebuilt the report scheduler around a job queue";

test("number from a date elsewhere in the resume is rejected", () => {
  const { run, withBullet } = setup();
  const r = run(withBullet("Rebuilt the report scheduler, managed 2017 engineers", ZSRC));
  assert.match(r.rejected[0].reason, /2017/);
});

test("another role's number is rejected", () => {
  const { run, withBullet } = setup();
  const r = run(withBullet("Rebuilt the report scheduler, up 30%", ZSRC));
  assert.match(r.rejected[0].reason, /30%/);
});

test("spelled-out number is rejected, naming the word", () => {
  const { run, withBullet } = setup();
  const r = run(withBullet("Rebuilt the report scheduler to cut latency by forty-five percent", ZSRC));
  assert.match(r.rejected[0].reason, /forty|five|percent/);
});

test("year from the role's own ledger dates is rejected", () => {
  const { run, withBullet } = setup();
  const r = run(withBullet("Rebuilt the report scheduler, managed 2022 engineers", ZSRC));
  assert.match(r.rejected[0].reason, /2022/);
});
