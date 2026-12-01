import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = path.resolve(here, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, "manifest.base.json"), "utf8"));
const contentFiles = manifest.content_scripts[0].js;

// Load the classic content scripts in manifest order into a fresh context,
// the way Chrome runs them in a page's isolated world.
function load(globals = {}) {
  const ctx = vm.createContext({ ...globals });
  for (const f of contentFiles) {
    vm.runInContext(fs.readFileSync(path.join(extDir, f), "utf8"), ctx, { filename: f });
  }
  return ctx;
}

function fixture(name) {
  return parseHTML(fs.readFileSync(path.join(here, "fixtures", name), "utf8"));
}

const { ApplyHelper: AH } = load();

// Values made inside the vm context have that context's Object prototype.
const plain = (x) => JSON.parse(JSON.stringify(x));

// linkedom dispatches click() but has no activation behavior, so do what a
// browser does: a click ticks a radio (unticking its group) or flips a checkbox,
// then input and change fire.
function emulateActivation(document) {
  document.addEventListener(
    "click",
    (e) => {
      const t = e.target;
      if (t.tagName !== "INPUT") return;
      const type = t.getAttribute("type");
      if (type === "checkbox") t.checked = !t.checked;
      if (type === "radio") {
        for (const r of document.querySelectorAll("input[type=radio]")) {
          if (r.getAttribute("name") === t.getAttribute("name")) r.checked = false;
        }
        t.checked = true;
      }
      if (type === "checkbox" || type === "radio") {
        for (const name of ["input", "change"]) t.dispatchEvent(new document.defaultView.Event(name, { bubbles: true }));
      }
    },
    true,
  );
}

// Compare by identity; deepEqual on DOM nodes walks the whole tree.
function assertSameNodes(actual, expected, msg = "same nodes") {
  assert.equal(actual.length, expected.length, msg);
  actual.forEach((n, i) => assert.ok(n === expected[i], msg));
}

function clickLog(document) {
  const clicks = [];
  document.addEventListener("click", (e) => clicks.push(e.target));
  return clicks;
}

const leverPosting = "https://jobs.lever.co/northwindcare/11111111-8527-4c2c-bc15-855a56f68765";
const leverHtml = fs.readFileSync(path.join(here, "fixtures", "lever.html"), "utf8");
function fakeFetch(urls) {
  return async (url) => {
    urls.push(url);
    return { ok: true, text: async () => leverHtml };
  };
}

const sites = [
  {
    name: "greenhouse",
    url: "https://job-boards.greenhouse.io/gridco/jobs/1000000001",
    jobFixture: "greenhouse.html",
    formFixture: "greenhouse.html",
    company: "GridCo",
    role: "Senior Software Engineer",
    resumeId: "resume",
  },
  {
    name: "lever",
    url: "https://jobs.lever.co/northwindcare/11111111-8527-4c2c-bc15-855a56f68765/apply",
    jobFixture: "lever.html",
    formFixture: "lever-apply.html",
    company: "Northwind Care",
    role: "Senior Software Engineer, Backend",
    resumeId: "resume-upload-input",
  },
  {
    name: "ashby",
    url: "https://jobs.ashbyhq.com/brightpath/00000000-0000-4000-8000-000000000001/application",
    jobFixture: "ashby.html",
    formFixture: "ashby-application.html",
    company: "Brightpath",
    role: "Staff Software Engineer - Platform (Remote)",
    resumeId: "_systemfield_resume",
  },
];

const FIRST_NAME = /first name|full name|^name$|first and last name/i;

