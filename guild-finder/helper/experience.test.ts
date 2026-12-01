import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { parseExperience, plainTex } from "./experience.ts";

const TEX = String.raw`\begin{rSection}{Skills} x \end{rSection}
\begin{rSection}{Experience}
    \begin{rSubsection}{Acme Analytics}{March 2021 -- Present}{Senior Software Engineer}{Remote}
        \begin{itemize}
        \item Built the reporting feature end-to-end (Python/Flask, React/TypeScript) on a team of 5.
        \item Far fewer OPENQUOTEis the app broken?'' reports --- cut 15\%.
        \end{itemize}
    \end{rSubsection}
    \begin{rSubsection}{Hooli}{June 2015 -- February 2018}{QA Engineer}{Austin, TX}
        \begin{itemize}
        \item Automated setup (C\#/React).
        \end{itemize}
    \end{rSubsection}
\end{rSection}`.replace("OPENQUOTE", "``");

test("parseExperience reads each job with dates, location and bullets as plain text", () => {
  assert.deepEqual(parseExperience(TEX), [
    {
      company: "Acme Analytics",
      title: "Senior Software Engineer",
      location: "Remote",
      start: { month: 3, year: 2021 },
      end: null,
      current: true,
      description: "• Built the reporting feature end-to-end (Python/Flask, React/TypeScript) on a team of 5.\n• Far fewer “is the app broken?” reports — cut 15%.",
    },
    {
      company: "Hooli",
      title: "QA Engineer",
      location: "Austin, TX",
      start: { month: 6, year: 2015 },
      end: { month: 2, year: 2018 },
      current: false,
      description: "• Automated setup (C#/React).",
    },
  ]);
});

test("plainTex drops simple commands and keeps their text", () => {
  assert.equal(plainTex(String.raw`\textbf{Owned} the queue~now`), "Owned the queue now");
});

// Your own resume (config resumeDir), when it's on this machine: every job parses cleanly.
const realResume = join(loadConfig().resumeDir, "main.tex");
test("the real resume parses into clean jobs", { skip: !existsSync(realResume) }, () => {
  const jobs = parseExperience(readFileSync(realResume, "utf8"));
  assert.ok(jobs.length > 0);
  assert.ok(jobs.every((j) => j.company && j.start && (j.end || j.current) && j.description.startsWith("• ")));
  assert.doesNotMatch(jobs.map((j) => j.description).join("\n"), /\\|``|\{|\}/);
});
