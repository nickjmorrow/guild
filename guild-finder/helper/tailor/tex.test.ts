import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPlan, escapeTex, planFromTex } from "./tex.ts";

// A made-up resume in the layout the tailoring code expects (resume.cls rSection/rSubsection).
const BASE = String.raw`\documentclass{resume}
\begin{document}

\begin{rSection}{Experience}
    \begin{rSubsection}{Acme Analytics}{2021 -- 2025}{Senior Software Engineer}{Remote}
        \begin{itemize}
        \item Built the nightly billing export for 300 customers.
        \item Owned the dashboard editor end to end.
        \item Cut page load time by 40\% with a query cache.
        \end{itemize}
    \end{rSubsection}

    \begin{rSubsection}{Globex}{2018 -- 2021}{Software Engineer}{Remote}
        \begin{itemize}
        \item Led the design system used by 12 teams.
        \item Moved the admin app to React and TypeScript.
        \item Wrote the end-to-end test suite.
        \end{itemize}
    \end{rSubsection}

    \begin{rSubsection}{Hooli}{2015 -- 2018}{QA Engineer}{Austin, TX}
        \begin{itemize}
        \item Automated the regression suite in C\#.
        \end{itemize}
    \end{rSubsection}
\end{rSection}

\begin{rSection}{Skills}
\textbf{Languages:} TypeScript, SQL, C\#, Python
\\
\textbf{Technologies:} PostgreSQL, Node.js, React, Docker
\end{rSection}

\begin{rSection}{Portfolio}
{\bf Trailmap}
\vspace{-4pt}
\begin{itemize}
\item Route planner that splits saved places into day-sized walks.
\end{itemize}

{\bf Ledgerly}
\vspace{-4pt}
\begin{itemize}
\item Double-entry ledger service with balance checks in Postgres.
\end{itemize}

\end{rSection}

\end{document}
`;

test("escapeTex escapes specials", () => {
  assert.equal(escapeTex("C# & 20% $5_x"), "C\\# \\& 20\\% \\$5\\_x");
  assert.equal(escapeTex("{a}~^\\"), "\\{a\\}\\textasciitilde{}\\textasciicircum{}\\textbackslash{}");
});

test("escapeTex leaves already-escaped characters and --- alone", () => {
  assert.equal(escapeTex("up 30\\% in C\\# --- fast"), "up 30\\% in C\\# --- fast");
});

test("applyPlan with the unchanged plan is byte-identical", () => {
  const base = BASE;
  assert.equal(applyPlan(base, planFromTex(base)), base);
});

test("replacing one Acme Analytics bullet changes only that line", () => {
  const base = BASE;
  const plan = planFromTex(base);
  const zen = plan.roles.find((r) => r.company === "Acme Analytics")!;
  zen.bullets[0] = { text: "Shipped a $5 chat tool & 20% faster", source: zen.bullets[0].source };
  const out = applyPlan(base, plan).split("\n");
  const orig = base.split("\n");
  assert.equal(out.length, orig.length);
  const changed = out.map((l, i) => (l === orig[i] ? -1 : i)).filter((i) => i >= 0);
  assert.equal(changed.length, 1);
  assert.equal(out[changed[0]].trim(), "\\item Shipped a \\$5 chat tool \\& 20\\% faster");
  assert.match(out[changed[0]], /^\s+\\item /);
});

test("applyPlan keeps base bullets for roles missing from the plan", () => {
  const base = BASE;
  const plan = planFromTex(base);
  plan.roles = plan.roles.filter((r) => r.company !== "Globex");
  assert.equal(applyPlan(base, plan), base);
  const emptied = planFromTex(base);
  emptied.roles.find((r) => r.company === "Hooli")!.bullets = [];
  assert.equal(applyPlan(base, emptied), base);
});

test("applyPlan can drop bullets and rewrite skills", () => {
  const base = BASE;
  const plan = planFromTex(base);
  plan.roles.find((r) => r.company === "Acme Analytics")!.bullets.length = 2;
  plan.skills = { languages: ["Python", "C#"], technologies: ["Docker"] };
  const out = applyPlan(base, plan);
  assert.match(out, /\\textbf\{Languages:\} Python, C\\#\n/);
  assert.match(out, /\\textbf\{Technologies:\} Docker\n/);
  const zen = planFromTex(out).roles.find((r) => r.company === "Acme Analytics")!;
  assert.equal(zen.bullets.length, 2);
  assert.equal(planFromTex(out).roles.find((r) => r.company === "Globex")!.bullets.length, 3);
});

test("applyPlan writes Portfolio bullets in order and keeps base for missing slots", () => {
  const base = BASE;
  const plan = planFromTex(base);
  const pf = plan.roles.find((r) => r.company === "Portfolio")!;
  pf.bullets = [{ text: "New trailmap line", source: pf.bullets[0].source }];
  const out = applyPlan(base, plan);
  const outPf = planFromTex(out).roles.find((r) => r.company === "Portfolio")!;
  assert.equal(outPf.bullets[0].text, "New trailmap line");
  assert.equal(outPf.bullets[1].text, pf.bullets[0] && planFromTex(base).roles.find((r) => r.company === "Portfolio")!.bullets[1].text);
  assert.ok(out.includes("{\\bf Trailmap}") && out.includes("{\\bf Ledgerly}"));
  const o = out.split("\n"),
    b = base.split("\n");
  assert.equal(o.filter((l, i) => l !== b[i]).length, 1);
});