for (const site of sites) {
  const adapter = () => AH.adapters[site.name];

  test(`${site.name}: matches its own URLs and no one else's`, () => {
    assert.equal(adapter().matches(site.url), true);
    for (const other of sites.filter((s) => s !== site)) {
      assert.equal(adapter().matches(other.url), false, other.url);
    }
    assert.equal(adapter().matches("https://example.com/jobs/1"), false);
  });

  test(`${site.name}: readJob gives company, role and a real JD`, async () => {
    const { document } = fixture(site.jobFixture);
    const job = await adapter().readJob(document);
    assert.equal(job.company, site.company);
    assert.equal(job.role, site.role);
    assert.ok(job.jd.length > 200, `jd only ${job.jd.length} chars`);
    assert.match(job.url, /^https:\/\//);
  });

  test(`${site.name}: readFields finds name, email, resume file and every textarea`, () => {
    const { document } = fixture(site.formFixture);
    const fields = adapter().readFields(document);
    assert.ok(
      fields.some((f) => FIRST_NAME.test(f.label)),
      "first-name-like field",
    );
    assert.ok(
      fields.some((f) => /e-?mail/i.test(f.label) && (f.type === "email" || f.type === "text")),
      "email field",
    );
    const resume = fields.find((f) => f.type === "file" && /resume|cv/i.test(f.label));
    assert.ok(resume, "resume file field");
    assert.equal(resume.id, site.resumeId);
    for (const ta of document.querySelectorAll("textarea")) {
      if (/captcha/i.test(ta.getAttribute("name") || "")) continue;
      const id = ta.id || ta.getAttribute("name");
      const f = fields.find((x) => x.id === id);
      assert.ok(f && f.type === "textarea" && f.label, `textarea ${id}`);
    }
  });

  test(`${site.name}: field ids are unique and locate finds each one`, () => {
    const { document } = fixture(site.formFixture);
    const fields = adapter().readFields(document);
    const ids = fields.map((f) => f.id);
    assert.equal(new Set(ids).size, ids.length, "unique ids");
    for (const f of fields) {
      assert.ok(f.label, `label for ${f.id}`);
      assert.ok(adapter().locate(document, f.id), `locate ${f.id}`);
    }
  });
}

// None of the fixtures happens to have a free-text question, so pin each
// site's textarea markup with a small snippet in that site's structure.
test("greenhouse: textarea question with its label and limit", () => {
  const { document } = parseHTML(`<html><body><div class="field-wrapper">
    <label id="question_9-label" for="question_9">Why GridCo?<span aria-hidden="true">*</span></label>
    <textarea id="question_9" class="input input__multi-line" aria-required="true" maxlength="1000"></textarea>
  </div></body></html>`);
  const [f] = AH.adapters.greenhouse.readFields(document);
  assert.deepEqual(plain(f), { id: "question_9", label: "Why GridCo?", type: "textarea", required: true, maxLength: 1000 });
});

test("lever: additional-information and card textareas with labels", () => {
  const { document } = parseHTML(`<html><body><form id="application-form">
    <li class="application-question custom-question"><div><div class="application-label full-width text">
      <div class="text">What draws you here?<span class="required">✱</span></div></div>
      <div class="application-field"><textarea class="card-field-input" name="cards[abc][field0]" required></textarea></div></div></li>
    <li class="application-question"><label><div class="application-label">Additional information</div>
      <div class="application-field"><textarea name="comments"></textarea></div></label></li>
  </form></body></html>`);
  const fields = AH.adapters.lever.readFields(document);
  assert.deepEqual(plain(fields), [
    { id: "cards[abc][field0]", label: "What draws you here?", type: "textarea", required: true },
    { id: "comments", label: "Additional information", type: "textarea", required: false },
  ]);
});

test("ashby: long-text question with its label", () => {
  const { document } = parseHTML(`<html><body><div class="ashby-application-form-field-entry" data-field-path="q1">
    <label class="_heading_f7cvd_52 _required_f7cvd_91 ashby-application-form-question-title" for="q1">Tell us about a hard bug</label>
    <textarea name="q1" id="q1" class="ashby-application-form-input-text"></textarea></div></body></html>`);
  const [f] = AH.adapters.ashby.readFields(document);
  assert.deepEqual(plain(f), { id: "q1", label: "Tell us about a hard bug", type: "textarea", required: true });
});

test("greenhouse: custom comboboxes read as select, and setValue leaves them to chooseOption", () => {
  const { document } = fixture("greenhouse.html");
  const gh = AH.adapters.greenhouse;
  const f = gh.readFields(document).find((x) => x.id === "question_38720285002");
  assert.equal(f.type, "select");
  assert.match(f.label, /authorization to work/);
  assert.equal(f.required, true);
  assert.equal(AH.setValue(gh.locate(document, f.id), "Yes"), false);
});

test("lever: radio group uses the group name, and setValue clicks only the chosen radio", () => {
  const { document } = fixture("lever-apply.html");
  emulateActivation(document);
  const clicks = clickLog(document);
  const lever = AH.adapters.lever;
  const id = "cards[504c26a2-e8e7-4f9f-b911-aff944b150c3][field1]";
  const f = lever.readFields(document).find((x) => x.id === id);
  assert.equal(f.type, "radio");
  assert.deepEqual(plain(f.options), ["Yes", "No"]);
  assert.match(f.label, /sponsorship/);
  const el = lever.locate(document, id);
  const changes = [];
  document.addEventListener("change", (e) => changes.push(e.target.value));
  assert.equal(AH.setValue(el, "No"), true);
  const radios = [...document.querySelectorAll("input[type=radio]")].filter((r) => r.getAttribute("name") === id);
  assert.deepEqual(
    radios.map((r) => !!r.checked),
    [false, true],
  );
  assertSameNodes(clicks, [radios[1]]);
  assert.deepEqual(changes, ["No"]);
  assert.equal(AH.setValue(el, "No"), true, "already chosen");
  assertSameNodes(clicks, [radios[1]], "no second click");
  assert.equal(AH.setValue(el, "Maybe"), false);
});

test("lever: selects list option text; without fetch the apply page keeps the share description", async () => {
  const { document } = fixture("lever-apply.html");
  const lever = AH.adapters.lever;
  const vet = lever.readFields(document).find((x) => x.id === "eeo[veteran]");
  assert.equal(vet.type, "select");
  assert.ok(vet.options.includes("I am not a protected veteran"));
  const job = await lever.readJob(document);
  assert.equal(job.company, "Northwind Care");
  assert.ok(job.jd.length > 200 && job.jd.length < 1500);
});

test("lever: apply page fetches the posting page for the full JD", async () => {
  const urls = [];
  const lever = load({ fetch: fakeFetch(urls) }).ApplyHelper.adapters.lever;
  const job = await lever.readJob(fixture("lever-apply.html").document);
  assert.deepEqual(urls, [leverPosting]);
  assert.ok(job.jd.length > 1500, `jd ${job.jd.length}`);
  assert.match(job.jd, /Responsibilities:/);
  assert.equal(job.url, leverPosting + "/apply");
  assert.equal(job.role, "Senior Software Engineer, Backend");

  await lever.readJob(fixture("lever.html").document);
  assert.equal(urls.length, 1, "posting page doesn't fetch");
});

test("lever: a failed fetch keeps the share description", async () => {
  const lever = load({ fetch: async () => ({ ok: false, text: async () => "" }) }).ApplyHelper.adapters.lever;
  const job = await lever.readJob(fixture("lever-apply.html").document);
  assert.ok(job.jd.length > 200 && job.jd.length < 1500);
});

test("ashby: yes/no buttons read as radio", () => {
  const { document } = fixture("ashby-application.html");
  const ashby = AH.adapters.ashby;
  const id = "737d0304-24c0-4cf1-a00a-475e223d55d5";
  const f = ashby.readFields(document).find((x) => x.id === id);
  assert.equal(f.type, "radio");
  assert.deepEqual(plain(f.options), ["Yes", "No"]);
  assert.match(f.label, /eligible to work/);
});

/** The yes/no entry, its hidden checkbox, and counts of clicks on the box and on the buttons. */
function yesNoEntry(document) {
  emulateActivation(document);
  const entry = AH.adapters.ashby.locate(document, "737d0304-24c0-4cf1-a00a-475e223d55d5");
  const box = entry.querySelector("input[type=checkbox]");
  const clicks = { box: 0, buttons: 0 };
  box.addEventListener("click", () => clicks.box++);
  for (const b of entry.querySelectorAll("button")) b.addEventListener("click", () => clicks.buttons++);
  return { entry, box, clicks };
}

test("ashby: Yes is answered by checking the hidden checkbox, never by clicking a button", () => {
  const { document } = fixture("ashby-application.html");
  const { entry, box, clicks } = yesNoEntry(document);
  assert.equal(AH.setValue(entry, "Yes"), true);
  assert.equal(box.checked, true);
  assert.deepEqual(clicks, { box: 1, buttons: 0 });
});

test("ashby: No on an unanswered question checks then unchecks the box, which presses No", () => {
  const { document } = fixture("ashby-application.html");
  const { entry, box, clicks } = yesNoEntry(document);
  assert.equal(AH.setValue(entry, "No"), true);
  assert.equal(box.checked, false);
  assert.deepEqual(clicks, { box: 2, buttons: 0 });
});

test("ashby: No already pressed is left alone", () => {
  const { document } = fixture("ashby-application.html");
  const { entry, clicks } = yesNoEntry(document);
  entry.querySelector("button[data-option=no]").setAttribute("aria-pressed", "true");
  assert.equal(AH.setValue(entry, "No"), true);
  assert.deepEqual(clicks, { box: 0, buttons: 0 });
});

test("ashby: a yes/no question left for the user when the value isn't yes or no", () => {
  const { document } = fixture("ashby-application.html");
  const { entry, clicks } = yesNoEntry(document);
  assert.equal(AH.setValue(entry, "Maybe"), false);
  assert.equal(AH.setValue(entry, ""), false);
  assert.deepEqual(clicks, { box: 0, buttons: 0 });
});

test("ashby: comboboxes, checkbox groups and radio groups", () => {
  const { document } = fixture("ashby-application.html");
  emulateActivation(document);
  const clicks = clickLog(document);
  const ashby = AH.adapters.ashby;
  const fields = ashby.readFields(document);
  const state = fields.find((x) => x.label === "Current State of Residency");
  assert.equal(state.type, "select");
  assert.equal(AH.setValue(ashby.locate(document, state.id), "Illinois"), false);

  const pronouns = fields.find((x) => x.label === "Pronouns");
  assert.equal(pronouns.type, "checkbox");
  assert.equal(pronouns.id, "55dce14b-78ee-4459-b34a-e2b3f614a051");
  assert.ok(pronouns.options.includes("He/him/his"));
  assert.equal(AH.setValue(ashby.locate(document, pronouns.id), "He/him/his"), true);
  const boxes = [...ashby.locate(document, pronouns.id).querySelectorAll("input[type=checkbox]")];
  assert.deepEqual(
    boxes.map((b) => !!b.checked),
    [false, true, false, false, false],
  );
  assertSameNodes(clicks, [boxes[1]]);

  const brightpath = fields.find((x) => /employee or contractor at Brightpath/.test(x.label));
  assert.equal(brightpath.type, "radio");
  assert.equal(brightpath.id, "2b7eb56a-671c-4de5-a2e9-f8a3f6f14420_b31a38a2-20c5-40cc-ba7e-b4cd538088f7");
  assert.deepEqual(plain(brightpath.options), ["Yes", "No"]);

  assert.equal(AH.setValue(ashby.locate(document, brightpath.id), "No"), true);
  const brightpathRadios = [...document.querySelectorAll("input[type=radio]")].filter((r) => r.getAttribute("name") === brightpath.id);
  assert.deepEqual(
    brightpathRadios.map((r) => !!r.checked),
    [false, true],
  );
  assertSameNodes(clicks, [boxes[1], brightpathRadios[1]]);

  assert.ok(!fields.some((x) => /captcha/i.test(x.id)), "recaptcha textarea skipped");
  assert.equal(fields.filter((x) => x.type === "file").length, 1, "autofill uploader is not a field");
});

test("ashby: application page reads the JD from the page's app data", () => {
  const { document } = fixture("ashby-application.html");
  const s = document.createElement("script");
  const desc = "<p>We make software that helps teams plan their work.</p>".repeat(5);
  s.textContent = `window.__appData = ${JSON.stringify({ organization: { name: "Brightpath" }, posting: { title: "x", descriptionHtml: desc } })};`;
  document.body.appendChild(s);
  const job = AH.adapters.ashby.readJob(document);
  assert.equal(job.role, "Staff Software Engineer - Platform (Remote)");
  assert.equal(job.company, "Brightpath");
  assert.ok(job.jd.length > 200);
  assert.ok(!job.jd.includes("<p>"));
});

test("checkByClick clicks only radios and checkboxes, and only to change them", () => {
  const { document } = parseHTML(`<html><body>
    <input type="checkbox" id="c"><input type="radio" name="r" id="r">
    <button id="b">Apply</button><a id="a" href="#">Apply</a><input type="sub${""}mit" id="s">
  </body></html>`);
  emulateActivation(document);
  const clicks = clickLog(document);
  for (const id of ["b", "a", "s"]) assert.throws(() => AH.checkByClick(document.getElementById(id), true), /radio or checkbox/, id);
  const c = document.getElementById("c");
  assert.equal(AH.checkByClick(c, true), true);
  assert.equal(AH.checkByClick(c, true), true);
  assert.equal(AH.checkByClick(c, false), true);
  assert.equal(AH.checkByClick(document.getElementById("r"), true), true);
  assert.deepEqual(
    clicks.map((e) => e.id),
    ["c", "c", "r"],
  );
});

test("greenhouse: role, form and company come from the most specific match", async () => {
  const { document } = parseHTML(`<html><head><title>Job Application for Head of Data at Scale at Acme</title></head><body>
    <h1>Careers</h1><form id="search"><input id="q" aria-label="Search jobs"></form>
    <div class="job__title"><h1>Head of Data at Scale</h1></div>
    <form id="application-form"><input name="dup"><input name="dup" aria-label="Phone"><input id="first_name" aria-label="First Name"></form>
  </body></html>`);
  const gh = AH.adapters.greenhouse;
  const job = await gh.readJob(document);
  assert.equal(job.company, "Acme");
  assert.equal(job.role, "Head of Data at Scale");
  assert.deepEqual(plain(gh.readFields(document).map((f) => `${f.id}:${f.label}`)), ["dup:Phone", "first_name:First Name"]);
});

function spyOn(proto, prop) {
  const original = Object.getOwnPropertyDescriptor(proto, prop);
  const calls = [];
  Object.defineProperty(proto, prop, {
    ...original,
    set(v) {
      calls.push(v);
      original.set.call(this, v);
    },
  });
  return { calls, restore: () => Object.defineProperty(proto, prop, original) };
}

test("setValue uses the native prototype setter and fires bubbling input and change", () => {
  const win = parseHTML(`<html><body><input id="a"><textarea id="t"></textarea></body></html>`);
  const { document } = win;
  for (const [ctor, id] of [
    ["HTMLInputElement", "a"],
    ["HTMLTextAreaElement", "t"],
  ]) {
    const spy = spyOn(win[ctor].prototype, "value");
    const seen = [];
    const onInput = (e) => seen.push(`input:${e.target.id}`);
    const onChange = (e) => seen.push(`change:${e.target.id}`);
    document.body.addEventListener("input", onInput);
    document.body.addEventListener("change", onChange);
    try {
      assert.equal(AH.setValue(document.getElementById(id), "Jane"), true);
      assert.deepEqual(spy.calls, ["Jane"]);
      assert.deepEqual(seen, [`input:${id}`, `change:${id}`]);
      assert.equal(document.getElementById(id).value, "Jane");
    } finally {
      spy.restore();
      document.body.removeEventListener("input", onInput);
      document.body.removeEventListener("change", onChange);
    }
  }
});

test("attachFile puts the file on the input through DataTransfer and fires change", () => {
  const win = parseHTML(`<html><body><input type="file" id="resume"></body></html>`);
  class FakeFile {
    constructor(parts, name, opts) {
      Object.assign(this, { parts, name, type: opts.type });
    }
  }
  class FakeDataTransfer {
    constructor() {
      const list = [];
      this.items = { add: (f) => list.push(f) };
      this.files = list;
    }
  }
  win.File = FakeFile;
  win.DataTransfer = FakeDataTransfer;
  const input = win.document.getElementById("resume");
  let changed = 0;
  win.document.addEventListener("change", () => changed++);
  const bytes = new Uint8Array([37, 80, 68, 70]).buffer;
  assert.equal(AH.attachFile(input, bytes, "jane-doe-resume.pdf"), true);
  assert.equal(input.files.length, 1);
  assert.equal(input.files[0].name, "jane-doe-resume.pdf");
  assert.equal(input.files[0].type, "application/pdf");
  assert.equal(changed, 1);
});

test("index.js answers read, fill, insert and attach messages", async () => {
  const { document } = fixture("lever-apply.html");
  let listener;
  const urls = [];
  const ctx = load({
    document,
    fetch: fakeFetch(urls),
    location: { href: "https://jobs.lever.co/northwindcare/11111111-8527-4c2c-bc15-855a56f68765/apply" },
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  assert.ok(listener, "listener registered");
  const ask = (msg) =>
    new Promise((resolve) => {
      assert.equal(listener(msg, {}, resolve), true, "keeps the channel open for the async reply");
    });

  const read = await ask({ type: "read" });
  assert.equal(read.job.company, "Northwind Care");
  assert.ok(read.job.jd.length > 1500, "read awaits the Lever JD fetch");
  assert.ok(read.fields.some((f) => f.id === "email"));

  const fill = await ask({
    type: "fill",
    values: [
      { id: "email", value: "jane@example.com", source: "rule" },
      { id: "eeo[gender]", value: null, source: "skip" },
      { id: "nope", value: "x", source: "rule" },
    ],
  });
  assert.deepEqual(plain(fill), { filled: ["email"], left: ["nope"] });
  assert.equal(document.querySelector('[name="email"]').value, "jane@example.com");

  assert.deepEqual(plain(await ask({ type: "insert", fieldId: "org", text: "Acme Analytics" })), { ok: true });
  assert.equal(document.querySelector('[name="org"]').value, "Acme Analytics");

  const win = document.defaultView;
  win.File = class {
    constructor(parts, name) {
      Object.assign(this, { parts, name });
    }
  };
  win.DataTransfer = class {
    constructor() {
      const list = [];
      this.items = { add: (f) => list.push(f) };
      this.files = list;
    }
  };
  const res = await ask({ type: "attach", fieldId: "resume-upload-input", bytes: Buffer.from("%PDF").toString("base64"), name: "r.pdf" });
  assert.deepEqual(plain(res), { ok: true });
  const file = document.querySelector('[name="resume"]').files[0];
  assert.equal(file.name, "r.pdf");
  assert.deepEqual([...file.parts[0]], [37, 80, 68, 70]);
  for (const bytes of ["", [], {}, null, 42]) {
    const bad = await ask({ type: "attach", fieldId: "resume-upload-input", bytes, name: "r.pdf" });
    assert.match(bad.error, /bytes/, JSON.stringify(bytes));
  }
  assert.ok(ctx.ApplyHelper);
});

test("index.js on Ashby: clicks native radios and answers yes/no questions", async () => {
  const { document } = fixture("ashby-application.html");
  emulateActivation(document);
  let listener;
  load({
    document,
    location: { href: "https://jobs.ashbyhq.com/brightpath/00000000-0000-4000-8000-000000000001/application" },
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  const radio = "2b7eb56a-671c-4de5-a2e9-f8a3f6f14420_b31a38a2-20c5-40cc-ba7e-b4cd538088f7";
  const yesNo = "737d0304-24c0-4cf1-a00a-475e223d55d5";
  const out = await new Promise((resolve) =>
    listener(
      {
        type: "fill",
        values: [
          { id: "_systemfield_email", value: "jane@example.com", source: "rule" },
          { id: radio, value: "No", source: "rule" },
          { id: yesNo, value: "Yes", source: "rule" },
        ],
      },
      {},
      resolve,
    ),
  );
  assert.deepEqual(plain(out), { filled: ["_systemfield_email", radio, yesNo], left: [] });
});

/** Loads index.js on the Ashby fixture with timers kept for the test to run, and fills the email field. */
async function fillThenReset() {
  const { document, window } = fixture("ashby-application.html");
  const timers = [];
  let listener;
  load({
    document,
    Event: window.Event,
    location: { href: "https://jobs.ashbyhq.com/brightpath/00000000-0000-4000-8000-000000000001/application" },
    setTimeout: (fn) => timers.push(fn),
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  const values = [{ id: "_systemfield_email", value: "jane@example.com", source: "rule" }];
  await new Promise((resolve) => listener({ type: "fill", values }, {}, resolve));
  return { email: document.getElementById("_systemfield_email"), timers, window };
}

test("index.js writes a value again when the page resets it while still loading", async () => {
  const { email, timers } = await fillThenReset();
  email.value = ""; // the page's own render, not the user: no input event
  timers.forEach((fn) => fn());
  assert.equal(email.value, "jane@example.com");
});

test("index.js leaves a field the user cleared himself", async () => {
  const { email, timers, window } = await fillThenReset();
  email.value = "";
  email.dispatchEvent(new window.Event("input", { bubbles: true }));
  timers.forEach((fn) => fn());
  assert.equal(email.value, "");
});

test("index.js stays quiet on pages no adapter matches", () => {
  let listener;
  load({
    document: parseHTML("<html><body></body></html>").document,
    location: { href: "https://www.google.com/recaptcha/api2/anchor" },
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  assert.equal(listener, undefined);
});

// ---- Wellfound: a React modal over the search page; no file input ----------

const WF_URL = "https://wellfound.com/jobs?job_listing_slug=1234567-senior-software-engineer-django-ruby";
const WF_QUESTION = "What interests you about working for this company?";
const WF_ID = "form-input--customQuestionAnswers[369177][answer]";
const WF_NAME = "customQuestionAnswers[369177][answer]";

test("wellfound: matches job URLs, not the home page or other sites", () => {
  const wf = AH.adapters.wellfound;
  assert.equal(wf.matches(WF_URL), true);
  assert.equal(wf.matches("https://wellfound.com/jobs/1234567-senior-software-engineer-django-ruby"), true);
  assert.equal(wf.matches("https://wellfound.com/company/cadence-7/jobs/1234567-senior-software-engineer-django-ruby"), true);
  assert.equal(wf.matches("https://wellfound.com/"), false);
  assert.equal(wf.matches("https://wellfound.com/company/cadence-7"), false);
  assert.equal(wf.matches("https://notwellfound.com/jobs"), false);
  for (const other of sites) assert.equal(wf.matches(other.url), false, other.url);
  for (const site of sites) assert.equal(AH.adapters[site.name].matches(WF_URL), false, site.name);
});

test("wellfound: readJob reads company, role and the JD from the job modal", () => {
  for (const name of ["wellfound.html", "wellfound-job.html"]) {
    const { document } = fixture(name);
    const job = AH.adapters.wellfound.readJob(document);
    assert.equal(job.company, "Cadence Power", name);
    assert.equal(job.role, "Senior Software Engineer (Django + Ruby)", name);
    assert.ok(job.jd.length > 200, `jd only ${job.jd.length} chars`);
    assert.match(job.jd, /Django monolith/);
    assert.match(job.jd, /About the company/);
    assert.match(job.jd, /retail energy provider/);
  }
});

test("wellfound: company falls back to the application dialog's APPLY TO link", () => {
  const { document } = fixture("wellfound.html");
  document.querySelector("[data-test=JobListingCompanyHeader]").remove();
  assert.equal(AH.adapters.wellfound.readJob(document).company, "Cadence Power");
});

test("wellfound: readFields reads the wrapped textarea with its full label", () => {
  const { document } = fixture("wellfound.html");
  const wf = AH.adapters.wellfound;
  assert.deepEqual(plain(wf.readFields(document)), [{ id: WF_ID, label: WF_QUESTION, type: "textarea", required: false }]);
  assert.equal(wf.readJob(document).needsApplyDialog, false);
});

test("wellfound: with no application dialog, readFields is [] and the job says to open it", () => {
  const { document } = fixture("wellfound-job.html");
  const wf = AH.adapters.wellfound;
  assert.deepEqual(plain(wf.readFields(document)), []);
  assert.equal(wf.readJob(document).needsApplyDialog, true);
});

test("wellfound: reads only inside the application dialog", () => {
  const { document } = fixture("wellfound-job.html");
  document.body.insertAdjacentHTML("beforeend", '<label>Search jobs<input type="text" id="search" name="q"></label>');
  assert.deepEqual(plain(AH.adapters.wellfound.readFields(document)), []);
});

test("wellfound: a textarea and a text input both read, with distinct ids", () => {
  const { document } = fixture("wellfound-two-questions.html");
  const fields = plain(AH.adapters.wellfound.readFields(document));
  assert.deepEqual(fields, [
    { id: WF_ID, label: WF_QUESTION, type: "textarea", required: false },
    {
      id: "form-input--customQuestionAnswers[369178][answer]",
      label: "Link to something you built that you are proud of",
      type: "text",
      required: false,
    },
  ]);
});

test("wellfound: locate round-trips the bracketed id and the bare name", () => {
  const { document } = fixture("wellfound-two-questions.html");
  const wf = AH.adapters.wellfound;
  for (const f of wf.readFields(document)) {
    const el = wf.locate(document, f.id);
    assert.ok(el, f.id);
    assert.equal(el.id, f.id);
  }
  assert.equal(wf.locate(document, WF_NAME).id, WF_ID);
  assert.equal(wf.locate(document, "customQuestionAnswers[999][answer]"), null);
});

test("wellfound: setValue writes through the native setter and fires input and change", () => {
  const { document, window } = parseHTML(fs.readFileSync(path.join(here, "fixtures", "wellfound-two-questions.html"), "utf8"));
  const ctx = load({ HTMLTextAreaElement: window.HTMLTextAreaElement, HTMLInputElement: window.HTMLInputElement });
  const wf = ctx.ApplyHelper.adapters.wellfound;
  const ta = wf.locate(document, WF_ID);
  const events = [];
  for (const type of ["input", "change"]) ta.addEventListener(type, () => events.push(type));
  let via = 0;
  const proto = window.HTMLTextAreaElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  Object.defineProperty(proto, "value", {
    ...desc,
    set(v) {
      via++;
      desc.set.call(this, v);
    },
  });
  assert.equal(ctx.ApplyHelper.setValue(ta, "Clean energy and billing correctness."), true);
  assert.equal(via, 1, "native prototype setter used");
  assert.equal(ta.value, "Clean energy and billing correctness.");
  assert.deepEqual(events, ["input", "change"]);
  const input = wf.locate(document, "form-input--customQuestionAnswers[369178][answer]");
  assert.equal(ctx.ApplyHelper.setValue(input, "https://example.com/project"), true);
  assert.equal(input.value, "https://example.com/project");
});

test("wellfound: filling never touches a button", () => {
  const { document } = fixture("wellfound.html");
  const clicks = clickLog(document);
  let submitted = 0;
  document.addEventListener("submit", () => submitted++);
  const wf = AH.adapters.wellfound;
  for (const f of wf.readFields(document)) AH.setValue(wf.locate(document, f.id), "text");
  assert.equal(clicks.length, 0);
  assert.equal(submitted, 0);
});

test("wellfound: the content script answers a read message for the open dialog", async () => {
  const { document } = fixture("wellfound.html");
  let listener;
  load({
    document,
    location: { href: WF_URL, origin: "https://wellfound.com" },
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  const reply = await new Promise((resolve) => listener({ type: "read" }, null, resolve));
  assert.equal(reply.job.company, "Cadence Power");
  assert.equal(reply.fields.length, 1);
});

test("wellfound: the listener survives single-page navigation from a non-job page", async () => {
  const { document } = fixture("wellfound-job.html");
  const location = { href: "https://wellfound.com/", origin: "https://wellfound.com" };
  let listener;
  load({ document, location, chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } } });
  assert.ok(listener, "registered on wellfound.com");
  assert.equal(
    listener({ type: "read" }, null, () => assert.fail("must not reply")),
    false,
  );
  location.href = WF_URL;
  const after = await new Promise((resolve) => listener({ type: "read" }, null, resolve));
  assert.equal(after.job.company, "Cadence Power");
});

// A company careers page that renders Greenhouse's form natively; its URL is listed in config.local.json (extraJobSiteMatches).
test("greenhouse: a company careers page with the native form (gh_jid in the URL) is matched and named", () => {
  const gh = AH.adapters.greenhouse;
  assert.equal(gh.matches("https://careers.example.test/open-roles/job?gh_jid=1000000004#job-application"), true);
  assert.equal(gh.matches("https://careers.example.test/open-roles/"), false);
  const { document } = parseHTML(
    '<html><head><title>Join Our Team | Acme</title></head><body><h1>Senior Full Stack Engineer </h1><form id="application-form"><label for="first_name">First Name</label><input id="first_name" name="first_name" type="text" required></form></body></html>',
  );
  Object.defineProperty(document, "defaultView", { value: { location: { href: "https://careers.example.test/open-roles/job?gh_jid=1000000004" } } });
  assert.deepEqual(plain(gh.readFields(document).map((f) => f.label)), ["First Name"]);
  assert.equal(gh.readJob(document).company, "Acme");
});

test("workatastartup: the profile wizard's labels, legends and required asterisks become fields", () => {
  const wa = AH.adapters.workatastartup;
  assert.equal(wa.matches("https://www.workatastartup.com/application/personal"), true);
  assert.equal(wa.matches("https://www.workatastartup.com/"), false);
  const { document } = parseHTML(`<main><form>
    <label><span>Autofill with resume</span><input type="file"></label>
    <div><label for="_r_6_">First Name<span> *</span></label><input id="_r_6_" type="text" name="first_name"></div>
    <div><label for="_r_c_">LinkedIn Profile URL (Recommended)</label><input id="_r_c_" type="text" name="linkedin"></div>
    <fieldset><legend>What is your job search status?<span> *</span></legend><fieldset><div>
      <label><input type="radio" name="share" value="yes"><span><span>I'm actively looking for a job</span></span></label>
      <label><input type="radio" name="share" value="passive"><span><span>I'm open to new opportunities</span></span></label>
    </div></fieldset></fieldset></form></main>`);
  const fields = plain(wa.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required]),
    [
      ["_r_6_", "First Name", "text", true],
      ["_r_c_", "LinkedIn Profile URL", "text", false],
      ["share", "What is your job search status?", "radio", true],
    ],
  );
  assert.deepEqual(fields[2].options, ["I'm actively looking for a job", "I'm open to new opportunities"]);
});

test("gem: matches posting pages, not the board's job list or other sites", () => {
  const gem = AH.adapters.gem;
  assert.equal(gem.matches("https://jobs.gem.com/meridian-labs/am9icG9zdDpleGFtcGxlLWpvYg"), true);
  assert.equal(gem.matches("https://jobs.gem.com/meridian-labs"), false);
  assert.equal(gem.matches("https://gem.com/meridian-labs/x"), false);
  assert.equal(gem.origin, "https://jobs.gem.com");
});

test("gem: question spans become labels, required asterisks are read, radios group by question", () => {
  const { document } = fixture("gem.html");
  const fields = plain(AH.adapters.gem.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required]),
    [
      ["gem:First name", "First name", "text", true],
      ["gem:Last name", "Last name", "text", true],
      ["gem:Email", "Email", "text", true],
      ["gem:Location", "Location", "text", true],
      ["gem:Resume", "Resume", "file", true],
      ["gem:Were you referred for this position?", "Were you referred for this position?", "radio", true],
      ["gem:If you were referred, please share who referred you.", "If you were referred, please share who referred you.", "text", false],
      [
        "gem:If you require sponsorship, please specify the type of visa (e.g., H-1B, OPT, Skilled Worker, etc.)",
        "If you require sponsorship, please specify the type of visa (e.g., H-1B, OPT, Skilled Worker, etc.)",
        "textarea",
        false,
      ],
    ],
  );
  assert.deepEqual(fields[5].options, ["Yes", "No"]);
});

test("gem: locate finds the input, file input and radio group, and setValue fills them", () => {
  const { document } = fixture("gem.html");
  emulateActivation(document);
  const gem = AH.adapters.gem;
  const first = gem.locate(document, "gem:First name");
  assert.equal(AH.setValue(first, "Jane"), true);
  assert.equal(first.value, "Jane");
  assert.equal(AH.inputType(gem.locate(document, "gem:Resume")), "file");
  const referred = gem.locate(document, "gem:Were you referred for this position?");
  assert.equal(AH.setValue(referred, "No"), true);
  assert.equal(document.getElementById("cXVlc29wdDpwasY-Gp_SGCZneT2AEWl9").checked, true);
  assert.equal(AH.currentValue(referred), "No");
  assert.equal(gem.locate(document, "gem:Nope"), null);
});

test("gem: readJob reads the JobPosting JSON-LD", () => {
  const { document } = fixture("gem.html");
  const job = plain(AH.adapters.gem.readJob(document));
  assert.equal(job.company, "Meridian Labs");
  assert.equal(job.role, "Staff Software Engineer (Frontend / UI)");
  assert.equal(job.jd, "Company Overview\n\nMeridian Labs is the AI operating system for health.\n\nBuild UI");
});

const JAZZ = "https://hivecare.applytojob.com/apply/abcDEF1234/Senior-Full-Stack-Software-Engineer";

test("jazzhr: matches job pages on any company's subdomain, not the job list or other sites", () => {
  const jazz = AH.adapters.jazzhr;
  assert.equal(jazz.matches(JAZZ), true);
  assert.equal(jazz.matches("https://herodevsinc.applytojob.com/apply/FRjgxi7CSX/Senior-Software-Engineer-Runtimes"), true);
  assert.equal(jazz.matches("https://hivecare.applytojob.com/apply"), false);
  assert.equal(jazz.matches("https://hivecare.example.com/apply/abcDEF1234/Senior-Full-Stack-Software-Engineer"), false);
});

test("jazzhr: labels lose their asterisk, placeholders label the address parts, yes/no checkboxes read as one radio", () => {
  const { document } = fixture("jazzhr.html");
  const fields = plain(AH.adapters.jazzhr.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required]),
    [
      ["resumator-firstname-value", "First Name", "text", true],
      ["resumator-lastname-value", "Last Name", "text", true],
      ["resumator-email-value", "Email Address", "email", true],
      ["resumator-phone-value", "Phone", "tel", true],
      ["resumator-address-value", "Address", "text", false],
      ["resumator-city-value", "City", "text", false],
      ["resumator-state-value", "State/Province", "text", false],
      ["resumator-postal-value", "Postal", "text", false],
      ["resumator-resume-value", "Resume", "file", true],
      ["resumator-questionnaire-q3076695", "Are you a US Citizen or Permanent Resident? (Note - EAD does not qualify for this position)", "radio", true],
      ["resumator-questionnaire-q3076696", "Are you able to work remotely from a state within the United States?", "radio", true],
      ["resumator-questionnaire-q3076710", "From which state will you be working?", "select", true],
    ],
  );
  assert.deepEqual(fields[9].options, ["Yes", "No"]);
  const states = fields[11].options;
  assert.equal(states[0], "Alabama");
  assert.ok(states.includes("Illinois"));
});

test("jazzhr: locate and setValue fill text, a yes/no question and the state dropdown", () => {
  const { document } = fixture("jazzhr.html");
  emulateActivation(document);
  const jazz = AH.adapters.jazzhr;
  const first = jazz.locate(document, "resumator-firstname-value");
  assert.equal(AH.setValue(first, "Jane"), true);
  assert.equal(first.value, "Jane");
  assert.equal(AH.inputType(jazz.locate(document, "resumator-resume-value")), "file");
  const citizen = jazz.locate(document, "resumator-questionnaire-q3076695");
  assert.equal(AH.setValue(citizen, "Yes"), true);
  assert.equal(document.getElementById("resumator-checkbox-3076695-1").checked, true);
  assert.equal(!!document.getElementById("resumator-checkbox-3076695-2").checked, false);
  assert.equal(AH.currentValue(citizen), "Yes");
  const state = jazz.locate(document, "resumator-questionnaire-q3076710");
  assert.equal(AH.setValue(state, "Illinois"), true);
  assert.equal(AH.currentValue(state), "Illinois");
});

test("jazzhr: readJob reads the JobPosting JSON-LD", () => {
  const { document } = fixture("jazzhr.html");
  const job = plain(AH.adapters.jazzhr.readJob(document));
  assert.equal(job.company, "HiveCare");
  assert.equal(job.role, "Senior Full Stack Software Engineer");
  assert.equal(job.jd, "About Us\n\nHiveCare is transforming the way health systems coordinate and deliver care.");
});

const WORKABLE = "https://apply.workable.com/lumen-health-1/j/ABC1234567/apply/";

test("workable: matches apply pages on any account, not the overview page or other sites", () => {
  const wk = AH.adapters.workable;
  assert.equal(wk.matches(WORKABLE), true);
  assert.equal(wk.matches("https://apply.workable.com/openmodels/j/19A136F8E2/apply/"), true);
  assert.equal(wk.matches("https://apply.workable.com/lumen-health-1/j/ABC1234567/"), false);
  assert.equal(wk.matches("https://apply.workable.com/lumen-health-1/"), false);
  assert.equal(wk.matches("https://example.com/lumen-health-1/j/ABC1234567/apply/"), false);
});

test("workable: fields are keyed by data-ui, labelled by their label span, hidden address parts left out", () => {
  const { document } = fixture("workable.html");
  const fields = plain(AH.adapters.workable.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required]),
    [
      ["firstname", "First name", "text", true],
      ["lastname", "Last name", "text", true],
      ["email", "Email", "email", true],
      ["headline", "Headline", "text", false],
      ["phone", "Phone", "tel", false],
      ["address", "Address", "text", false],
      ["avatar", "Photo", "file", true],
      ["summary", "Summary", "textarea", false],
      ["resume", "Resume", "file", false],
      ["QA_9232192", "Desired Salary", "text", true],
      ["QA_12311000", "MUST HAVE: Please share a link to your portfolio. That tells us more than a resume does. Please NO Github links.", "text", true],
      ["QA_12311001", "Please provide your linkedin account:", "text", true],
      ["QA_12354669", "Please leave your GitHub link if you have one", "text", true],
      ["QA_12420684", "How did you find out about us?", "text", true],
    ],
  );
});

test("workable: yes/no questions read as radios and a dropdown as a select", () => {
  const { document } = fixture("workable-hf.html");
  const fields = plain(AH.adapters.workable.readFields(document));
  const byId = Object.fromEntries(fields.map((f) => [f.id, f]));
  assert.deepEqual(byId.CA_10628, { id: "CA_10628", label: "Are you eligible to work in the country you are applying?", type: "radio", options: ["YES", "NO"], required: false });
  assert.equal(byId.QA_11844065.required, true);
  assert.deepEqual([byId.CA_10627.label, byId.CA_10627.type], ["Notice period / availability", "select"]);
  assert.deepEqual([byId.resume.type, byId.resume.required], ["file", true]);
  assert.equal(new Set(fields.map((f) => f.id)).size, fields.length, "unique ids");
});

test("workable: locate finds each field; text fills, radios and the dropdown go to choose", async () => {
  const { document } = fixture("workable-hf.html");
  emulateActivation(document);
  const wk = AH.adapters.workable;
  for (const f of wk.readFields(document)) assert.ok(wk.locate(document, f.id), `locate ${f.id}`);
  assert.equal(AH.inputType(wk.locate(document, "resume")), "file");
  const phone = wk.locate(document, "phone");
  assert.equal(AH.setValue(phone, "3125550100"), true);
  assert.equal(phone.value, "3125550100");
  const eligible = wk.locate(document, "CA_10628");
  assert.equal(wk.isChoice(eligible), true);
  assert.equal(await wk.choose(eligible, "Yes"), true);
  assert.equal(AH.currentValue(eligible), "YES");
  assert.equal(await wk.choose(eligible, "maybe"), false);
  const notice = wk.locate(document, "CA_10627");
  assert.equal(notice.id, "input_CA_10627_input");
  assert.equal(wk.isChoice(notice), true);
});

test("workable: readJob takes role and company from the title, the description from the job API", async () => {
  const { document } = fixture("workable.html");
  const asked = [];
  const ctx = load({
    fetch: async (url) => {
      asked.push(url);
      return {
        ok: true,
        json: async () => ({
          title: "Senior Front-End Software Engineer (Remote)",
          description: "<p>Build telehealth.</p>",
          requirements: "<ul><li>React</li></ul>",
          benefits: "",
        }),
      };
    },
  });
  const job = plain(await ctx.ApplyHelper.adapters.workable.readJob(document));
  assert.deepEqual(asked, ["https://apply.workable.com/api/v2/accounts/lumen-health-1/jobs/ABC1234567"]);
  assert.equal(job.company, "Lumen Health");
  assert.equal(job.role, "Senior Front-End Software Engineer (Remote)");
  assert.match(job.jd, /Build telehealth\.\s+React/);
  const offline = plain(await AH.adapters.workable.readJob(document));
  assert.deepEqual([offline.company, offline.role], ["Lumen Health", "Senior Front-End Software Engineer (Remote)"]);
});

const WD_APPLY =
  "https://acmeins.wd1.myworkdayjobs.com/en-US/broadbean_external/job/Austin-(Main-St)%2C-TX/Senior-Software-Engineer--Casualty---Claims-Intelligence-_0012345/apply/autofillWithResume";

test("workday: matches apply pages on any tenant, not the posting page or other sites", () => {
  const wd = AH.adapters.workday;
  assert.equal(wd.matches(WD_APPLY), true);
  assert.equal(wd.matches("https://acme.wd5.myworkdayjobs.com/External/job/Remote/Engineer_R123/apply"), true);
  assert.equal(wd.matches("https://wd5.myworkdaysite.com/recruiting/acme/External/job/Remote/Engineer_R123/apply/applyManually"), true);
  assert.equal(wd.matches(WD_APPLY.replace("/apply/autofillWithResume", "")), false);
  assert.equal(wd.matches("https://acmeins.wd1.myworkdayjobs.com/en-US/broadbean_external"), false);
  assert.equal(wd.matches("https://example.com/job/x/apply"), false);
});

test("workday: the posting JSON URL drops the locale and the apply step", () => {
  assert.equal(
    AH.adapters.workday.postingJson(WD_APPLY),
    "https://acmeins.wd1.myworkdayjobs.com/wday/cxs/acmeins/broadbean_external/job/Austin-(Main-St)%2C-TX/Senior-Software-Engineer--Casualty---Claims-Intelligence-_0012345",
  );
});

// Autofill with Resume, as on Acme Insurance's page (2026-11-03), with a My Information step's controls after it.
const WD_FORM = `<div data-automation-id="applyFlowPage">
  <h2 data-automation-id="jobTitleHeading">Senior Software Engineer (Casualty / Claims Intelligence)</h2>
  <div data-automation-id="file-upload-drop-zone"><button type="button" id="input-4" data-automation-id="select-files">Select file</button>
    <input type="file" data-automation-id="file-upload-input-ref"></div>
  <div data-automation-id="formField-country"><label for="country--country">Country<abbr title="required">*</abbr></label>
    <button type="button" id="country--country" aria-haspopup="listbox" name="country">United States of America</button></div>
  <div data-automation-id="formField-legalName--firstName"><label for="name--legalName--firstName">First Name<abbr title="required">*</abbr></label>
    <input type="text" id="name--legalName--firstName"></div>
  <fieldset data-automation-id="formField-candidateIsPreviousWorker"><legend><label>Have you previously worked for Acme Insurance?<abbr title="required">*</abbr></label></legend>
    <input type="radio" id="r1" name="candidateIsPreviousWorker" value="true"><label for="r1">Yes</label>
    <input type="radio" id="r2" name="candidateIsPreviousWorker" value="false"><label for="r2">No</label></fieldset>
  <button type="submit" data-automation-id="pageFooterNextButton">Continue</button>
</div>`;

test("workday: the resume upload, dropdown buttons, text fields and radio legends read in page order", () => {
  const wd = AH.adapters.workday;
  const { document } = parseHTML(`<html><body>${WD_FORM}</body></html>`);
  const fields = plain(wd.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required]),
    [
      ["workday-resume", "Resume", "file", false],
      ["country--country", "Country", "select", true],
      ["name--legalName--firstName", "First Name", "text", true],
      ["candidateIsPreviousWorker", "Have you previously worked for Acme Insurance?", "radio", true],
    ],
  );
  assert.deepEqual(fields[3].options, ["Yes", "No"]);
  assert.equal(wd.locate(document, "workday-resume").getAttribute("data-automation-id"), "file-upload-input-ref");
  // A dropdown is left for the user: writing one would take clicks on the page's buttons.
  assert.equal(AH.setValue(wd.locate(document, "country--country"), "United States of America"), false);
});

