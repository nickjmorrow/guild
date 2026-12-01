import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bytesToBase64,
  markBullets,
  fillRows,
  fillValues,
  resumeField,
  questionFields,
  counter,
  isStale,
  assertFresh,
  PageChanged,
  errorText,
  overLimitWarning,
  jdTooShort,
  jobInputs,
  applyDialogHint,
  resumeNote,
  APPLY_DIALOG_TEXT,
  PROFILE_RESUME_TEXT,
  jobBody,
  tailorBlocker,
  researchNote,
  MIN_JD_CHARS,
  NO_JD_TEXT,
} from "../panel/panel-logic.js";

const extDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

test("bytesToBase64 round-trips 1 MB of bytes", () => {
  const bytes = new Uint8Array(1024 * 1024);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >> 8)) & 0xff;
  const b64 = bytesToBase64(bytes);
  assert.equal(b64, Buffer.from(bytes).toString("base64"));
  const back = Buffer.from(b64, "base64");
  assert.equal(back.length, bytes.length);
  assert.ok(back.equals(Buffer.from(bytes)));
  assert.equal(bytesToBase64(new Uint8Array([])), "");
});

test("markBullets marks bullets that are not in the other list", () => {
  const before = ["Built A", "Led B", "Shipped C"];
  const after = ["Led B", "Built A for X", "Shipped C"];
  assert.deepEqual(markBullets(before, after), {
    before: [
      { text: "Built A", changed: true },
      { text: "Led B", changed: false },
      { text: "Shipped C", changed: false },
    ],
    after: [
      { text: "Led B", changed: false },
      { text: "Built A for X", changed: true },
      { text: "Shipped C", changed: false },
    ],
    changed: true,
  });
  assert.equal(markBullets(["a"], ["a"]).changed, false);
  assert.equal(markBullets(["a", "b"], ["b", "a"]).changed, true, "a reorder counts as a change");
  assert.equal(markBullets([], []).changed, false);
});

const fields = [
  { id: "first_name", label: "First name", type: "text", required: true },
  { id: "resume", label: "Resume/CV", type: "file", required: true },
  { id: "cover_letter", label: "Cover letter", type: "file", required: false },
  { id: "why", label: "Why us?", type: "textarea", maxLength: 500, required: false },
  { id: "visa", label: "Need sponsorship?", type: "select", options: ["Yes", "No"], required: true },
  { id: "pronouns", label: "Pronouns", type: "text", required: false },
  { id: "gender", label: "Gender", type: "select", required: false },
];

test("fillRows leaves out textarea and file fields and flags skip, null and left", () => {
  const values = [
    { id: "first_name", value: "Jane", source: "rule" },
    { id: "visa", value: "No", source: "llm" },
    { id: "pronouns", value: null, source: "llm" },
    { id: "gender", value: null, source: "skip", note: "Voluntary" },
    { id: "why", value: "should not show", source: "llm" },
  ];
  const rows = fillRows(fields, values, ["visa"]);
  assert.deepEqual(
    rows.map((r) => r.id),
    ["first_name", "visa", "pronouns", "gender"],
  );
  assert.deepEqual(
    rows.map((r) => r.flag),
    [null, "left", "empty", "skip"],
  );
  assert.equal(rows[1].flagText, "do this one yourself");
  assert.equal(rows[3].note, "Voluntary");
  assert.equal(rows[0].label, "First name");
  assert.equal(rows[0].value, "Jane");
  const missing = fillRows([fields[0]], []);
  assert.equal(missing[0].flag, "empty");
  assert.equal(missing[0].value, null);
});

test("fillValues never sends a null value or a textarea/file field", () => {
  const values = [
    { id: "first_name", value: "Jane", source: "rule" },
    { id: "pronouns", value: null, source: "llm" },
    { id: "why", value: "x", source: "llm" },
    { id: "resume", value: "x", source: "llm" },
    { id: "visa", value: "", source: "rule" },
    { id: "gender", value: "Decline", source: "skip" },
    { id: "pronouns", value: "he/him", source: "llm" },
  ];
  assert.deepEqual(
    fillValues(fields, values).map((v) => v.id),
    ["first_name", "pronouns"],
  );
});

test("resumeField finds the file field whose label or id says resume or CV", () => {
  assert.equal(resumeField(fields).id, "resume");
  assert.equal(resumeField([{ id: "x1", label: "Upload your CV", type: "file" }]).id, "x1");
  assert.equal(resumeField([{ id: "resume_text", label: "Resume", type: "textarea" }]), null);
  assert.equal(resumeField([{ id: "cover_letter", label: "Cover letter", type: "file" }]), null);
});

