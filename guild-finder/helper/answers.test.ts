import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "./store.ts";
import { questionKey, fillFromAnswers, recordNeeded } from "./answers.ts";
import type { Field } from "./fill.ts";

const store = () => openStore(join(mkdtempSync(join(tmpdir(), "guild-finder-answers-")), "guild.db"));
const veteran: Field = { id: "q1", label: "Veteran Status *", type: "select", options: ["I am a veteran", "I am not a veteran", "Decline to self-identify"], required: false };

test("questionKey ignores case, asterisks, (required), punctuation and spacing", () => {
  const key = questionKey("Veteran Status *");
  assert.equal(questionKey("veteran status (required)"), key);
  assert.equal(questionKey("  Veteran   status: "), key);
});

test("an approved answer fills a select whose options include it", () => {
  const s = store();
  s.upsertAnswer({ key: questionKey(veteran.label), question: veteran.label, options: veteran.options!, value: "i am not a veteran", status: "approved" });
  const { filled, rest } = fillFromAnswers([veteran], s);
  assert.deepEqual(filled, [{ id: "q1", value: "I am not a veteran", source: "answer" }]);
  assert.deepEqual(rest, []);
});

test("an approved answer that isn't one of the options leaves the field for later steps", () => {
  const s = store();
  s.upsertAnswer({ key: questionKey(veteran.label), question: veteran.label, options: [], value: "Not a veteran", status: "approved" });
  const { filled, rest, theirs } = fillFromAnswers([veteran], s);
  assert.deepEqual(filled, []);
  assert.deepEqual(rest, [veteran]);
  // The user's answer goes along, so the Claude pass can pick the option that means the same.
  assert.deepEqual(theirs, { q1: "Not a veteran" });
});

test("candidate and denied answers are never used", () => {
  const s = store();
  const key = questionKey(veteran.label);
  s.upsertAnswer({ key, question: veteran.label, options: [], value: "I am a veteran", status: "candidate" });
  s.upsertAnswer({ key, question: veteran.label, options: [], value: "I am not a veteran", status: "denied" });
  assert.deepEqual(fillFromAnswers([veteran], s).filled, []);
});

test("a draft fills a textarea with source draft", () => {
  const s = store();
  const why: Field = { id: "q2", label: "Why do you want to work here?", type: "textarea", required: true };
  const { filled } = fillFromAnswers([why], s, { [questionKey(why.label)]: "Because of the mission." });
  assert.deepEqual(filled, [{ id: "q2", value: "Because of the mission.", source: "draft" }]);
});

test("recordNeeded logs required unfilled fields and unanswered demographic ones, once", () => {
  const s = store();
  const salary: Field = { id: "q3", label: "Desired salary", type: "text", required: true };
  const optional: Field = { id: "q4", label: "Anything else?", type: "textarea", required: false };
  const values = [
    { id: "q1", value: null, source: "skip" as const, note: "demographic question, skipped" },
    { id: "q3", value: null, source: "skip" as const },
    { id: "q4", value: null, source: "skip" as const },
  ];
  recordNeeded([veteran, salary, optional], values, s, null);
  recordNeeded([veteran, salary, optional], values, s, null);
  assert.deepEqual(
    s
      .listAnswers("needed")
      .map((a) => a.question)
      .sort(),
    ["Desired salary", "Veteran Status *"],
  );
});

test("a draft for a select is used only when it is one of the options", () => {
  const s = store();
  const office: Field = { id: "q5", label: "Preferred office", type: "select", options: ["Springfield", "Remote"], required: true };
  assert.deepEqual(fillFromAnswers([office], s, { [questionKey(office.label)]: "remote" }).filled, [{ id: "q5", value: "Remote", source: "draft" }]);
  assert.deepEqual(fillFromAnswers([office], s, { [questionKey(office.label)]: "Boston" }).rest, [office]);
});

test("questionKey gives differently worded versions of a common question one key", () => {
  const same = (key: string, ...labels: string[]) => labels.forEach((l) => assert.equal(questionKey(l), key, l));
  same("phone", "Phone", "Phone Number*", "Mobile phone number", "Cell Phone");
  same("location", "Location", "Location (City)", "Current location", "City");
  same("pronouns", "Pronouns", "Please indicate your pronouns and let us know how we should address you.");
  same("gender", "Gender", "How would you describe your gender identity? (mark all that apply)");
  same("race", "Race", "How would you describe your racial/ethnic background? (mark all that apply)", "Please identify your race");
  same("veteran status", "Veteran Status", "Are you a veteran or active member of the United States Armed Forces? (select one)", "VeteranStatus");
  same("disability status", "Do you have a disability or chronic condition (physical, visual) that substantially limits...? (select one)", "Disability Status");
  same("sexual orientation", "How would you describe your sexual orientation? (mark all that apply)");
  same("salary", "What is your targeted salary compensation based on this posting?", "Desired salary", "Salary expectations");
  same("visa sponsorship", "Will you now, or in the future, require any type of sponsorship for employment Visa Status (e.g. H-1B)?");
  same("work authorization", "Are you legally authorized to work in the United States?");
});

test("questionKey leaves questions that only share a word apart", () => {
  assert.notEqual(questionKey("Are you Hispanic/Latino?"), questionKey("Race"));
  assert.notEqual(questionKey("Are you currently a Straightline employee?"), questionKey("Have you previously been employed by Sage Care?"));
  assert.equal(questionKey("Why do you want to work here?"), "why do you want to work here");
});

test("an approved answer worded for another form comes back in theirs once the options are known", () => {
  const s = store();
  s.upsertAnswer({ key: "gender", question: "Gender", options: [], value: "Male", status: "approved" });
  const field: Field = {
    id: "4004525007",
    label: "How would you describe your gender identity? (mark all that apply)",
    type: "select",
    options: ["Man", "Non-binary", "Woman"],
    required: false,
  };
  const { filled, theirs } = fillFromAnswers([field], s);
  assert.deepEqual(filled, []);
  assert.deepEqual(theirs, { "4004525007": "Male" });
});

test("one question holds several approved answers and each field takes the one that fits", () => {
  const s = store();
  s.upsertAnswer({ key: "phone", question: "Phone", options: [], value: "555-010-0199", status: "approved" });
  const sms = "Yes - I consent to receiving SMS text messages";
  s.upsertAnswer({ key: "phone", question: "Phone", options: [sms, "No"], value: sms, status: "approved" });
  const text: Field = { id: "p1", label: "Phone *", type: "tel", required: true };
  const radio: Field = { id: "p2", label: "Phone", type: "radio", options: [sms, "No"], required: true };
  const other: Field = { id: "p3", label: "Phone", type: "radio", options: ["Call", "Text"], required: false };
  const { filled, theirs } = fillFromAnswers([text, radio, other], s);
  assert.deepEqual(
    filled.map((v) => [v.id, v.value]),
    [
      ["p1", "555-010-0199"],
      ["p2", sms],
    ],
  );
  assert.equal(theirs.p3, sms);
});

test("a typed answer is not offered to Claude for a text box, and a consent answer never fills one", () => {
  const s = store();
  const sms = "Yes - I consent";
  s.upsertAnswer({ key: "phone", question: "Phone", options: [sms, "No"], value: sms, status: "approved" });
  const text: Field = { id: "p1", label: "Phone", type: "tel", required: true };
  const { filled, rest, theirs } = fillFromAnswers([text], s);
  assert.deepEqual(filled, []);
  assert.equal(rest.length, 1);
  assert.equal(theirs.p1, undefined);
});