test("workday: an upload that already lists a file is done, so the resume is never attached again", () => {
  const wd = AH.adapters.workday;
  const { document } = parseHTML(`<html><body><div data-automation-id="applyFlowPage"><div data-automation-id="resumeUpload">
    <div data-automation-id="file-upload-item"><div data-automation-id="file-upload-item-name">jane-doe-resume.pdf</div></div>
    <input type="file" data-automation-id="file-upload-input-ref"></div></div></body></html>`);
  assert.deepEqual(plain(wd.readFields(document)), []);
  assert.equal(wd.locate(document, "workday-resume"), null);
});

test("workday: multiselect search boxes are skipped, and a dropdown already showing a choice isn't required", () => {
  const wd = AH.adapters.workday;
  const { document } = parseHTML(`<html><body><div data-automation-id="applyFlowPage">
    <div data-automation-id="formField-source"><label for="source--source">How Did You Hear About Us?<abbr title="required">*</abbr></label>
      <div data-automation-id="multiSelectContainer"><div data-automation-id="multiselectInputContainer"><div>
        <input type="text" id="source--source" placeholder="Search" aria-required="true" data-uxi-widget-type="selectinput"></div></div></div></div>
    <div data-automation-id="formField-countryRegion"><label for="address--countryRegion">State<abbr title="required">*</abbr></label>
      <button type="button" id="address--countryRegion" aria-haspopup="listbox" value="d8bb292ed9fe44">Illinois</button></div>
    <div data-automation-id="formField-phoneType"><label for="phoneNumber--phoneType">Phone Device Type<abbr title="required">*</abbr></label>
      <button type="button" id="phoneNumber--phoneType" aria-haspopup="listbox" value="">Select One</button></div>
  </div></body></html>`);
  assert.deepEqual(
    plain(wd.readFields(document)).map((f) => [f.id, f.required]),
    [
      ["address--countryRegion", false],
      ["phoneNumber--phoneType", true],
    ],
  );
});

