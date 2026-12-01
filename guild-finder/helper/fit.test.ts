import { test } from "node:test";
import assert from "node:assert/strict";
import { assessFit } from "./fit.ts";
import type { Ask } from "./claude.ts";

const reply =
  (o: unknown): Ask =>
  async () =>
    JSON.stringify(o);

test("assessFit returns the score, reason and gaps Claude gives", async () => {
  const out = await assessFit("JD", "ledger", [], reply({ score: 78, reason: "React and LLM chat match; no Go", gaps: ["Go", "Kubernetes"] }));
  assert.deepEqual(out, { score: 78, reason: "React and LLM chat match; no Go", gaps: ["Go", "Kubernetes"] });
});

test("assessFit keeps the score between 0 and 100, whole, and drops duplicate or empty gaps", async () => {
  const out = await assessFit("JD", "ledger", [], reply({ score: 140.6, reason: "x", gaps: ["Go", " go ", "", "Kubernetes"] }));
  assert.equal(out.score, 100);
  assert.deepEqual(out.gaps, ["Go", "Kubernetes"]);
});

test("assessFit spells a gap the way it was spelled before, so its count rises", async () => {
  const out = await assessFit("JD", "ledger", ["Kubernetes"], reply({ score: 50, reason: "x", gaps: ["kubernetes"] }));
  assert.deepEqual(out.gaps, ["Kubernetes"]);
});

test("assessFit tells Claude the gap names already in use and passes the JD as data", async () => {
  let seen = { system: "", user: "" };
  await assessFit("Build care tools.", "ledger text", ["HIPAA"], async (a) => {
    seen = a;
    return JSON.stringify({ score: 1, reason: "x", gaps: [] });
  });
  assert.match(seen.user, /HIPAA/);
  assert.match(seen.user, /Build care tools\./);
  assert.match(seen.system, /never/i);
});

test("assessFit throws on a reply without a numeric score", async () => {
  await assert.rejects(assessFit("JD", "ledger", [], reply({ values: [] })), /fit/i);
});
