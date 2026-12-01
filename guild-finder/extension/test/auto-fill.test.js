import { test } from "node:test";
import assert from "node:assert/strict";
import { autoFill, onSubmitted } from "../auto-fill.js";

const URL = "https://jobs.lever.co/acme/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/apply";
const fields = [
  { id: "name", label: "Full name", type: "text", required: true },
  { id: "why", label: "Why us?", type: "textarea", required: true },
  { id: "city", label: "Current city", type: "text", required: false },
  { id: "salary", label: "Desired salary", type: "text", required: true },
  { id: "resume", label: "Resume/CV", type: "file", required: true },
];
// The instant pass (answers, drafts, rules) and what Claude adds on the second pass.
const FAST = {
  name: { value: "Jane Doe", source: "rule" },
  why: { value: "Because of the mission.", source: "draft" },
  city: { value: null, source: "skip" },
  salary: { value: null, source: "skip" },
  resume: { value: null, source: "skip" },
};
const CLAUDE = { city: { value: "Springfield", source: "llm" }, salary: { value: null, source: "llm", note: "never guesses salary" } };

/** Fake helper and page: records helper calls and messages sent to the page. */
function fakes({ forPage = { job: null, hasPdf: false }, helperOff = false } = {}) {
  const calls = [];
  const sent = [];
  return {
    calls,
    sent,
    deps: {
      call: async (path, body) => {
        calls.push({ path, body });
        if (helperOff) throw new Error("Helper is off");
        if (path === "/fill-plan") {
          const table = body.claude === false ? FAST : { ...FAST, ...CLAUDE };
          return { values: body.fields.map((f) => ({ id: f.id, ...table[f.id] })) };
        }
        if (path === "/jobs/for-page") return forPage;
        return {};
      },
      fetchBytes: async (path, body) => {
        calls.push({ path, body });
        return new Uint8Array([37, 80, 68, 70]);
      },
      send: async (msg) => {
        sent.push(msg);
        return msg.type === "fill" ? { filled: msg.values.map((v) => v.id), left: [] } : { ok: true };
      },
    },
  };
}

const msg = { type: "page-ready", job: { url: URL }, fields };

test("autoFill fills instant values first, then asks Claude only for what's left", async () => {
  const { deps, sent, calls } = fakes();
  await autoFill(msg, deps);
  const plans = calls.filter((c) => c.path === "/fill-plan");
  assert.deepEqual(plans[0].body, { fields, url: URL, claude: false });
  assert.deepEqual(
    plans[1].body.fields.map((f) => f.id),
    ["city", "salary"],
  );
  const fills = sent.filter((m) => m.type === "fill");
  assert.deepEqual(
    fills[0].values.map((v) => v.id),
    ["name", "why"],
  );
  assert.deepEqual(
    fills[1].values.map((v) => v.id),
    ["city"],
  );
});

test("autoFill marks drafted and Claude-filled fields, and required ones left empty", async () => {
  const { deps, sent } = fakes();
  await autoFill(msg, deps);
  assert.deepEqual(
    sent.find((m) => m.type === "mark"),
    { type: "mark", url: URL, checks: ["why", "city"], missing: ["salary"] },
  );
});

test("autoFill reports what it filled and the labels it left for the user", async () => {
  const { deps } = fakes();
  assert.deepEqual(await autoFill(msg, deps), { filled: 3, attached: false, left: ["Desired salary"] });
});

test("autoFill attaches the prepared resume when the job has one and the page has a resume field", async () => {
  const { deps, sent, calls } = fakes({ forPage: { job: { id: 7, pdfPath: "/tmp/out/jane-doe-resume.pdf" }, hasPdf: true } });
  const out = await autoFill(msg, deps);
  assert.ok(calls.some((c) => c.path === "/jobs/pdf" && c.body.jobId === 7));
  const attach = sent.find((m) => m.type === "attach");
  assert.equal(attach.fieldId, "resume");
  assert.equal(attach.bytes, "JVBERg==");
  assert.equal(attach.name, "jane-doe-resume.pdf");
  assert.equal(out.attached, true);
});

test("autoFill attaches nothing for a job that wasn't prepared", async () => {
  const { deps, sent } = fakes();
  await autoFill(msg, deps);
  assert.equal(
    sent.some((m) => m.type === "attach"),
    false,
  );
});

test("autoFill with the helper off sends nothing, doesn't throw, and says why", async () => {
  const { deps, sent } = fakes({ helperOff: true });
  assert.deepEqual(await autoFill(msg, deps), { filled: 0, attached: false, left: [], error: "Helper is off" });
  assert.deepEqual(sent, []);
});

test("autoFill counts only what the page wrote, and marks a required field it couldn't write as missing", async () => {
  const { deps, sent } = fakes();
  // The page can't write "name" (say, a control it doesn't know); it reports it in "left".
  deps.send = async (msg) => {
    sent.push(msg);
    if (msg.type !== "fill") return { ok: true };
    const ids = msg.values.map((v) => v.id);
    return { filled: ids.filter((id) => id !== "name"), left: ids.filter((id) => id === "name") };
  };
  const out = await autoFill(msg, deps);
  assert.deepEqual(out.left, ["Full name", "Desired salary"]);
  assert.equal(out.filled, 2);
  const mark = sent.find((m) => m.type === "mark");
  assert.deepEqual(mark.missing, ["name", "salary"]);
});

test("onSubmitted saves the typed answers as candidates and marks the job submitted", async () => {
  const { deps, calls } = fakes();
  const entries = [{ label: "Phone", options: [], value: "555-555-0100" }];
  await onSubmitted({ type: "submitted", url: URL, entries }, deps);
  assert.deepEqual(calls, [
    { path: "/answers/candidates", body: { url: URL, entries } },
    { path: "/jobs/submitted", body: { url: URL } },
  ]);
});

test("onSubmitted passes the page's company and role so the helper can add the job", async () => {
  const { deps, calls } = fakes();
  await onSubmitted({ type: "submitted", url: URL, entries: [], job: { company: "NewCo", role: "Senior Engineer" } }, deps);
  assert.deepEqual(calls[1], { path: "/jobs/submitted", body: { url: URL, company: "NewCo", role: "Senior Engineer" } });
});

test("onSubmitted with the helper off doesn't throw", async () => {
  const { deps } = fakes({ helperOff: true });
  await onSubmitted({ type: "submitted", url: URL, entries: [] }, deps);
});