/** A My Experience step with one entry Workday parsed from the resume, whose Add button makes another entry. */
function workdayExperience() {
  const { document, window } = parseHTML(`<html><body><div data-automation-id="applyFlowPage">
    <div role="group" aria-labelledby="Work-Experience-section"><h3 id="Work-Experience-section">Work Experience</h3>
      <div id="entries"></div><button type="button" data-automation-id="add-button">Add Another</button></div>
    <button type="submit" data-automation-id="pageFooterNextButton">Save and Continue</button></div></body></html>`);
  let n = 10;
  const entry = (company) => {
    const p = `workExperience-${n++}`;
    const div = document.createElement("div");
    div.innerHTML = `<label for="${p}--jobTitle">Job Title*</label><input type="text" id="${p}--jobTitle">
      <label for="${p}--companyName">Company*</label><input type="text" id="${p}--companyName" value="${company}">
      <input type="text" id="${p}--location"><input type="checkbox" id="${p}--currentlyWorkHere">
      <input type="text" role="spinbutton" id="${p}--startDate-dateSectionMonth-input"><input type="text" role="spinbutton" id="${p}--startDate-dateSectionYear-input">
      <input type="text" role="spinbutton" id="${p}--endDate-dateSectionMonth-input"><input type="text" role="spinbutton" id="${p}--endDate-dateSectionYear-input">
      <textarea id="${p}--roleDescription"></textarea>`;
    document.getElementById("entries").appendChild(div);
    return p;
  };
  entry("Globex");
  let submits = 0;
  document.querySelector('[data-automation-id="add-button"]').addEventListener("click", () => setTimeout(() => entry(""), 10));
  document.querySelector('[type="submit"]').addEventListener("click", () => submits++);
  return { document, window, submits: () => submits };
}

const WD_JOBS = [
  {
    company: "Acme Analytics",
    title: "Senior Software Engineer",
    location: "Remote",
    start: { month: 7, year: 2021 },
    end: { month: 8, year: 2025 },
    current: false,
    description: "\u2022 Built APIs",
  },
  {
    company: "Globex",
    title: "Senior Software Engineer",
    location: "Remote",
    start: { month: 3, year: 2019 },
    end: { month: 6, year: 2021 },
    current: false,
    description: "\u2022 Built reports",
  },
];

