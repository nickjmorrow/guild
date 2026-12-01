import { test } from "node:test";
import assert from "node:assert/strict";
import { ruleFill } from "./fill.ts";
import type { Field, Profile } from "./fill.ts";
import example from "../profile.example/profile.json" with { type: "json" };

const profile = example as Profile;
const f = (label: string, over: Partial<Field> = {}): Field => ({
  id: label,
  label,
  type: "text",
  required: false,
  ...over,
});
const one = (field: Field, p: Profile = profile) => ruleFill([field], p);

test("First Name* maps to firstName", () => {
  assert.equal(one(f("First Name*")).filled[0].value, profile.firstName);
});

test("Legal first name maps to firstName, Preferred first name to preferredName", () => {
  const p = { ...profile, firstName: "Legal", preferredName: "Pref" };
  assert.equal(one(f("Legal first name"), p).filled[0].value, "Legal");
  assert.equal(one(f("Preferred first name"), p).filled[0].value, "Pref");
});

test("LinkedIn Profile maps to linkedin", () => {
  const r = one(f("LinkedIn Profile", { type: "url" }));
  assert.equal(r.filled[0].value, profile.linkedin);
  assert.equal(r.filled[0].source, "rule");
});

test("sponsorship select gives No", () => {
  const r = one(f("Will you now or in the future require sponsorship?", { type: "radio", options: ["Yes", "No"] }));
  assert.equal(r.filled[0].value, "No");
});

test("sponsorship wins over authorization when label mentions both", () => {
  const r = one(f("Do you require sponsorship to be authorized to work?", { type: "radio", options: ["Yes", "No"] }));
  assert.equal(r.filled[0].value, "No");
});

test("work authorization maps to workAuthorized, prefix-matching options", () => {
  const r = one(f("Are you legally authorized to work in the United States?", { type: "select", options: ["yes, I am", "No"] }));
  assert.equal(r.filled[0].value, "yes, I am");
});

test("select with no matching option gives null with a note", () => {
  const r = one(f("Are you legally authorized to work in the United States?", { type: "select", options: ["Maybe", "Perhaps"] }));
  assert.equal(r.filled[0].value, null);
  assert.ok(r.filled[0].note);
});

test("EEO fields are skipped", () => {
  for (const l of ["Gender", "Race", "Veteran Status", "Disability status", "Preferred pronouns", "Are you Hispanic/Latino?"]) {
    const r = one(f(l, { type: "select", options: ["A", "B"] }));
    assert.equal(r.filled[0].source, "skip", l);
    assert.equal(r.filled[0].value, null, l);
  }
});

test("textarea and file fields are unmatched", () => {
  const a = f("Why Acme?", { type: "textarea" });
  const b = f("Resume", { type: "file" });
  const r = ruleFill([a, b], profile);
  assert.deepEqual(r.unmatched, [a, b]);
  assert.equal(r.filled.length, 0);
});

test("unknown label is unmatched", () => {
  const x = f("Favorite color");
  assert.deepEqual(one(x).unmatched, [x]);
});

test("null salary gives null with note", () => {
  for (const l of ["Desired salary", "Salary expectations"]) {
    const v = one(f(l), { ...profile, salary: null }).filled[0];
    assert.equal(v.value, null);
    assert.equal(v.note, "fill salary in profile.json");
  }
});

test("common real labels map to the right keys", () => {
  const p: Profile = {
    firstName: "F",
    lastName: "L",
    preferredName: "P",
    email: "e",
    phone: "ph",
    linkedin: "li",
    github: "gh",
    portfolio: "pf",
    city: "ci",
    state: "st",
    country: "co",
    workAuthorized: "Yes",
    needsSponsorship: "No",
    startDate: "sd",
    salary: "100",
    howHeard: "hh",
  };
  const cases: [string, string][] = [
    ["Phone number", "ph"],
    ["Current location", "ci"],
    ["City", "ci"],
    ["Website", "pf"],
    ["Personal website", "pf"],
    ["Portfolio URL", "pf"],
    ["GitHub URL", "gh"],
    ["When can you start?", "sd"],
    ["Desired salary", "100"],
    ["How did you hear about this job?", "hh"],
    ["Last name", "L"],
    ["Email address", "e"],
    ["State", "st"],
    ["Country", "co"],
  ];
  for (const [label, want] of cases) assert.equal(one(f(label), p).filled[0]?.value, want, label);
});

test("labels about other people or things are unmatched", () => {
  const labels = [
    "Emergency contact phone",
    "Reference phone number",
    "Referrer email",
    "Reference email",
    "Current employer country",
    "School country",
    "Are you willing to relocate to this state?",
    "Are you currently authorized to work for another employer",
    "Company website",
    "Website of your current employer",
    "Do you have a LinkedIn referral?",
    "Company LinkedIn page",
    "Previous employer start date",
    "Do you have a start-up background",
    "Total compensation at current job",
  ];
  for (const l of labels) {
    const r = one(f(l));
    assert.equal(r.filled.length, 0, l);
    assert.equal(r.unmatched.length, 1, l);
  }
});

