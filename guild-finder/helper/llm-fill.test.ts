import { test } from "node:test";
import assert from "node:assert/strict";
import { llmFill } from "./llm-fill.ts";
import type { Ask } from "./claude.ts";
import type { Field, Profile } from "./fill.ts";
import example from "../profile.example/profile.json" with { type: "json" };

const profile = example as Profile;
const f = (id: string, label: string, over: Partial<Field> = {}): Field => ({ id, label, type: "text", required: false, ...over });

test("fills what Claude returns, nulls the rest, all marked llm", async () => {
  const calls: Parameters<Ask>[0][] = [];
  const ask: Ask = async (args) => {
    calls.push(args);
    return JSON.stringify({
      values: [
        { id: "a", value: "Yes", note: "" },
        { id: "b", value: "Maybe", note: "" },
        { id: "c", value: "x".repeat(50), note: "" },
        { id: "eeo", value: "Prefer not to say", note: "" },
      ],
    });
  };
  const fields = [
    f("a", "Are you open to hybrid?", { type: "radio", options: ["Yes", "No"] }),
    f("b", "Remote ok?", { type: "select", options: ["Yes", "No"] }),
    f("c", "Short note", { maxLength: 10 }),
    f("d", "Something unanswered"),
    f("eeo", "Gender identity"),
  ];
  const out = await llmFill(fields, profile, "ledger text", ask);
  assert.equal(calls[0].model, "claude-sonnet-5-5");
  assert.equal(calls[0].json, true);
  assert.deepEqual(
    out.map((v) => [v.id, v.value, v.source]),
    [
      ["a", "Yes", "llm"],
      ["b", null, "llm"],
      ["c", null, "llm"],
      ["d", null, "llm"],
      ["eeo", null, "skip"],
    ],
  );
  assert.ok(!calls[0].user.includes("Gender identity"));
});

test("no fields means no call", async () => {
  const ask: Ask = async () => {
    throw new Error("should not be called");
  };
  assert.deepEqual(await llmFill([], profile, "", ask), []);
});

test("a reply without a values array throws a clear error", async () => {
  const ask: Ask = async () => JSON.stringify({ values: "nope" });
  await assert.rejects(llmFill([f("a", "Anything")], profile, "", ask), /values is not an array/);
  const notJson: Ask = async () => "sorry";
  await assert.rejects(llmFill([f("a", "Anything")], profile, "", notJson), /invalid JSON for form fill/);
});

test("demographic-by-options, LGBTQ, consent and optionless selects never reach Claude", async () => {
  const calls: Parameters<Ask>[0][] = [];
  const ask: Ask = async (args) => {
    calls.push(args);
    return JSON.stringify({ values: [{ id: "ok", value: "Springfield", note: "" }] });
  };
  const fields = [
    f("race", "Which best describes you?", { type: "select", options: ["Hispanic or Latino", "White", "Asian"] }),
    f("lgbt", "Do you identify as LGBTQ+?", { type: "radio", options: ["Yes", "No"] }),
    f("terms", "I agree to the terms", { type: "checkbox" }),
    f("combo", "Office", { type: "select" }),
    f("ok", "Where are you based?"),
  ];
  const out = await llmFill(fields, profile, "", ask);
  assert.equal(calls.length, 1);
  for (const leaked of ["Which best describes you?", "Hispanic", "LGBTQ", "I agree", "Office"]) assert.ok(!calls[0].user.includes(leaked), leaked);
  assert.deepEqual(out, [
    { id: "race", value: null, source: "skip", note: "demographic question, skipped" },
    { id: "lgbt", value: null, source: "skip", note: "demographic question, skipped" },
    { id: "terms", value: null, source: "skip", note: "consent checkbox, tick it yourself" },
    { id: "combo", value: null, source: "llm", note: "dropdown, pick it by hand" },
    { id: "ok", value: "Springfield", source: "llm" },
  ]);
});

test("checkbox groups take ';'-separated option labels; a lone checkbox takes true/false", async () => {
  const calls: Parameters<Ask>[0][] = [];
  const ask: Ask = async (args) => {
    calls.push(args);
    return JSON.stringify({
      values: [
        { id: "group", value: "remote;hybrid", note: "" },
        { id: "bad", value: "Remote; Mars", note: "" },
        { id: "lone", value: "Yes", note: "" },
        { id: "lone2", value: "maybe", note: "" },
      ],
    });
  };
  const opts = ["Remote", "Hybrid", "Onsite"];
  const out = await llmFill(
    [
      f("group", "Work setups you'd accept", { type: "checkbox", options: opts }),
      f("bad", "Also setups", { type: "checkbox", options: opts }),
      f("lone", "Open to relocation?", { type: "checkbox" }),
      f("lone2", "Willing to travel?", { type: "checkbox" }),
    ],
    profile,
    "",
    ask,
  );
  assert.match(calls[0].system, /checkbox fields that have options, return the chosen option labels.*separated by ";"/);
  assert.match(calls[0].system, /checkbox without options gets "true" or "false"/);
  assert.deepEqual(
    out.map((v) => [v.id, v.value]),
    [
      ["group", "Remote; Hybrid"],
      ["bad", null],
      ["lone", "true"],
      ["lone2", null],
    ],
  );
});

test("a demographic field the user has answered elsewhere is asked, with his answer, and mapped to this form's option", async () => {
  const calls: Parameters<Ask>[0][] = [];
  const ask: Ask = async (args) => {
    calls.push(args);
    return JSON.stringify({ values: [{ id: "g", value: "Man", note: "" }] });
  };
  const gender = f("g", "How would you describe your gender identity?", { type: "checkbox", options: ["Man", "Woman", "I don't wish to answer"] });
  const out = await llmFill([gender], profile, "ledger", ask, { g: "Male" });
  assert.match(calls[0].user, /"candidate_answer": "Male"/);
  assert.match(calls[0].system, /candidate_answer/);
  assert.deepEqual(out, [{ id: "g", value: "Man", source: "llm" }]);
});

test("a demographic field with no answer from the user is still skipped without asking", async () => {
  let asked = false;
  const out = await llmFill([f("g", "Gender", { type: "select", options: ["Male", "Female"] })], profile, "ledger", async () => {
    asked = true;
    return JSON.stringify({ values: [] });
  });
  assert.equal(asked, false);
  assert.equal(out[0].source, "skip");
});