test("workday: work experience fills the parsed entry by company and adds one for the missing job", async () => {
  const wd = load({ setTimeout }).ApplyHelper.adapters.workday;
  const { document, submits } = workdayExperience();
  assert.equal(wd.hasExperience(document), true);
  assert.deepEqual(plain(wd.readFields(document)), [], "entry controls never go through the fill plan");
  const out = plain(await wd.fillExperience(document, WD_JOBS));
  assert.equal(out.added, 1);
  const v = (id) => document.getElementById(id).value;
  assert.equal(v("workExperience-10--companyName"), "Globex");
  assert.equal(v("workExperience-10--jobTitle"), "Senior Software Engineer");
  assert.equal(v("workExperience-10--startDate-dateSectionMonth-input"), "03");
  assert.equal(v("workExperience-10--endDate-dateSectionYear-input"), "2021");
  assert.equal(v("workExperience-10--roleDescription"), "\u2022 Built reports");
  assert.equal(v("workExperience-11--companyName"), "Acme Analytics");
  assert.equal(v("workExperience-11--startDate-dateSectionYear-input"), "2021");
  assert.equal(submits(), 0, "Save and Continue is never pressed");
});

test("workday: a second pass adds nothing and keeps what's there", async () => {
  const wd = load({ setTimeout }).ApplyHelper.adapters.workday;
  const { document } = workdayExperience();
  await wd.fillExperience(document, WD_JOBS);
  document.getElementById("workExperience-11--jobTitle").value = "Staff Engineer";
  assert.deepEqual(plain(await wd.fillExperience(document, WD_JOBS)), { added: 0, filled: 0 });
  assert.equal(document.getElementById("workExperience-11--jobTitle").value, "Staff Engineer");
});

test("workday: readJob takes company and JD from Workday's posting JSON", async () => {
  const { document } = parseHTML(`<html><body>${WD_FORM}</body></html>`);
  const { DOMParser } = document.defaultView;
  Object.defineProperty(document, "defaultView", { value: { DOMParser, location: { href: WD_APPLY } } });
  const asked = [];
  const ctx = load({
    fetch: async (url) => {
      asked.push(url);
      return {
        ok: true,
        json: async () => ({
          jobPostingInfo: { title: "Senior Software Engineer", jobDescription: "<p>Build claims AI.</p><ul><li>TypeScript</li></ul>" },
          hiringOrganization: { name: "40 Acme Insurance Solutions Inc." },
        }),
      };
    },
  });
  const job = plain(await ctx.ApplyHelper.adapters.workday.readJob(document));
  assert.equal(asked.length, 1);
  assert.match(asked[0], /\/wday\/cxs\/acmeins\/broadbean_external\/job\//);
  assert.deepEqual(job, {
    company: "Acme Insurance Solutions Inc.",
    role: "Senior Software Engineer (Casualty / Claims Intelligence)",
    jd: "Build claims AI.\n\nTypeScript",
    url: WD_APPLY,
  });
});

const ICIMS_APPLY = "https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/candidate?in_iframe=1";

test("icims: matches the application iframe, not the branded top page", () => {
  const ic = AH.adapters.icims;
  assert.equal(ic.matches(ICIMS_APPLY), true);
  assert.equal(ic.matches("https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/login?in_iframe=1"), true);
  assert.equal(ic.matches("https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/candidate?from=login"), false);
  assert.equal(ic.matches("https://example.com/jobs/1/x/candidate?in_iframe=1"), false);
});

test("icims: labels, legends and required asterisks become fields; the captcha is skipped", () => {
  const ic = AH.adapters.icims;
  const { document } = parseHTML(`<html><body><form id="cp_form">
    <label for="email">Email *</label><input type="email" id="email" name="css_loginName">
    <label for="PersonProfileFields.FirstName">First Name *</label><input type="text" id="PersonProfileFields.FirstName" name="PersonProfileFields.FirstName">
    <label for="sel">Are you authorized to work in the US?</label><select id="sel" name="sel"><option value="">--</option><option value="1">Yes</option><option value="0">No</option></select>
    <fieldset><legend>Will you need sponsorship?</legend><input type="radio" id="r1" name="spons" value="Y"><label for="r1">Yes</label><input type="radio" id="r2" name="spons" value="N"><label for="r2">No</label></fieldset>
    <div id="gdpr_container" style="display: none;"><input type="checkbox" id="accept_gdpr" name="accept_gdpr"><label for="accept_gdpr">I accept</label></div>
    <textarea id="h-captcha-response-1" name="h-captcha-response"></textarea></form></body></html>`);
  const fields = plain(ic.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required]),
    [
      ["email", "Email", "email", true],
      ["PersonProfileFields.FirstName", "First Name", "text", true],
      ["sel", "Are you authorized to work in the US?", "select", false],
      ["spons", "Will you need sponsorship?", "radio", false],
    ],
  );
  assert.deepEqual(fields[2].options, ["Yes", "No"]);
});

test("icims: readJob fetches the posting page for role and JD", async () => {
  const { document } = parseHTML(`<html><body><form id="cp_form"></form></body></html>`);
  const { DOMParser } = document.defaultView;
  Object.defineProperty(document, "defaultView", { value: { DOMParser, location: { href: ICIMS_APPLY } } });
  const asked = [];
  const ctx = load({
    fetch: async (url) => {
      asked.push(url);
      return {
        ok: true,
        text: async () => `<html><body><h1 class="iCIMS_Header">Senior AI Full Stack Engineer</h1><div class="iCIMS_JobContent"><p>Build agents.</p></div></body></html>`,
      };
    },
  });
  const job = plain(await ctx.ApplyHelper.adapters.icims.readJob(document));
  assert.deepEqual(asked, ["https://careers-acmelabs.icims.com/jobs/1234/senior-ai-full-stack-engineer/job?in_iframe=1"]);
  assert.deepEqual(job, { company: "acmelabs", role: "Senior AI Full Stack Engineer", jd: "Build agents.", url: ICIMS_APPLY });
});

test("manifest: content scripts run in all frames, including the Greenhouse embed", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.side_panel.default_path, "panel/panel.html");
  for (const p of ["sidePanel", "activeTab", "scripting"]) assert.ok(manifest.permissions.includes(p), p);
  const hosts = [
    "https://boards.greenhouse.io/*",
    "https://job-boards.greenhouse.io/*",
    "https://jobs.lever.co/*",
    "https://jobs.ashbyhq.com/*",
    "https://wellfound.com/*",
    "https://apply.jobadder.com/*",
    "https://www.workatastartup.com/*",
    "https://*.myworkdayjobs.com/*",
    "https://*.myworkdaysite.com/*",
    "https://*.icims.com/*",
    "https://jobs.gem.com/*",
    "https://jobs.smartrecruiters.com/oneclick-ui/*",
    "https://*.applytojob.com/*",
    "https://apply.workable.com/*",
  ];
  for (const h of [...hosts, "http://127.0.0.1:4317/*"]) assert.ok(manifest.host_permissions.includes(h), h);
  assert.equal(manifest.content_scripts.length, 1);
  const cs = manifest.content_scripts[0];
  assert.equal(cs.all_frames, true);
  assert.deepEqual([...cs.matches].sort(), [...hosts].sort());
  const glob = (p) => new RegExp("^" + p.replace(/[.?+^$()[\]{}|\\/]/g, "\\$&").replace(/\*/g, ".*") + "$");
  const embed = "https://job-boards.greenhouse.io/embed/job_app?for=gridco&token=1000000001";
  assert.ok(
    cs.matches.some((m) => glob(m).test(embed)),
    "embed URL is matched",
  );
  assert.equal(AH.adapters.greenhouse.matches(embed), true);
  assert.deepEqual(cs.js, [
    "content/common.js",
    "content/greenhouse.js",
    "content/lever.js",
    "content/ashby.js",
    "content/wellfound.js",
    "content/jobadder.js",
    "content/workatastartup.js",
    "content/workday.js",
    "content/icims.js",
    "content/gem.js",
    "content/smartrecruiters.js",
    "content/jazzhr.js",
    "content/workable.js",
    "content/index.js",
  ]);
  for (const f of cs.js) assert.ok(fs.existsSync(path.join(extDir, f)), f);
});

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
}

test("nothing under extension/ submits a form; the only clicks are in checkByClick, on dropdown options and on Workday's Add", () => {
  // Built from pieces so this file doesn't match itself.
  const submit = new RegExp(["sub", "mit\\("].join("") + "|" + ["request", "Submit"].join(""));
  const click = new RegExp("\\.cl" + "ick\\(", "g");
  const found = [];
  for (const file of walk(extDir)) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(extDir, file);
    assert.doesNotMatch(text, submit, rel);
    if (file.endsWith(".js")) for (const m of text.matchAll(click)) found.push({ rel, at: m.index, text });
  }
  // Workday's Add button, which makes an empty Work Experience entry, is the one other click.
  const add = found.filter((f) => f.rel === path.join("content", "workday.js"));
  assert.equal(add.length, 1, "one click in workday.js");
  const wtext = add[0].text;
  const start = wtext.indexOf("function pressAdd(");
  assert.ok(start >= 0 && start < add[0].at && add[0].at < wtext.indexOf("\n  }\n", start), "inside pressAdd");
  found.splice(found.indexOf(add[0]), 1);
  // SmartRecruiters' spl-select option and dropdown suggestion, each an option the page listed, and a screening
  // question's spl-radio (role="radio", no native input inside).
  const sr = found.filter((f) => f.rel === path.join("content", "smartrecruiters.js"));
  assert.equal(sr.length, 3, "three clicks in smartrecruiters.js");
  const before = sr.map((f) => f.text.slice(f.at - 6, f.at + 8));
  assert.deepEqual(before, [["option.cl", "ick()"].join(""), [" radio.cl", "ick()"].join(""), ["option.cl", "ick()"].join("")]);
  const radioStart = sr[1].text.indexOf("async function chooseRadio(");
  assert.ok(radioStart >= 0 && radioStart < sr[1].at && sr[1].at < sr[1].text.indexOf("\n  }\n", radioStart), "inside chooseRadio");
  for (const f of sr) found.splice(found.indexOf(f), 1);
  // Workable's dropdown option, one its listbox showed.
  const wk = found.filter((f) => f.rel === path.join("content", "workable.js"));
  assert.deepEqual(
    wk.map((f) => f.text.slice(f.at - 6, f.at + 8)),
    [["option.cl", "ick()"].join("")],
  );
  const dropdownStart = wk[0].text.indexOf("async function chooseDropdown(");
  assert.ok(dropdownStart >= 0 && dropdownStart < wk[0].at && wk[0].at < wk[0].text.indexOf("\n  }\n", dropdownStart), "inside chooseDropdown");
  found.splice(found.indexOf(wk[0]), 1);
  assert.equal(found.length, 2, found.map((f) => f.rel).join(", "));
  for (const f of found) assert.equal(f.rel, path.join("content", "common.js"));
  const inside = (name, at) => {
    const text = found[0].text;
    const start = text.indexOf(`function ${name}(`);
    return start >= 0 && start < at && at < text.indexOf("\n  }\n", start);
  };
  assert.ok(inside("checkByClick", found[0].at), "first click inside checkByClick");
  assert.ok(inside("chooseOption", found[1].at), "second click inside chooseOption");
  // ...and it clicks only an option the page listed for that dropdown.
  assert.equal(found[1].text.slice(found[1].at - 6, found[1].at + 8), ["option.cl", "ick()"].join(""));
});

test("wellfound: a non-job frame stays silent while the job frame answers", async () => {
  const chrome = (set) => ({ runtime: { onMessage: { addListener: (fn) => set(fn) } } });
  let homeFrame, jobFrame;
  load({ document: fixture("wellfound-job.html").document, location: { href: "https://wellfound.com/", origin: "https://wellfound.com" }, chrome: chrome((f) => (homeFrame = f)) });
  load({ document: fixture("wellfound-job.html").document, location: { href: WF_URL, origin: "https://wellfound.com" }, chrome: chrome((f) => (jobFrame = f)) });
  let replies = 0;
  assert.equal(
    homeFrame({ type: "read" }, null, () => replies++),
    false,
  );
  const reply = await new Promise((resolve) => assert.equal(jobFrame({ type: "read" }, null, resolve), true));
  assert.equal(replies, 0);
  assert.equal(reply.job.company, "Cadence Power");
});

test("wellfound: fill, insert and attach refuse once the page moved to another job", async () => {
  const { document } = fixture("wellfound.html");
  const location = { href: WF_URL, origin: "https://wellfound.com" };
  let listener;
  load({ document, location, chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } } });
  const send = (msg) => new Promise((resolve) => listener(msg, null, resolve));
  const { job } = await send({ type: "read" });
  const ta = document.getElementById(WF_ID);
  const ok = await send({ type: "fill", url: WF_URL, values: [{ id: WF_ID, value: "A" }] });
  assert.deepEqual(plain(ok.filled), [WF_ID]);
  assert.equal(ta.value, "A");
  location.href = "https://wellfound.com/jobs?job_listing_slug=111-other-job";
  for (const msg of [
    { type: "fill", url: WF_URL, values: [{ id: WF_ID, value: "B" }] },
    { type: "insert", url: WF_URL, fieldId: WF_ID, text: "B" },
    { type: "attach", url: WF_URL, fieldId: WF_ID, bytes: [1], name: "r.pdf" },
  ]) {
    assert.deepEqual(plain(await send(msg)), { error: "Page changed, press Reload" }, msg.type);
  }
  assert.equal(ta.value, "A");
  assert.equal(typeof job.url, "string");
});

