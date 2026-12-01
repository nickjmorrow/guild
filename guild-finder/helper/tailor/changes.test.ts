import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeChanges } from "./changes.ts";

const tex = (acme: string[], hooli: string[], languages: string, technologies: string) => String.raw`\begin{rSection}{Experience}
\begin{rSubsection}{Acme Analytics}{2021 -- 2025}{Senior Engineer}{Remote}
  \begin{itemize}
${acme.map((b) => `  \\item ${b}`).join("\n")}
  \end{itemize}
\end{rSubsection}
\begin{rSubsection}{Hooli}{2019 -- 2023}{Engineer}{Remote}
  \begin{itemize}
${hooli.map((b) => `  \\item ${b}`).join("\n")}
  \end{itemize}
\end{rSubsection}
\end{rSection}
\begin{rSection}{Skills}
\textbf{Languages:} ${languages}
\textbf{Technologies:} ${technologies}
\end{rSection}`;

const BASE = tex(["Built A.", "Built B.", "Built C."], ["Ran D.", "Ran E."], "TypeScript, Python, C#", "React, Postgres");

test("an unchanged resume has no changes", () => {
  assert.deepEqual(summarizeChanges(BASE, BASE), []);
});

test("rewritten, dropped and reordered bullets are summed up per role", () => {
  const tailored = tex(["Built C.", "Built A.", "Built B for health care."], ["Ran D."], "TypeScript, Python, C#", "React, Postgres");
  assert.deepEqual(summarizeChanges(BASE, tailored), ["Acme Analytics: rewrote 1 bullet, reordered", "Hooli: dropped 1 bullet"]);
  const both = tex(["Built C.", "Built A for health care."], ["Ran E.", "Ran D."], "TypeScript, Python, C#", "React, Postgres");
  assert.deepEqual(summarizeChanges(BASE, both), ["Acme Analytics: rewrote 1 bullet, dropped 1", "Hooli: reordered"]);
});

test("a bullet added from the ledger is counted as added", () => {
  const tailored = tex(["Built A.", "Built B.", "Built C.", "Built F from the ledger."], ["Ran D.", "Ran E."], "TypeScript, Python, C#", "React, Postgres");
  assert.deepEqual(summarizeChanges(BASE, tailored), ["Acme Analytics: added 1 bullet"]);
});

test("skills that were added, removed or moved are named", () => {
  const tailored = tex(["Built A.", "Built B.", "Built C."], ["Ran D.", "Ran E."], "Python, TypeScript", "React, Postgres, Docker");
  assert.deepEqual(summarizeChanges(BASE, tailored), ["Languages: removed C#; moved Python to the front", "Technologies: added Docker"]);
});

test("skill names are shown without TeX escapes", () => {
  const before = tex(["Built A."], ["Ran D."], "TypeScript, C\\# / .NET", "React");
  const after = tex(["Built A."], ["Ran D."], "C\\# / .NET, TypeScript, HTML \\& CSS", "React");
  assert.deepEqual(summarizeChanges(before, after), ["Languages: added HTML & CSS; moved C# / .NET to the front"]);
});
