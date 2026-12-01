import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTracker, stageOf } from "./tracker.ts";

const HEADER = ["Link", "Company", "Role", "Date Applied", "Status", "Tier/Fit", "Comp", "Location/Remote", "Notes", "Glassdoor", "What they do"];

test("parseTracker reads rows by header name and takes each row's URL from links", () => {
  const values = [
    HEADER,
    [
      "Job Application for Senior SWE at Kindfund",
      "Kindfund",
      "Senior Software Engineer",
      "2026-09-22",
      "",
      "Top 5 - #1",
      "$157,500",
      "Remote",
      "C# match",
      "4.0 (85)",
      "Cash transfers",
    ],
    ["Northwind Care - Web", "Northwind Care", "Senior Software Engineer, Web", "2026-09-21", "DECLINED 2026-09-25"],
  ];
  const links = [null, "https://job-boards.greenhouse.io/kindfund/jobs/1000000003", null];
  assert.deepEqual(parseTracker(values, links), [
    {
      row: 2,
      link: "https://job-boards.greenhouse.io/kindfund/jobs/1000000003",
      linkText: "Job Application for Senior SWE at Kindfund",
      company: "Kindfund",
      role: "Senior Software Engineer",
      dateApplied: "2026-09-22",
      status: "",
      tier: "Top 5 - #1",
      comp: "$157,500",
      location: "Remote",
      notes: "C# match",
      glassdoor: "4.0 (85)",
      what: "Cash transfers",
    },
    {
      row: 3,
      link: "",
      linkText: "Northwind Care - Web",
      company: "Northwind Care",
      role: "Senior Software Engineer, Web",
      dateApplied: "2026-09-21",
      status: "DECLINED 2026-09-25",
      tier: "",
      comp: "",
      location: "",
      notes: "",
      glassdoor: "",
      what: "",
    },
  ]);
});

test("parseTracker uses a Link cell that is itself a URL, skips empty rows, and works with fewer columns", () => {
  const values = [["Link", "Company", "Role", "Date Applied", "Status", "Notes"], ["https://x.test/1", "X", "Senior Engineer", "", "", "n"], [], ["", "", ""]];
  const rows = parseTracker(values);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].link, "https://x.test/1");
  assert.equal(rows[0].notes, "n");
  assert.equal(rows[0].tier, "");
});

test("parseTracker refuses values without the tracker's header", () => {
  assert.throws(
    () =>
      parseTracker([
        ["Name", "Email"],
        ["a", "b"],
      ]),
    /Company/,
  );
});

test("stageOf reads the sheet's Status and Date Applied cells as a job status", () => {
  assert.equal(stageOf("DECLINED 2026-09-25", "2026-09-21"), "rejected");
  assert.equal(stageOf("Recruiter screen 10/30", "2026-10-01"), "interviewing");
  assert.equal(stageOf("Offer!", "2026-10-01"), "offer");
  assert.equal(stageOf("Not a fit", ""), "skipped");
  assert.equal(stageOf("", "2026-10-01"), "submitted");
  assert.equal(stageOf("", ""), null);
});