test("wellfound: JD joins every section up to the next heading; the last open dialog wins", () => {
  const { document } = fixture("wellfound.html");
  const h2 = [...document.querySelectorAll("h2")].find((h) => h.textContent === "About the job");
  h2.nextElementSibling.insertAdjacentHTML("afterend", "<div><p>Second block: benefits and pay range details.</p></div>");
  const jd = AH.adapters.wellfound.readJob(document).jd;
  assert.match(jd, /Django monolith/);
  assert.match(jd, /Second block: benefits/);
  assert.ok(jd.indexOf("Second block") < jd.indexOf("About the company"));
  // A stale hidden dialog in front of the live one is ignored.
  const live = document.querySelector("[data-test=JobApplication-Modal]");
  const stale = live.parentElement.cloneNode(true);
  stale.setAttribute("aria-hidden", "true");
  stale.querySelector("textarea").remove();
  live.parentElement.parentElement.insertBefore(stale, live.parentElement);
  assert.equal(AH.adapters.wellfound.readFields(document).length, 1);
});

test("jobadder: matches only apply.jobadder.com, role from the h1, no company or JD on the page", async () => {
  const jobadder = AH.adapters.jobadder;
  assert.equal(jobadder.matches("https://apply.jobadder.com/eu2/9901/900001/exampletoken0000000000000000"), true);
  assert.equal(jobadder.matches("https://example.com/eu2/9901"), false);
  const job = await jobadder.readJob(fixture("jobadder.html").document);
  assert.equal(job.role, "Senior Full Stack Engineer");
  assert.equal(job.company, "");
  assert.equal(job.jd, "");
});

test("jobadder: fields get their labels, screening questions read as textareas, and fill works", () => {
  const { document } = fixture("jobadder.html");
  emulateActivation(document);
  const jobadder = AH.adapters.jobadder;
  const fields = jobadder.readFields(document);
  const by = (id) => fields.find((f) => f.id === id);
  assert.equal(by("CandidateFirstName").label, "First name");
  assert.equal(by("CandidateLastName").label, "Last name");
  assert.equal(by("CandidateEmail").label, "Email");
  assert.equal(by("CandidatePhone_FormattedNumber").label, "Phone");
  assert.equal(by("CandidateMobile_FormattedNumber").label, "Mobile");
  assert.equal(by("CandidateMobile_FormattedNumber").required, true);
  assert.equal(by("CandidateResume").type, "file");
  assert.match(by("CandidateResume").label, /resume/i);
  assert.equal(by("CandidateCoverLetter").type, "file");
  const q = by("JobAdScreeningQuestion_1");
  assert.equal(q.type, "textarea");
  assert.match(q.label, /^Describe a consumer-facing flow/);
  assert.equal(fields.filter((f) => f.type === "textarea" && /^JobAdScreeningQuestion_/.test(f.id)).length, 5);
  assert.deepEqual(plain(by("coverNoteType").options), ["Attach", "Write now"]);
  assert.equal(by("coverNoteType").label, "Cover note");
  const ids = fields.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, "unique ids");
  for (const f of fields) assert.ok(jobadder.locate(document, f.id), `locate ${f.id}`);
  assert.equal(AH.setValue(jobadder.locate(document, q.id), "Signup flow"), true);
  assert.equal(document.getElementById(q.id).value, "Signup flow");
  assert.equal(AH.setValue(jobadder.locate(document, "CandidateEmail"), "a@b.co"), true);
});

// ---- auto-fill: announce fields, respect the user's edits, mark, capture submits ----

const LEVER_URL = "https://jobs.lever.co/northwindcare/11111111-8527-4c2c-bc15-855a56f68765/apply";

/** Loads the content scripts on the Lever form with a recording chrome.runtime; returns the page and what it sent. */
function autoPage(clock = { now: Date.now() }) {
  const { document } = fixture("lever-apply.html");
  const sent = [];
  let listener;
  const win = document.defaultView;
  const location = { href: LEVER_URL };
  const FakeDate = { now: () => clock.now };
  load({
    document,
    location,
    Date: FakeDate,
    atob: (b) => Buffer.from(b, "base64").toString("binary"),
    MutationObserver: win.MutationObserver,
    setTimeout,
    clearTimeout,
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => (listener = fn) },
        sendMessage: (m) => {
          sent.push(plain(m));
          return Promise.resolve();
        },
      },
    },
  });
  // An unknown message gets no reply; give up after a second so a missing handler fails instead of hanging.
  const ask = (msg) =>
    new Promise((resolve) => {
      setTimeout(() => resolve({ error: "no reply" }), 1000);
      if (!listener(msg, {}, resolve)) resolve({ error: "not handled" });
    });
  return { document, sent, ask, win, location, clock };
}
const settle = () => new Promise((r) => setTimeout(r, 700));
const pageReady = (sent) => sent.filter((m) => m.type === "page-ready");

test("auto-fill: announces the form once, then only fields that appear later", async () => {
  const { document, sent } = autoPage();
  await settle();
  assert.equal(pageReady(sent).length, 1);
  assert.equal(pageReady(sent)[0].fields.length, 24);
  assert.equal(pageReady(sent)[0].job.url, LEVER_URL);
  const form = document.querySelector("form");
  form.insertAdjacentHTML("beforeend", '<div class="application-question"><label for="late">Late question</label><input id="late" name="late" type="text"></div>');
  await settle();
  assert.equal(pageReady(sent).length, 2);
  assert.deepEqual(
    pageReady(sent)[1].fields.map((f) => f.id),
    ["late"],
  );
});

test("auto-fill: a fill never overwrites a field the user typed in", async () => {
  const { document, ask, win } = autoPage();
  await settle();
  const email = document.querySelector('[name="email"]');
  email.value = "typed@example.com";
  email.dispatchEvent(new win.Event("input", { bubbles: true }));
  const out = await ask({
    type: "fill",
    url: LEVER_URL,
    values: [
      { id: "email", value: "auto@example.com", source: "rule" },
      { id: "phone", value: "555", source: "rule" },
    ],
  });
  assert.equal(email.value, "typed@example.com");
  assert.equal(document.querySelector('[name="phone"]').value, "555");
  assert.deepEqual(plain(out).filled, ["phone"]);
});

test("auto-fill: mark outlines fields to check and required ones left empty", async () => {
  const { document, ask } = autoPage();
  await ask({ type: "mark", url: LEVER_URL, checks: ["phone"], missing: ["email"] });
  assert.equal(document.querySelector('[name="phone"]').getAttribute("data-gf-check"), "");
  assert.equal(document.querySelector('[name="email"]').getAttribute("data-gf-missing"), "");
  assert.equal(document.querySelectorAll("style[data-gf]").length, 1);
});

test("auto-fill: submitting sends what the user typed, with labels", async () => {
  const { document, sent, win } = autoPage();
  await settle();
  const phone = document.querySelector('[name="phone"]');
  phone.value = "312-555-0100";
  phone.dispatchEvent(new win.Event("input", { bubbles: true }));
  document.querySelector("form").dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  const submitted = sent.find((m) => m.type === "submitted");
  assert.equal(submitted.url, LEVER_URL);
  assert.deepEqual(submitted.entries, [{ label: "Phone", options: [], value: "312-555-0100" }]);
});

test("auto-fill: submitting also sends the page's company and role", async () => {
  const { document, sent, win } = autoPage();
  await settle();
  document.querySelector("form").dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
  const { job } = sent.find((m) => m.type === "submitted");
  assert.ok(job.company && job.role, JSON.stringify(job));
});

test("auto-fill: keeps watching, so a form that appears minutes later is still filled", async () => {
  const clock = { now: 0 };
  const { document, sent } = autoPage(clock);
  await settle();
  clock.now = 180_000;
  document.body.insertAdjacentHTML("beforeend", "<div>search results changed</div>");
  await settle();
  document
    .querySelector("form")
    .insertAdjacentHTML("beforeend", '<div class="application-question"><label for="later">Later question</label><input id="later" name="later" type="text"></div>');
  await settle();
  assert.deepEqual(
    pageReady(sent)
      .at(-1)
      .fields.map((f) => f.id),
    ["later"],
  );
});

test("auto-fill: a new job in the same tab is announced in full", async () => {
  const { document, sent, location } = autoPage();
  await settle();
  location.href = "https://jobs.lever.co/northwindcare/77777777-8527-4c2c-bc15-855a56f68765/apply";
  // The fixture names its URL in og:url; in a browser the page's own location changes instead.
  document.querySelector('meta[property="og:url"]').setAttribute("content", location.href);
  document.body.insertAdjacentHTML("beforeend", "<div>next job</div>");
  await settle();
  assert.equal(pageReady(sent).length, 2);
  assert.equal(pageReady(sent)[1].fields.length, 24);
  assert.equal(pageReady(sent)[1].job.url, location.href);
});

test("auto-fill: attaching never replaces a file the user chose", async () => {
  const { document, ask, win } = autoPage();
  await settle();
  const input = document.getElementById("resume-upload-input");
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
  const out = await ask({ type: "attach", url: LEVER_URL, fieldId: "resume-upload-input", bytes: "JVBERg==", name: "r.pdf" });
  assert.deepEqual(plain(out), { ok: false });
});

test("auto-fill: a Send application button counts as submitting", async () => {
  const { document, sent, win } = autoPage();
  await settle();
  document.querySelector("form").insertAdjacentHTML("beforeend", '<button type="button" id="send">Send application</button>');
  document.getElementById("send").dispatchEvent(new win.Event("click", { bubbles: true }));
  assert.ok(sent.some((m) => m.type === "submitted"));
});

test("auto-fill: a Submit Application link counts as submitting (JazzHR), other links don't", async () => {
  const { document, sent, win } = autoPage();
  await settle();
  const form = document.querySelector("form");
  form.insertAdjacentHTML("beforeend", '<a href="#" id="more">Attach resume</a><a href="#" id="go" class="btn">Submit Application</a>');
  document.getElementById("more").dispatchEvent(new win.Event("click", { bubbles: true }));
  assert.ok(!sent.some((m) => m.type === "submitted"));
  document.getElementById("go").dispatchEvent(new win.Event("click", { bubbles: true }));
  assert.ok(sent.some((m) => m.type === "submitted"));
});

// ---- Greenhouse react-select dropdowns and the post-load reset ---------------

/** A react-select the way Greenhouse runs it, enough for chooseOption: the menu opens on keyup (keydown
 *  alone leaves it shut), lists what list(typed text) returns, and a click on an option shows it as chosen. */
function reactSelect(list, id = "gender") {
  const { document, window } = parseHTML(
    `<html><body><form id="application-form"><div class="select__control"><div class="select__value-container">` +
      `<input id="${id}" class="select__input" role="combobox" aria-haspopup="true"></div></div><div class="select__menu"></div></form></body></html>`,
  );
  window.KeyboardEvent = class extends window.Event {
    constructor(type, init = {}) {
      super(type, init);
      this.code = init.code;
    }
  };
  const input = document.getElementById(id);
  const menu = document.querySelector(".select__menu");
  const keys = [];
  const render = (items) => {
    menu.innerHTML = items.map((t, i) => `<div role="option" id="react-select-${id}-option-${i}">${t}</div>`).join("");
  };
  input.addEventListener("keydown", () => keys.push("keydown"));
  input.addEventListener("keyup", (e) => {
    keys.push(e.code);
    render(e.code === "Escape" ? [] : list(input.value.toLowerCase()));
  });
  menu.addEventListener("click", (e) => {
    const chosen = e.target.closest("[role=option]");
    if (!chosen) return;
    const shown = document.createElement("div");
    shown.className = "select__single-value";
    shown.textContent = chosen.textContent;
    input.closest(".select__value-container").prepend(shown);
    input.value = "";
    render([]);
  });
  return { document, input, keys };
}

const filtered = (all) => (q) => all.filter((o) => o.toLowerCase().includes(q));
const { ApplyHelper: AHT } = load({ setTimeout });

test("greenhouse: chooseOption opens the menu on keyup and picks the exact option, not one containing it", async () => {
  const { input, keys } = reactSelect(filtered(["Female", "Male", "Decline To Self Identify"]));
  assert.equal(await AHT.chooseOption(input, "male"), true);
  assert.equal(AHT.currentValue(input), "Male");
  assert.ok(!keys.includes("keydown"));
});

test('greenhouse: chooseOption takes the one option that starts with the value ("United States +1")', async () => {
  const { input } = reactSelect(filtered(["United States +1", "United Kingdom +44"]), "country");
  assert.equal(await AHT.chooseOption(input, "United States"), true);
  assert.equal(AHT.currentValue(input), "United States +1");
});

test("greenhouse: chooseOption searches a place by its city and takes the site's first match", async () => {
  // Greenhouse's location search lists nothing until something is typed, and nothing for "chicago, il".
  const places = ["Chicago, Illinois, United States", "North Chicago, Illinois, United States"];
  const { input } = reactSelect((q) => (q === "chicago" ? places : []), "candidate-location");
  assert.equal(await AHT.chooseOption(input, "Chicago, IL"), true);
  assert.equal(AHT.currentValue(input), "Chicago, Illinois, United States");
});

test("greenhouse: with no matching option chooseOption clears what it typed, closes the menu and leaves it", async () => {
  const { document, input, keys } = reactSelect(filtered(["Yes", "No, I don't have a disability", "No, I don't wish to answer"]));
  assert.equal(await AHT.chooseOption(input, "No"), false, "two options start with No: not a guess");
  assert.equal(input.value, "");
  assert.equal(keys.at(-1), "Escape");
  assert.equal(document.querySelectorAll("[role=option]").length, 0);
  assert.equal(AHT.currentValue(input), "");
});

