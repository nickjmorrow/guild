import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "./store.ts";
import { applyEvents, loadMatcher, pollInbox } from "./inbox.ts";
import type { EmailEvent } from "./inbox.ts";

const GS = join(import.meta.dirname, "..", "..", "apps-script", "tracker-autofill.gs");
const matcher = loadMatcher(GS);
const fresh = () => openStore(join(mkdtempSync(join(tmpdir(), "guild-finder-inbox-")), "guild.db"));
const event = (over: Partial<EmailEvent>): EmailEvent => ({ id: "m1", threadId: "t1", date: "2026-10-27", kind: "applied", subject: "", from: "", body: "", ...over });

test("a rejection marks its application rejected with the dated DECLINED note, and its thread is never archived", () => {
  const store = fresh();
  store.addJob({ url: "https://x.test/acme", company: "Acme Health", role: "Senior Software Engineer", status: "submitted" });
  const out = applyEvents(
    [
      event({
        kind: "rejected",
        threadId: "t9",
        subject: "Your application to Acme Health",
        body: "We regret to inform you that we will not be moving forward with your application.",
      }),
    ],
    store,
    matcher,
  );
  const [job] = store.listJobs();
  assert.equal(job.status, "rejected");
  assert.equal(job.statusNote, "DECLINED 2026-10-27");
  assert.deepEqual(out.archive, []);
});

test("a confirmation fills Date Applied, moves a prepared job to applied, and its thread can be archived", () => {
  const store = fresh();
  const r = store.addJob({ url: "https://x.test/beta", company: "Beta", role: "Senior Software Engineer" });
  assert.ok("job" in r);
  store.updateJob(r.job.id, { status: "ready" });
  const out = applyEvents([event({ subject: "Thank you for applying to Beta", body: "Thanks for applying for the Senior Software Engineer role." })], store, matcher);
  const [job] = store.listJobs();
  assert.equal(job.status, "submitted");
  assert.equal(job.dateApplied, "2026-10-27");
  assert.deepEqual(out.archive, ["t1"]);
});

test("a confirmation from a company the app doesn't have adds the application", () => {
  const store = fresh();
  applyEvents([event({ subject: "Thanks for applying to Gamma Energy", body: "Thanks for applying for the Senior Software Engineer position." })], store, matcher);
  const [job] = store.listJobs();
  assert.equal(job.company, "Gamma Energy");
  assert.equal(job.status, "submitted");
  assert.equal(job.dateApplied, "2026-10-27");
  assert.match(job.notes, /Added from a confirmation email/);
});

test("an email already handled is skipped, so a repeat feed changes nothing", () => {
  const store = fresh();
  store.addJob({ url: "https://x.test/acme", company: "Acme Health", role: "Senior Software Engineer", status: "submitted" });
  const rejection = event({ kind: "rejected", subject: "Acme Health update", body: "We regret to inform you." });
  applyEvents([rejection], store, matcher);
  store.updateJob(store.listJobs()[0].id, { status: "interviewing", statusNote: "They reconsidered" });
  applyEvents([rejection], store, matcher);
  assert.equal(store.listJobs()[0].status, "interviewing");
});

test("pollInbox fetches with the key and cursor, asks to archive matched threads, and saves the cursor", async () => {
  const store = fresh();
  const asked: { url: string; body?: string }[] = [];
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    asked.push({ url, body: init?.body });
    if (!init?.body) return new Response(JSON.stringify({ cursor: 1, events: [event({ subject: "Thanks for applying to Delta", body: "Thanks for applying." })] }));
    return new Response(JSON.stringify({ archived: ["t1"] }));
  }) as unknown as typeof fetch;
  await pollInbox({ inboxUrl: "https://script.test/exec", inboxKey: "k" }, store, fetchFn);
  assert.equal(asked[0].url, "https://script.test/exec?key=k&cursor=0");
  assert.deepEqual(JSON.parse(asked[1].body!), { key: "k", archive: ["t1"] });
  await pollInbox({ inboxUrl: "https://script.test/exec", inboxKey: "k" }, store, fetchFn);
  assert.equal(asked[2].url, "https://script.test/exec?key=k&cursor=1");
});

test("pollInbox does nothing until the inbox address and key are set", async () => {
  let called = false;
  await pollInbox({ inboxUrl: "", inboxKey: "" }, fresh(), (async () => {
    called = true;
    return new Response("{}");
  }) as unknown as typeof fetch);
  assert.equal(called, false);
});

test("pollInbox throws the script's error instead of moving the cursor", async () => {
  const store = fresh();
  const fetchFn = (async () => new Response(JSON.stringify({ error: "unauthorized" }))) as unknown as typeof fetch;
  await assert.rejects(pollInbox({ inboxUrl: "https://script.test/exec", inboxKey: "bad" }, store, fetchFn), /unauthorized/);
});

test("pollInbox with scan asks the script to search Gmail first and reports what each email changed", async () => {
  const store = fresh();
  store.addJob({ url: "https://x.test/acme", company: "Acme Health", role: "Senior Software Engineer", status: "submitted" });
  const asked: string[] = [];
  const fetchFn = (async (url: string, init?: { body?: string }) => {
    asked.push(url);
    if (init?.body) return new Response(JSON.stringify({ archived: [] }));
    return new Response(
      JSON.stringify({
        cursor: 2,
        events: [
          event({ id: "m1", threadId: "t1", subject: "Thanks for applying to Epsilon Bio", body: "Thanks for applying for the Senior Software Engineer position." }),
          event({
            id: "m2",
            threadId: "t2",
            kind: "rejected",
            subject: "Your application to Acme Health",
            body: "We regret to inform you that we will not be moving forward with your application.",
          }),
        ],
      }),
    );
  }) as unknown as typeof fetch;
  const result = await pollInbox({ inboxUrl: "https://script.test/exec", inboxKey: "k" }, store, fetchFn, { scan: true });
  assert.equal(asked[0], "https://script.test/exec?key=k&cursor=0&scan=1");
  assert.equal(result.configured, true);
  assert.deepEqual(
    result.changes.map((c) => [c.action, c.company]),
    [
      ["add-row", "Epsilon Bio"],
      ["decline", "Acme Health"],
    ],
  );
});

test("pollInbox says the web app may not be open to Anyone when it answers with a sign-in page", async () => {
  const fetchFn = (async () => new Response("<html>Sign in</html>")) as unknown as typeof fetch;
  await assert.rejects(pollInbox({ inboxUrl: "https://script.test/exec", inboxKey: "k" }, fresh(), fetchFn), /access Anyone/);
});