test("resumeField skips a 'Cover letter / CV' upload and prefers a label match over an id match", () => {
  const page = [
    { id: "cover_letter", label: "Cover letter / CV", type: "file" },
    { id: "resume", label: "Attachment", type: "file" },
    { id: "doc2", label: "Résumé", type: "file" },
  ];
  assert.equal(resumeField(page).id, "doc2", "label beats id");
  assert.equal(resumeField(page.slice(0, 2)).id, "resume", "id match when no label matches");
  assert.equal(resumeField([page[0]]), null, "never the cover letter");
  assert.equal(resumeField([{ id: "_systemfield_resume", label: "Upload", type: "file" }]).id, "_systemfield_resume");
  assert.equal(resumeField([{ id: "f", label: "Resumé", type: "file" }]).id, "f");
  assert.equal(resumeField([{ id: "f", label: "Upload CV (PDF)", type: "file" }]).id, "f");
  assert.equal(resumeField([{ id: "f", label: "Resumes received", type: "file" }]), null, "whole word only");
  assert.equal(resumeField([{ id: "cvv", label: "Card CVV", type: "file" }]), null, "cv is a whole word");
});

test("markBullets counts duplicates: a dropped copy of a repeated bullet is marked", () => {
  const m = markBullets(["Same", "Same", "Other"], ["Same", "Other"]);
  assert.deepEqual(
    m.before.map((b) => b.changed),
    [false, true, false],
  );
  assert.deepEqual(
    m.after.map((b) => b.changed),
    [false, false],
  );
  const m2 = markBullets(["X"], ["X", "X"]);
  assert.deepEqual(
    m2.after.map((b) => b.changed),
    [false, true],
  );
  assert.equal(m2.changed, true);
});

test("a result is stale once the tab was read again", () => {
  const state = { generation: 3 };
  const snap = { generation: 3, tabId: 7 };
  assert.equal(isStale(snap, state), false);
  assert.doesNotThrow(() => assertFresh(snap, state));
  state.generation = 4;
  assert.equal(isStale(snap, state), true);
  const err = (() => {
    try {
      assertFresh(snap, state);
    } catch (e) {
      return e;
    }
  })();
  assert.ok(err instanceof PageChanged);
  assert.equal(errorText(err), "Page changed, run it again.");
});

test("overLimitWarning warns only when over the limit", () => {
  assert.equal(overLimitWarning("hello", 5), "");
  assert.equal(overLimitWarning("hello", undefined), "");
  assert.equal(overLimitWarning("hello!!", 5), "Inserted, but it's 2 over the 5 limit. Trim it on the page.");
});

test("questionFields are the textareas, in page order", () => {
  assert.deepEqual(
    questionFields(fields).map((f) => f.id),
    ["why"],
  );
});

test("counter shows n / max and flags over the limit", () => {
  assert.deepEqual(counter("hello", 5), { text: "5 / 5", over: false });
  assert.deepEqual(counter("hello!", 5), { text: "6 / 5", over: true });
  assert.deepEqual(counter("hi", undefined), { text: "2", over: false });
});

test("panel files never use innerHTML/outerHTML/insertAdjacentHTML", () => {
  for (const f of fs.readdirSync(path.join(extDir, "panel"))) {
    const text = fs.readFileSync(path.join(extDir, "panel", f), "utf8");
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, f);
  }
});

test("manifest wires the background worker, the action and the side panel", () => {
  const m = JSON.parse(fs.readFileSync(path.join(extDir, "manifest.json"), "utf8"));
  assert.deepEqual(m.background, { service_worker: "background.js", type: "module" });
  assert.equal(typeof m.action.default_title, "string");
  assert.equal(m.side_panel.default_path, "panel/panel.html");
  for (const p of ["sidePanel", "activeTab", "scripting", "storage", "alarms"]) assert.ok(m.permissions.includes(p), p);
  for (const f of ["background.js", "panel/panel.html", "panel/panel.js", "panel/panel.css", "panel/api.js", "panel/panel-logic.js", "dev-reload.js"]) {
    assert.ok(fs.existsSync(path.join(extDir, f)), f);
  }
  const bg = fs.readFileSync(path.join(extDir, "background.js"), "utf8");
  assert.match(bg, /setPanelBehavior\(\{\s*openPanelOnActionClick:\s*true\s*\}\)/);
});