test("index.js fills a Greenhouse dropdown with the adapter's chooser", async () => {
  const { document } = reactSelect(filtered(["Female", "Male"]));
  let listener;
  load({
    document,
    setTimeout,
    location: { href: "https://job-boards.greenhouse.io/embed/job_app?for=ploverly&token=1000000002" },
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  const out = await new Promise((resolve) => listener({ type: "fill", values: [{ id: "gender", value: "Male", source: "answer" }] }, {}, resolve));
  assert.deepEqual(plain(out), { filled: ["gender"], left: [] });
});

/** A Greenhouse resume field: the page swaps the file input for the file's name once one is attached. */
function greenhouseResume() {
  const { document, window } = parseHTML(`<html><body><form id="application-form"><div id="upload"><input type="file" id="resume"></div></form></body></html>`);
  window.File = class {
    constructor(parts, name) {
      Object.assign(this, { parts, name });
    }
  };
  window.DataTransfer = class {
    constructor() {
      const list = [];
      this.items = { add: (f) => list.push(f) };
      this.files = list;
    }
  };
  const upload = document.getElementById("upload");
  const attached = [];
  document.addEventListener("change", (e) => {
    if (e.target.id !== "resume") return;
    attached.push(e.target.files[0].name);
    upload.innerHTML = `<span>${e.target.files[0].name}</span>`;
  });
  const timers = [];
  let listener;
  load({
    document,
    atob: (s) => Buffer.from(s, "base64").toString("binary"),
    setTimeout: (fn) => timers.push(fn),
    location: { href: "https://job-boards.greenhouse.io/embed/job_app?for=ploverly&token=1000000002" },
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  const attach = () => new Promise((resolve) => listener({ type: "attach", fieldId: "resume", bytes: Buffer.from("%PDF").toString("base64"), name: "r.pdf" }, {}, resolve));
  const reset = () => (upload.innerHTML = `<input type="file" id="resume">`);
  return { attach, reset, timers, attached };
}

test("index.js attaches the resume again when the page's load resets the form", async () => {
  const { attach, reset, timers, attached } = greenhouseResume();
  assert.deepEqual(plain(await attach()), { ok: true });
  reset(); // Greenhouse's React finishing its load: the empty input is back
  timers.forEach((fn) => fn());
  assert.deepEqual(attached, ["r.pdf", "r.pdf"]);
});

test("index.js doesn't attach twice when the file stayed", async () => {
  const { attach, timers, attached } = greenhouseResume();
  await attach();
  timers.forEach((fn) => fn());
  assert.deepEqual(attached, ["r.pdf"]);
});

test("index.js chooses a dropdown again when the page's load resets it", async () => {
  const { document, input } = reactSelect(filtered(["Female", "Male"]));
  const refills = [];
  let listener;
  load({
    document,
    setTimeout: (fn, ms) => (ms >= 1000 ? refills.push(fn) : setTimeout(fn, ms)),
    location: { href: "https://job-boards.greenhouse.io/embed/job_app?for=ploverly&token=1000000002" },
    chrome: { runtime: { onMessage: { addListener: (fn) => (listener = fn) } } },
  });
  await new Promise((resolve) => listener({ type: "fill", values: [{ id: "gender", value: "Male", source: "answer" }] }, {}, resolve));
  document.querySelector(".select__single-value").remove(); // the reset
  assert.equal(AHT.currentValue(input), "");
  refills.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(AHT.currentValue(input), "Male");
});

test("greenhouse: dropdowns take their options from the page's __remixContext data", () => {
  const post = {
    questions: [
      {
        label: "Sponsorship",
        fields: [
          {
            name: "question_1",
            type: "multi_value_single_select",
            values: [
              { label: "Yes", value: "1" },
              { label: "No", value: "0" },
            ],
          },
        ],
      },
    ],
    eeoc_sections: [
      {
        questions: [
          {
            label: "Gender",
            fields: [
              {
                name: "gender",
                values: [
                  { label: "Male", value: "1" },
                  { label: "Female", value: "2" },
                ],
              },
            ],
          },
        ],
      },
    ],
    demographic_questions: { questions: [{ id: 4004525007, answer_options: [{ name: "Man" }, { name: "Woman" }] }] },
  };
  const context = { state: { loaderData: { root: {}, "routes/embed.job_app": { jobPost: post } } } };
  const combo = (id) => `<div class="select__control"><input id="${id}" role="combobox" aria-haspopup="true" aria-label="${id}"></div>`;
  const { document } = parseHTML(
    `<html><head><script>window.__remixContext = ${JSON.stringify(context)};</script></head><body><form id="application-form">` +
      ["question_1", "gender", "4004525007", "country"].map(combo).join("") +
      `</form></body></html>`,
  );
  const byId = Object.fromEntries(AH.adapters.greenhouse.readFields(document).map((f) => [f.id, plain(f.options || [])]));
  assert.deepEqual(byId, { question_1: ["Yes", "No"], gender: ["Male", "Female"], 4004525007: ["Man", "Woman"], country: [] });
});

test("greenhouse: a page without __remixContext data reads dropdowns without options", () => {
  const { document } = fixture("greenhouse.html");
  const f = AH.adapters.greenhouse.readFields(document).find((x) => x.id === "question_38720285002");
  assert.deepEqual(plain(f.options || []), []);
});

test("greenhouse: chooseOption takes the option with only a code after the value over longer names", async () => {
  const { input } = reactSelect(filtered(["United States +1", "United States Minor Outlying Islands +1"]), "country");
  assert.equal(await AHT.chooseOption(input, "United States"), true);
  assert.equal(AHT.currentValue(input), "United States +1");
});

test("greenhouse: chooseOption waits for React to show the choice after the click", async () => {
  const { document, input } = reactSelect(filtered(["Female", "Male"]));
  const menu = document.querySelector(".select__menu");
  // Hold the page's render back a tick, as React does.
  menu.addEventListener("click", (e) => {
    const shown = document.querySelector(".select__single-value");
    if (!shown) return;
    shown.remove();
    setTimeout(() => input.closest(".select__value-container").prepend(shown), 120);
  });
  assert.equal(await AHT.chooseOption(input, "Male"), true);
});

test("index.js still sees new fields after the page replaces its whole <html> (Greenhouse does as it loads)", async () => {
  const { document, window } = parseHTML(`<html><body><form id="application-form"><input id="first_name" aria-label="First Name"></form></body></html>`);
  const sent = [];
  load({
    document,
    setTimeout,
    MutationObserver: window.MutationObserver,
    location: { href: "https://job-boards.greenhouse.io/embed/job_app?for=ploverly&token=1000000002" },
    chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: (m) => sent.push(m) } },
  });
  const html = document.createElement("html");
  html.innerHTML = `<body><form id="application-form"><input id="first_name" aria-label="First Name"><input id="race" aria-label="Please identify your race"></form></body>`;
  document.replaceChild(html, document.documentElement);
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual(plain(sent.map((m) => m.fields.map((f) => f.id))), [["first_name"], ["race"]]);
});

test("greenhouse: dropdown options read before the page drops its data script are kept", () => {
  const post = { eeoc_sections: [{ questions: [{ fields: [{ name: "race", values: [{ label: "Asian" }, { label: "White" }] }] }] }] };
  const context = { state: { loaderData: { "routes/embed.job_app": { jobPost: post } } } };
  const { document } = parseHTML(`<html><head><script>window.__remixContext = ${JSON.stringify(context)};</script></head><body><form id="application-form"></form></body></html>`);
  const gh = AH.adapters.greenhouse;
  gh.readFields(document);
  document.querySelector("script").remove(); // React's redraw
  document.getElementById("application-form").innerHTML =
    `<div class="select__control"><input id="race" role="combobox" aria-haspopup="true" aria-label="Please identify your race"></div>`;
  assert.deepEqual(plain(gh.readFields(document)[0].options), ["Asian", "White"]);
});

// SmartRecruiters' form, as on Pharmaco's page (2026-11-05): light-DOM spl-* elements with their native controls in
// shadow roots. linkedom has no declarative shadow DOM, so the roots are attached here.
const SR_URL = "https://jobs.smartrecruiters.com/oneclick-ui/company/Pharmaco/publication/00000000-0000-4000-8000-000000000021?dcr_ci=Pharmaco";
function srForm() {
  const { document, window } = parseHTML(`<html><head><title>Easy apply - Senior Engineer, Technology I - Pharmaco</title></head><body>
    <div data-test="apply-with-resume-container"><spl-dropzone data-test="apply-with-resume-container" label=""></spl-dropzone></div>
    <oc-input><spl-input type="text" required id="first-name-input" label="First name"></spl-input></oc-input>
    <oc-input><spl-input type="email" required id="email-input" label="Email"></spl-input></oc-input>
    <oc-location-autocomplete><spl-autocomplete required id="spl-form-element_10" label="City"></spl-autocomplete></oc-location-autocomplete>
    <oc-phone-number><spl-phone-field required id="spl-form-element_5" label="Phone number"></spl-phone-field></oc-phone-number>
    <oc-input><spl-input type="text" id="linkedin-input" label="LinkedIn"></spl-input></oc-input>
    <oc-resume-upload><div class="form-section"><spl-typography-title>Resume <span data-test="section-required-mark">*</span></spl-typography-title>
      <spl-form-field><spl-dropzone data-test="resume-upload" label="" files="[]"></spl-dropzone></spl-form-field></div></oc-resume-upload>
    <oc-textarea><spl-textarea id="hiring-manager-message-input" label="Let the company know about your interest working there"></spl-textarea></oc-textarea>
    <spl-select id="spl-form-element_20" label="Are you authorized to work in the US?" required>
      <spl-select-option value="y" label="Yes"></spl-select-option><spl-select-option value="n" label="No"></spl-select-option></spl-select>
  </body></html>`);
  const shadow = (host, html) => {
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = html;
    return root;
  };
  for (const host of document.querySelectorAll("spl-input")) shadow(host, `<label for="${host.id}">x</label><input id="${host.id}" type="${host.getAttribute("type")}">`);
  shadow(document.querySelector("spl-textarea"), `<textarea id="hiring-manager-message-input"></textarea>`);
  for (const dz of document.querySelectorAll("spl-dropzone")) shadow(dz, `<input type="file">`);
  const ac = shadow(document.querySelector("spl-autocomplete"), `<spl-input id="spl-form-element_10"></spl-input><div class="menu"></div>`);
  shadow(ac.querySelector("spl-input"), `<input id="spl-form-element_10" role="combobox" aria-haspopup="listbox">`);
  const phone = shadow(document.querySelector("spl-phone-field"), `<spl-select value="US"></spl-select><spl-input id="spl-form-element_5"></spl-input>`);
  shadow(phone.querySelector("spl-select"), `<spl-dropdown-search></spl-dropdown-search>`)
    .querySelector("spl-dropdown-search")
    .attachShadow({ mode: "open" }).innerHTML = `<input role="combobox" aria-label="Search by country/region or code">`;
  shadow(phone.querySelector("spl-input"), `<input id="spl-form-element_5" type="tel">`);
  // Selecting an option sets the select's value, as the component does.
  const select = document.querySelector("spl-select");
  for (const o of select.querySelectorAll("spl-select-option")) o.addEventListener("click", () => select.setAttribute("value", o.getAttribute("value")));
  // Typing in City shows suggestions; clicking one puts its text in the input.
  const cityInput = ac.querySelector("spl-input").shadowRoot.querySelector("input");
  cityInput.addEventListener("input", () => {
    const menu = ac.querySelector(".menu");
    menu.innerHTML = "";
    if (cityInput.value.length < 3) return;
    for (const city of ["Chicago Heights, IL, US", "Chicago, IL, US"]) {
      const item = document.createElement("spl-dropdown-item");
      item.textContent = city;
      shadow(item, `<div role="option"></div>`)
        .querySelector("div")
        .addEventListener("click", () => {
          cityInput.value = city;
        });
      menu.appendChild(item);
    }
  });
  return { document, window, cityInput };
}

test("smartrecruiters: matches the one-click form, not the posting page or other sites", () => {
  const sr = AH.adapters.smartrecruiters;
  assert.equal(sr.matches(SR_URL), true);
  assert.equal(sr.matches("https://jobs.smartrecruiters.com/Pharmaco/700000000000002-senior-engineer-technology-i"), false);
  assert.equal(sr.matches("https://example.com/oneclick-ui/company/Pharmaco/publication/00000000-0000-4000-8000-000000000021"), false);
});

test("smartrecruiters: fields come from the spl-* elements, their labels and required marks; Easy Apply's dropzone is skipped", () => {
  const { document } = srForm();
  const fields = plain(AH.adapters.smartrecruiters.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required]),
    [
      ["sr:first-name-input", "First name", "text", true],
      ["sr:email-input", "Email", "email", true],
      ["sr:City", "City", "select", true],
      ["sr:Phone number", "Phone number", "tel", true],
      ["sr:linkedin-input", "LinkedIn", "text", false],
      ["sr:Resume", "Resume", "file", true],
      ["sr:hiring-manager-message-input", "Let the company know about your interest working there", "textarea", false],
      ["sr:Are you authorized to work in the US?", "Are you authorized to work in the US?", "select", true],
    ],
  );
  assert.deepEqual(fields[7].options, ["Yes", "No"]);
});