test("name labels map to the full name; website variants with optional markers map", () => {
  for (const l of ["Name", "Full name*", "Legal name"]) {
    assert.equal(one(f(l)).filled[0].value, `${profile.firstName} ${profile.lastName}`, l);
  }
  for (const l of ["Website", "Personal Website (optional)", "Portfolio link*", "Personal site"]) {
    assert.equal(one(f(l)).filled[0]?.value, profile.portfolio, l);
  }
});

test("demographic questions are skipped by their options or by the wider label list", () => {
  const race = f("Which best describes you?", { type: "select", options: ["Hispanic or Latino", "White", "Black or African American", "Asian", "Two or more races"] });
  const radioRace = f("Please select one", { type: "radio", options: ["Asian", "Two or More Races", "Decline"] });
  for (const field of [
    race,
    radioRace,
    f("Do you identify as LGBTQ+?", { type: "radio", options: ["Yes", "No", "Prefer not to say"] }),
    f("Do you identify as transgender?", { type: "select", options: ["Yes", "No"] }),
    f("Military status", { type: "select", options: ["Not a protected veteran", "Decline"] }),
    f("Age range", { type: "select", options: ["18-29", "30-39"] }),
    f("Ethnic background"),
    f("Do you identify as queer?", { type: "checkbox" }),
  ]) {
    const r = one(field);
    assert.deepEqual(r.filled, [{ id: field.id, value: null, source: "skip", note: "demographic question, skipped" }], field.label);
    assert.equal(r.unmatched.length, 0, field.label);
  }
});

test("consent checkboxes are skipped for the user to tick", () => {
  for (const field of [
    f("I agree to the privacy policy", { type: "checkbox" }),
    f("I acknowledge that the information is accurate", { type: "checkbox" }),
    f("Please confirm", { type: "checkbox", options: ["I consent to data processing"] }),
    f("I accept", { type: "checkbox" }),
  ]) {
    const r = one(field);
    assert.equal(r.filled[0]?.source, "skip", field.label);
    assert.match(r.filled[0].note!, /tick it yourself/);
  }
  const plain = f("Open to relocation?", { type: "checkbox" });
  assert.deepEqual(one(plain).unmatched, [plain]);
});

test("a combobox select with no options says to pick it by hand", () => {
  const r = one(f("Country", { type: "select" }));
  assert.deepEqual(r.filled, [{ id: "Country", value: null, source: "rule", note: "dropdown, pick it by hand" }]);
  const withOptions = one(f("Country", { type: "select", options: ["Canada", "Mexico"] }));
  assert.match(withOptions.filled[0].note!, /no option matches/);
});

test("a yes/no question that only mentions a profile field goes on to answers and Claude", () => {
  const remote = f("Are you able to work remotely from a state within the United States?", { type: "radio", options: ["Yes", "No"] });
  assert.deepEqual(one(remote).unmatched, [remote]);
  const authorized = one(f("Are you legally authorized to work in the US?", { type: "radio", options: ["Yes", "No"] }));
  assert.equal(authorized.filled[0]?.source, "rule");
});

test("salary questions worded as a target or a requirement use the salary rule", () => {
  const profile = {
    firstName: "Jane",
    lastName: "Doe",
    preferredName: "Jane",
    email: "",
    phone: "",
    linkedin: "",
    github: "",
    portfolio: "",
    city: "",
    state: "",
    country: "",
    workAuthorized: "",
    needsSponsorship: "",
    startDate: "",
    salary: "$200,000",
    howHeard: "",
  };
  for (const label of ["What is your targeted salary compensation based on this posting?", "Salary requirements", "Desired salary"]) {
    const { filled } = ruleFill([{ id: "s", label, type: "text", required: true }], profile);
    assert.equal(filled[0]?.value, "$200,000", label);
  }
});

test("a secondary last name or a middle name isn't filled with his last name", () => {
  const profile = {
    firstName: "Jane",
    lastName: "Doe",
    preferredName: "",
    email: "",
    phone: "",
    linkedin: "",
    github: "",
    portfolio: "",
    city: "",
    state: "",
    country: "",
    workAuthorized: "",
    needsSponsorship: "",
    startDate: "",
    salary: "",
    howHeard: "",
  };
  for (const label of ["Secondary Last Name (optional):", "Middle Name (optional):", "Second surname"]) {
    const { filled, unmatched } = ruleFill([{ id: "x", label, type: "text", required: false }], profile);
    assert.deepEqual([filled.length, unmatched.length], [0, 1], label);
  }
  assert.equal(ruleFill([{ id: "x", label: "Last name", type: "text", required: true }], profile).filled[0].value, "Doe");
});