test("a JD under 200 characters opens an editable box pre-filled with what was found", () => {
  assert.equal(MIN_JD_CHARS, 200);
  assert.equal(jdTooShort(""), true);
  assert.equal(jdTooShort(undefined), true);
  assert.equal(jdTooShort("x".repeat(199)), true);
  assert.equal(jdTooShort("x".repeat(200)), false);
  assert.deepEqual(jobInputs({ jd: "Apply now", company: "Acme", role: "Eng" }), { company: "Acme", jd: "Apply now", showJd: true });
  assert.deepEqual(jobInputs({ jd: "x".repeat(500), company: "" }), { company: "", jd: "x".repeat(500), showJd: false });
  assert.deepEqual(jobInputs(null), { company: "", jd: "", showJd: true });
});

test("jobBody sends what the user typed in the panel over what the page gave", () => {
  const job = { jd: "Apply now", company: "Acme Inc", role: "Eng", url: "https://x.example/1" };
  assert.deepEqual(jobBody(job), { jd: "Apply now", company: "Acme Inc", role: "Eng", jobUrl: "https://x.example/1" });
  assert.deepEqual(jobBody(job, { jd: "  Pasted full JD.  ", company: " Acme " }), { jd: "Pasted full JD.", company: "Acme", role: "Eng", jobUrl: "https://x.example/1" });
  assert.equal(jobBody(job, { company: "" }).company, "");
  assert.deepEqual(jobBody(null), { jd: "", company: "", role: "", jobUrl: "" });
});

test("tailorBlocker tells the user to paste the JD instead of sending a request that 400s", () => {
  assert.equal(tailorBlocker({ jd: "", company: "Acme" }), NO_JD_TEXT);
  assert.equal(NO_JD_TEXT, "No job description found on this page; paste it here");
  assert.match(tailorBlocker({ jd: "JD", company: "" }), /Company box/);
  assert.equal(tailorBlocker({ jd: "JD", company: "Acme" }), "");
});

test("researchNote shows only when the helper found no company research", () => {
  assert.equal(researchNote("none"), "No company research found; answer uses the job description only");
  assert.equal(researchNote("ok"), "");
  assert.equal(researchNote(undefined), "");
});

test("panel.html has the company input and the job description textarea", () => {
  const html = fs.readFileSync(path.join(extDir, "panel", "panel.html"), "utf8");
  assert.match(html, /<input id="company-input"/);
  assert.match(html, /<textarea id="jd-input"/);
  const js = fs.readFileSync(path.join(extDir, "panel", "panel.js"), "utf8");
  assert.match(js, /jobBody\(snap\.job, snap\.edits\)/);
  assert.match(js, /researchNote\(companyContext\)/);
});

test("applyDialogHint asks for the Apply click only when the adapter says the dialog is closed", () => {
  assert.equal(APPLY_DIALOG_TEXT, "Click Apply on Wellfound to open the application, then Reload");
  assert.equal(applyDialogHint({ needsApplyDialog: true }, []), APPLY_DIALOG_TEXT);
  assert.equal(applyDialogHint({ needsApplyDialog: true }, [{ id: "a" }]), "");
  assert.equal(applyDialogHint({ needsApplyDialog: false }, []), "");
  assert.equal(applyDialogHint({}, []), "");
  assert.equal(applyDialogHint(null, []), "");
});

test("resumeNote: profile-resume sites say so, others warn when there is no upload field", () => {
  assert.equal(resumeNote({ resumeFromProfile: true }, []), PROFILE_RESUME_TEXT);
  assert.match(PROFILE_RESUME_TEXT, /Wellfound profile/);
  assert.equal(resumeNote({}, []), "No resume upload field found on this page.");
  assert.equal(resumeNote({}, [{ id: "r", type: "file", label: "Resume" }]), "");
  assert.equal(resumeNote(null, []), "");
});

test("autofillSummary says what auto-fill did and what it left", async () => {
  const { autofillSummary } = await import("../panel/panel-logic.js");
  assert.equal(
    autofillSummary({ filled: 5, attached: true, left: ["Desired salary", "Phone"] }),
    "Auto-filled 5 fields and attached your resume. Left for you: Desired salary, Phone.",
  );
  assert.equal(autofillSummary({ filled: 1, attached: false, left: [] }), "Auto-filled 1 field.");
  assert.equal(autofillSummary({ filled: 0, attached: false, left: [], error: "Helper is off" }), "Auto-fill didn't run: Helper is off.");
  assert.equal(autofillSummary({ filled: 0, attached: false, left: [] }), "Auto-fill found nothing to fill.");
  assert.equal(autofillSummary(undefined), "");
});
