import { test } from "node:test";
import assert from "node:assert/strict";
import { todayList, groupAnswers, inboxSummary, missionRank, postingLine } from "./app-logic.js";

const job = (id, status, fitScore = 50) => ({ id, status, fitScore, company: `C${id}`, role: "Senior Engineer", url: `https://x.test/${id}`, note: "" });
const answer = (id, key, status, value = "") => ({ id, key, status, value, question: key, options: [] });

test("todayList keeps the oldest of equally fitting ready jobs up to the limit, and all blocked and preparing ones", () => {
  const jobs = [
    job(3, "ready"),
    job(1, "ready"),
    job(2, "ready"),
    job(4, "blocked"),
    job(5, "preparing"),
    job(6, "queued"),
    job(7, "submitted"),
    job(8, "rejected"),
    job(9, "skipped"),
  ];
  const today = todayList(jobs, 2);
  assert.deepEqual(
    today.ready.map((j) => j.id),
    [1, 2],
  );
  assert.deepEqual(
    today.blocked.map((j) => j.id),
    [4],
  );
  assert.deepEqual(
    today.preparing.map((j) => j.id),
    [5, 6],
  );
});

test("todayList defaults to 10 ready jobs", () => {
  const jobs = Array.from({ length: 12 }, (_, i) => job(i + 1, "ready"));
  assert.equal(todayList(jobs).ready.length, 10);
});

test("groupAnswers sorts by status, drops denied, and puts candidates under an approved key next to it", () => {
  const groups = groupAnswers([
    answer(1, "pronouns", "approved", "he/him"),
    answer(2, "pronouns", "candidate", "they/them"),
    answer(3, "salary", "needed"),
    answer(4, "hometown", "candidate", "Springfield"),
    answer(5, "pronouns", "denied", "she/her"),
  ]);
  assert.deepEqual(
    groups.needed.map((a) => a.id),
    [3],
  );
  assert.deepEqual(
    groups.candidates.map((a) => a.id),
    [4, 2],
  );
  assert.deepEqual(
    groups.approved.map((a) => a.id),
    [1],
  );
  assert.deepEqual(groups.candidates.find((a) => a.id === 2).alongside, ["he/him"]);
});

test("todayList puts the best fit first among ready jobs, oldest first among equals", () => {
  const scored = (id, fitScore) => ({ ...job(id, "ready"), fitScore });
  const today = todayList([scored(1, null), scored(2, 60), scored(3, 90), scored(4, 60), scored(5, undefined)], 4);
  assert.deepEqual(
    today.ready.map((j) => j.id),
    [3, 2, 4],
  );
});

test("todayList keeps ready jobs that can't be scored in their own list, and counts scored ones past the limit", () => {
  const scored = (id, fitScore) => ({ ...job(id, "ready"), fitScore });
  const today = todayList([scored(1, 70), scored(2, 80), scored(3, 90), scored(4, null), scored(5, undefined)], 2);
  assert.deepEqual(
    today.ready.map((j) => j.id),
    [3, 2],
  );
  assert.equal(today.moreReady, 1);
  assert.deepEqual(
    today.unscored.map((j) => j.id),
    [4, 5],
  );
});

test("historyList keeps applications (not jobs still being prepared), newest applied first, filtered by stage and text", async () => {
  const { historyList } = await import("./app-logic.js");
  const j = (id, status, dateApplied, over = {}) => ({ id, status, dateApplied, company: `C${id}`, role: "Senior", statusNote: "", notes: "", ...over });
  const jobs = [
    j(1, "submitted", "2026-09-01"),
    j(2, "submitted", "2026-10-20"),
    j(3, "ready", ""),
    j(4, "rejected", "2026-09-15"),
    j(5, "skipped", "", { notes: "climate" }),
    j(6, "queued", ""),
  ];
  assert.deepEqual(
    historyList(jobs).map((r) => r.id),
    [2, 4, 1, 5],
  );
  assert.deepEqual(
    historyList(jobs, { stage: "rejected" }).map((r) => r.id),
    [4],
  );
  assert.deepEqual(
    historyList(jobs, { text: "CLIMATE" }).map((r) => r.id),
    [5],
  );
});

test("inboxSummary groups what the emails did by company, or says nothing was new", () => {
  assert.equal(inboxSummary([]), "Checked email: no new application or rejection emails.");
  const changes = [
    { action: "decline", company: "Acme" },
    { action: "add-row", company: "Beta" },
    { action: "add-row", company: "Gamma" },
    { action: "fill-date", company: "Delta" },
  ];
  assert.equal(inboxSummary(changes), "Checked email: added Beta, Gamma; marked applied Delta; marked rejected Acme.");
});

test("todayList puts healthcare, then other mission roles, ahead of better-fitting others", () => {
  const j = (id, fitScore, notes, what = "") => ({ ...job(id, "ready"), fitScore, notes, what });
  const today = todayList([
    j(1, 95, "Industry: dev tools. React."),
    j(2, 60, "Industry: healthcare. React."),
    j(3, 70, "Industry: education (nonprofit). Rails."),
    j(4, 80, "Industry: veterinary healthcare."),
    j(5, 90, "", "Runs pharmacies and a health insurer."),
  ]);
  assert.deepEqual(
    today.ready.map((x) => x.id),
    [5, 4, 2, 3, 1],
  );
});

test("missionRank reads the Industry note, not stray words elsewhere in the notes", () => {
  assert.equal(missionRank({ notes: "Industry: logistics software. Patient, careful team." }), 2);
  assert.equal(missionRank({ notes: "Industry: clean energy (grid flexibility)." }), 1);
  assert.equal(missionRank({ notes: "Industry: Medicine / education." }), 0);
});

test("postingLine names the industry and the posting's age, falling back to when Guild got the job", () => {
  const now = new Date("2026-11-05T15:00:00");
  assert.equal(
    postingLine({ notes: "Industry: healthcare (mental health). Java. Posted 2026-10-02. Found 2026-11-04" }, now),
    "Healthcare (mental health) · Posted Oct 2 (34 days ago)",
  );
  assert.equal(postingLine({ notes: "Industry: e-commerce. Source: Wellfound. Posted ~2 weeks ago. Found 2026-11-04." }, now), "E-commerce · Posted ~2 weeks ago as of Nov 4");
  assert.equal(postingLine({ notes: "Posted 2026-11-05, still open.", createdAt: "2026-11-04T23:34:50.411Z" }, now), "Posted Nov 5 (today)");
  assert.equal(postingLine({ notes: "Inbound: recruiter emailed.", createdAt: "2026-11-04T23:34:50.411Z" }, now), "Added Nov 4");
});
