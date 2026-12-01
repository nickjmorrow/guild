import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "./store.ts";
import { answerKey, fillFromAnswers, isOneOff, questionKey, recordNeeded } from "./answers.ts";
import { groupQuestions } from "./group.ts";
import { HAIKU } from "./claude.ts";
import type { Ask } from "./claude.ts";
import type { Field } from "./fill.ts";

const store = () => openStore(join(mkdtempSync(join(tmpdir(), "guild-finder-group-")), "guild.db"));
const NDA = "Have you signed any confidentiality, noncompetition, or non-solicitation agreements with your current or former employer?";
const BOUND = "Are you bound by a non-compete or non-solicit agreement?";
const RIGHTWAY = "Are you currently a Straightline employee?";

/** An ask that records what it was sent and answers with `matches`. */
function fakeAsk(matches: (wordings: string[]) => unknown[]) {
  const calls: { model: string; user: string }[] = [];
  const ask: Ask = async ({ model, user }) => {
    calls.push({ model, user });
    const fresh = JSON.parse(user.split("<new_questions>\n")[1].split("\n</new_questions>")[0]);
    return JSON.stringify({ matches: matches(fresh.map((q: { wording: string }) => q.wording)) });
  };
  return { ask, calls };
}

test("a reworded question joins the group the user already answered, and its answer fills it", async () => {
  const s = store();
  s.upsertAnswer({ key: questionKey(NDA), question: NDA, options: ["Yes", "No"], value: "No", status: "approved" });
  const { ask, calls } = fakeAsk((ws) => ws.map((w) => ({ wording: w, group: questionKey(NDA), oneOff: false })));
  const field: Field = { id: "q1", label: BOUND, type: "select", options: ["Yes", "No"], required: true };
  await groupQuestions([field], s, ask);
  assert.equal(calls[0].model, HAIKU);
  assert.match(calls[0].user, /non-solicitation agreements/, "the existing group is offered");
  assert.equal(answerKey(BOUND, s), questionKey(NDA));
  assert.deepEqual(fillFromAnswers([field], s).filled, [{ id: "q1", value: "No", source: "answer" }]);
});

test("each wording is judged once; answered wordings, free text and files are never sent", async () => {
  const s = store();
  s.upsertAnswer({ key: questionKey(NDA), question: NDA, options: [], value: "No", status: "approved" });
  const { ask, calls } = fakeAsk((ws) => ws.map((w) => ({ wording: w, group: null, oneOff: false })));
  const fields: Field[] = [
    { id: "a", label: NDA, type: "text", required: true },
    { id: "b", label: "Why do you want to work here?", type: "textarea", required: true },
    { id: "c", label: "Resume", type: "file", required: true },
    { id: "d", label: "Preferred start date", type: "text", required: false },
  ];
  await groupQuestions(fields, s, ask);
  await groupQuestions(fields, s, ask);
  assert.equal(calls.length, 1);
  assert.match(calls[0].user, /preferred start date/);
  assert.doesNotMatch(calls[0].user, /"wording": "why do you want/);
  assert.equal(answerKey("Preferred start date", s), questionKey("Preferred start date"));
});

test("a group Claude made up is ignored: the wording stands alone", async () => {
  const s = store();
  s.upsertAnswer({ key: questionKey(NDA), question: NDA, options: [], value: "No", status: "approved" });
  const { ask } = fakeAsk((ws) => ws.map((w) => ({ wording: w, group: "something else", oneOff: false })));
  await groupQuestions([{ label: BOUND }], s, ask);
  assert.equal(answerKey(BOUND, s), questionKey(BOUND));
});

test("a one-off question is kept out of the questions waiting on the user", async () => {
  const s = store();
  const { ask } = fakeAsk((ws) => ws.map((w) => ({ wording: w, group: null, oneOff: true })));
  const field: Field = { id: "r", label: RIGHTWAY, type: "select", options: ["Yes", "No"], required: true };
  await groupQuestions([field], s, ask);
  assert.equal(isOneOff(RIGHTWAY, s), true);
  recordNeeded([field], [{ id: "r", value: null, source: "skip" }], s, null);
  assert.equal(s.listAnswers("needed").length, 0);
});

test("a failed call keeps nothing, so the wording is judged next time", async () => {
  const s = store();
  await groupQuestions([{ label: BOUND }], s, async () => {
    throw new Error("rate limited");
  });
  assert.equal(s.groupFor(questionKey(BOUND)), undefined);
});

test("rekeying with groups moves answers saved under a reworded question into its group", () => {
  const s = store();
  s.upsertAnswer({ key: questionKey(BOUND), question: BOUND, options: [], value: "No", status: "candidate" });
  s.setGroup({ wording: questionKey(BOUND), key: questionKey(NDA), question: BOUND, source: "claude", oneOff: false });
  s.rekeyAnswers((q) => answerKey(q, s));
  assert.equal(s.listAnswers("candidate")[0].key, questionKey(NDA));
});