test("smartrecruiters: locate reaches into shadow roots; setValue writes text, the phone and the message", () => {
  const { document } = srForm();
  const sr = AH.adapters.smartrecruiters;
  const first = sr.locate(document, "sr:first-name-input");
  assert.equal(first.getRootNode().host.id, "first-name-input");
  assert.equal(AH.setValue(first, "Jane"), true);
  assert.equal(first.value, "Jane");
  const tel = sr.locate(document, "sr:Phone number");
  assert.equal(tel.getAttribute("type"), "tel");
  assert.equal(AH.setValue(tel, "3125550100"), true);
  assert.equal(AH.inputType(sr.locate(document, "sr:Resume")), "file");
  assert.equal(AH.setValue(sr.locate(document, "sr:hiring-manager-message-input"), "Hi"), true);
  assert.equal(AH.lightHost(first).tagName, "SPL-INPUT");
  assert.equal(AH.lightHost(sr.locate(document, "sr:City")).tagName, "SPL-AUTOCOMPLETE");
});

test("smartrecruiters: choose picks a spl-select option and a City suggestion by its city", async () => {
  const { document, cityInput } = srForm();
  const sr = load({ setTimeout }).ApplyHelper.adapters.smartrecruiters;
  const select = sr.locate(document, "sr:Are you authorized to work in the US?");
  assert.equal(sr.isChoice(select), true);
  assert.equal(await sr.choose(select, "Yes"), true);
  assert.equal(select.getAttribute("value"), "y");
  assert.equal(await sr.choose(select, "Maybe"), false);
  const city = sr.locate(document, "sr:City");
  assert.equal(city, cityInput);
  assert.equal(sr.isChoice(city), true);
  assert.equal(await sr.choose(city, "Chicago"), true);
  assert.equal(cityInput.value, "Chicago, IL, US");
});

test("smartrecruiters: an uploaded resume counts as there though the input is empty", () => {
  const { document } = srForm();
  const sr = AH.adapters.smartrecruiters;
  const input = sr.locate(document, "sr:Resume");
  assert.equal(sr.hasFile(input), false);
  document.querySelector('[data-test="resume-upload"]').setAttribute("files", '[{"fileName":"jane-doe-resume.pdf"}]');
  assert.equal(sr.hasFile(input), true);
});

test("smartrecruiters: an edit seen on the host counts for the control inside it", () => {
  const { document } = srForm();
  const input = AH.adapters.smartrecruiters.locate(document, "sr:first-name-input");
  assert.equal(AH.wasEdited(new Set([document.getElementById("first-name-input")]), input), true);
  assert.equal(AH.wasEdited(new Set([document.getElementById("email-input")]), input), false);
});

test("smartrecruiters: readJob reads the public posting API, falling back to the tab title", async () => {
  const { document } = srForm();
  const posting = {
    name: "Senior Engineer, Technology I",
    company: { name: "Pharmaco" },
    jobAd: { sections: { jobDescription: { title: "Job Description", text: "<p>Build full stack software.</p>" }, empty: { title: "X", text: "" } } },
  };
  const calls = [];
  const ctx = load({ document, fetch: async (u) => (calls.push(u), { ok: true, json: async () => posting }) });
  const { DOMParser } = document.defaultView;
  Object.defineProperty(document, "defaultView", { value: { DOMParser, location: { href: SR_URL } } });
  const job = plain(await ctx.ApplyHelper.adapters.smartrecruiters.readJob(document));
  assert.deepEqual(calls, ["https://api.smartrecruiters.com/v1/companies/Pharmaco/postings/00000000-0000-4000-8000-000000000021"]);
  assert.deepEqual(job, { company: "Pharmaco", role: "Senior Engineer, Technology I", jd: "Job Description\nBuild full stack software.", url: SR_URL });
  const offline = load({ document, fetch: async () => ({ ok: false }) });
  const fallback = plain(await offline.ApplyHelper.adapters.smartrecruiters.readJob(document));
  assert.equal(fallback.company, "Pharmaco");
  assert.equal(fallback.role, "Senior Engineer, Technology I");
});

// The screening step, as on Pharmaco's (2026-11-05): the questions inside <sr-screening-questions-form>'s shadow root,
// labelled by [slot="label-content"], dropdown options in the form's definition JSON, radios without native inputs.
function srScreening() {
  const definition = {
    questions: [
      { id: "8a3d5469-a7e2-487c-946d-b85d2f36e356", type: "info" },
      {
        id: "00000000-0000-4000-8000-000000000022",
        type: "select",
        questionsFields: [{ id: "value", questionsFieldValues: [{ label: "No" }, { label: "Yes, Current or Former Employee" }] }],
      },
    ],
  };
  const { document } = parseHTML(`<html><head><title>Preliminary questions - Senior Engineer, Technology I - Pharmaco</title></head><body>
    <oc-screening-questions><sr-screening-questions-form data-test="screening-questions-form"></sr-screening-questions-form></oc-screening-questions>
    <oc-consent-decisions>
      <spl-checkbox id="spl-form-element_0" label="Select all - by selecting all, you acknowledge the checkboxes below"></spl-checkbox>
      <spl-checkbox data-test="consent-box" required id="spl-form-element_1">You declare that you have read and agree to the privacy notice.</spl-checkbox>
    </oc-consent-decisions></body></html>`);
  const form = document.querySelector("sr-screening-questions-form");
  form.setAttribute("definition", JSON.stringify(definition));
  const root = form.attachShadow({ mode: "open" });
  root.innerHTML = `<div><sr-question-field-info></sr-question-field-info></div>
    <div><sr-question-field-text><spl-input id="question_4f2d4e4a-c968-4d5e-8e63-eab245cd2deb" name="question_4f2d4e4a-c968-4d5e-8e63-eab245cd2deb" maxlength="200" type="text"><span slot="label-content"> Middle Name (<i>optional</i>): </span></spl-input></sr-question-field-text></div>
    <div><sr-question-field-select><spl-autocomplete required id="question_00000000-0000-4000-8000-000000000022" aria-label="Select Have you ever worked at Pharmaco?"><span slot="label-content">Have you ever worked at Pharmaco?</span></spl-autocomplete></sr-question-field-select></div>
    <div><sr-question-field-radio><spl-radio-group required id="spl-form-element_10" value=""><span slot="label-content">Are you legally authorized to work in the U.S.?</span>
      <spl-radio label="Yes" value="1" role="radio" aria-checked="false"></spl-radio><spl-radio label="No" value="0" role="radio" aria-checked="false"></spl-radio></spl-radio-group></sr-question-field-radio></div>
    <div><sr-question-field-checkbox><spl-checkbox name="question_ac071b62-97da-43c4-82ec-a4efc1f2d277" required id="spl-form-element_16"><span slot="label-content">I agree that everything submitted is truthful and accurate.</span></spl-checkbox></sr-question-field-checkbox></div>`;
  const shadow = (host, html) => {
    const r = host.attachShadow({ mode: "open" });
    r.innerHTML = html;
    return r;
  };
  root.querySelector("sr-question-field-info").attachShadow({ mode: "open" }).innerHTML = "<p>Privacy notice</p>";
  shadow(root.querySelector("spl-input"), `<input id="question_4f2d4e4a-c968-4d5e-8e63-eab245cd2deb" type="text" maxlength="200">`);
  for (const cb of [...document.querySelectorAll("spl-checkbox"), root.querySelector("spl-checkbox")]) shadow(cb, `<input type="checkbox">`);
  for (const r of root.querySelectorAll("spl-radio")) {
    shadow(r, "<label><span></span></label>");
    r.addEventListener("click", () => {
      for (const o of root.querySelectorAll("spl-radio")) o.setAttribute("aria-checked", String(o === r));
    });
  }
  // The dropdown lists every option once its input is opened (typed in, even with nothing).
  const ac = shadow(root.querySelector("spl-autocomplete"), `<spl-input id="question_00000000-0000-4000-8000-000000000022"></spl-input><div class="menu"></div>`);
  const input = shadow(ac.querySelector("spl-input"), `<input role="combobox" aria-haspopup="listbox">`).querySelector("input");
  input.addEventListener("input", () => {
    const menu = ac.querySelector(".menu");
    menu.innerHTML = "";
    for (const label of ["No", "Yes, Current or Former Employee"]) {
      const option = document.createElement("spl-select-option");
      const item = document.createElement("spl-dropdown-item");
      item.textContent = label;
      shadow(item, `<div role="option"></div>`)
        .querySelector("div")
        .addEventListener("click", () => {
          input.value = label;
        });
      shadow(option, "").appendChild(item);
      menu.appendChild(option);
    }
  });
  return { document, root, input };
}

test("smartrecruiters: screening questions are read from inside the form's shadow root, options from its definition", () => {
  const { document } = srScreening();
  const fields = plain(AH.adapters.smartrecruiters.readFields(document));
  assert.deepEqual(
    fields.map((f) => [f.id, f.label, f.type, f.required, f.options || null]),
    [
      ["sr:question_4f2d4e4a-c968-4d5e-8e63-eab245cd2deb", "Middle Name (optional):", "text", false, null],
      ["sr:question_00000000-0000-4000-8000-000000000022", "Have you ever worked at Pharmaco?", "select", true, ["No", "Yes, Current or Former Employee"]],
      ["sr:Are you legally authorized to work in the U.S.?", "Are you legally authorized to work in the U.S.?", "radio", true, ["Yes", "No"]],
      ["sr:question_ac071b62-97da-43c4-82ec-a4efc1f2d277", "I agree that everything submitted is truthful and accurate.", "checkbox", true, null],
      ["sr:You declare that you have read and agree to the privacy notice.", "You declare that you have read and agree to the privacy notice.", "checkbox", true, null],
    ],
  );
  assert.equal(fields[0].maxLength, 200);
});

test("smartrecruiters: screening answers go in: text, a radio without a native input, a dropdown, a checkbox", async () => {
  const { document, root, input } = srScreening();
  const sr = load({ setTimeout }).ApplyHelper.adapters.smartrecruiters;
  const middle = sr.locate(document, "sr:question_4f2d4e4a-c968-4d5e-8e63-eab245cd2deb");
  assert.equal(AH.setValue(middle, "J"), true);
  assert.equal(middle.value, "J");
  const group = sr.locate(document, "sr:Are you legally authorized to work in the U.S.?");
  assert.equal(sr.isChoice(group), true);
  assert.equal(await sr.choose(group, "Yes"), true);
  assert.deepEqual(
    [...root.querySelectorAll("spl-radio")].map((r) => r.getAttribute("aria-checked")),
    ["true", "false"],
  );
  assert.equal(await sr.choose(group, "Yes"), true, "already chosen");
  assert.equal(await sr.choose(group, "Maybe"), false);
  const worked = sr.locate(document, "sr:question_00000000-0000-4000-8000-000000000022");
  assert.equal(worked, input);
  assert.equal(await sr.choose(worked, "No"), true);
  assert.equal(input.value, "No");
  const agree = sr.locate(document, "sr:question_ac071b62-97da-43c4-82ec-a4efc1f2d277");
  // emulateActivation listens on the document, where a click inside a shadow root arrives as its host.
  agree.addEventListener("click", () => (agree.checked = !agree.checked));
  assert.equal(AH.setValue(agree, "true"), true);
  assert.equal(agree.checked, true);
  const roots = sr.shadowRoots(document);
  assert.equal(roots.length, 1);
  assert.equal(roots[0], root);
});

test("index.js watches an adapter's shadow roots, so questions drawn inside one later are announced", async () => {
  const { document, window } = parseHTML(`<html><body><sr-screening-questions-form></sr-screening-questions-form></body></html>`);
  const root = document.querySelector("sr-screening-questions-form").attachShadow({ mode: "open" });
  const sent = [];
  load({
    document,
    setTimeout,
    MutationObserver: window.MutationObserver,
    location: { href: SR_URL.replace("?", "/screening?") },
    chrome: { runtime: { onMessage: { addListener: () => {} }, sendMessage: (m) => sent.push(m) } },
  });
  const host = document.createElement("spl-input");
  host.id = "question_4f2d4e4a-c968-4d5e-8e63-eab245cd2deb";
  host.innerHTML = `<span slot="label-content">Middle Name</span>`;
  host.attachShadow({ mode: "open" }).innerHTML = `<input type="text">`;
  root.appendChild(host);
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual(plain(sent.filter((m) => m.type === "page-ready").map((m) => m.fields.map((f) => f.id))), [["sr:question_4f2d4e4a-c968-4d5e-8e63-eab245cd2deb"]]);
});

test("smartrecruiters: a screening question left for the user is outlined itself, with the style inside the form's shadow root", () => {
  const { document, root } = srScreening();
  AH.mark(document, AH.adapters.smartrecruiters, [], ["sr:Are you legally authorized to work in the U.S.?", "sr:question_00000000-0000-4000-8000-000000000022"]);
  assert.equal(document.querySelector("sr-screening-questions-form").hasAttribute("data-gf-missing"), false);
  assert.equal(root.querySelector("spl-radio-group").hasAttribute("data-gf-missing"), true);
  assert.equal(root.querySelector("spl-autocomplete").hasAttribute("data-gf-missing"), true);
  assert.ok(root.querySelector("style[data-gf]"));
  const step1 = srForm().document;
  AH.mark(step1, AH.adapters.smartrecruiters, ["sr:City"], []);
  assert.equal(step1.querySelector("spl-autocomplete").hasAttribute("data-gf-check"), true);
});
