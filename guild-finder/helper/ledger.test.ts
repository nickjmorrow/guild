import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.ts";
import { parseLedger, companyOf } from "./ledger.ts";

// A made-up ledger in the same shape as a real one (bulleted markdown, `## ` sections, `### ` roles).
const LEDGER = [
  "- ## Experience",
  "  - ### Acme Analytics — Senior Software Engineer (Remote)",
  "    - Built the nightly billing export.",
  "  - ### Globex --- Senior Software Engineer (Remote)",
  "    - Led the design system.",
  "  - ### Initech — Software Engineer (Austin, TX)",
  "    - Moved the app to React.",
  "  - ### Hooli (Initech Labs) — Quality Engineer (Austin, TX)",
  "    - Automated the regression suite.",
  "- ## Skills & tools",
  "  - TypeScript, Python, RTK Query",
  "- ## Portfolio projects",
  "  - A React component library",
  "- ## Trailmap (route planner)",
  "  - Plans walking routes.",
  "- ## Ledgerly",
  "  - A double-entry ledger service.",
  "- ## Corrections to propagate",
  "  - Fix the dates on the resume.",
].join("\n");
const PROJECTS = ["Trailmap", "Ledgerly"];

test("parseLedger finds the experience roles", () => {
  const l = parseLedger(LEDGER, PROJECTS);
  const companies = l.roles.map((r) => r.company);
  for (const c of ["Acme Analytics", "Globex", "Initech", "Hooli"]) assert.ok(companies.includes(c), c);
  assert.ok(l.roles.find((r) => r.company === "Hooli")!.heading.includes("Initech Labs"));
  assert.match(l.roles.find((r) => r.company === "Acme Analytics")!.text, /nightly billing export/);
});

test("parseLedger skillsText and Portfolio role", () => {
  const l = parseLedger(LEDGER, PROJECTS);
  assert.match(l.skillsText, /TypeScript/);
  assert.match(l.skillsText, /RTK Query/);
  assert.doesNotMatch(l.skillsText, /Acme Analytics —/);
  const p = l.roles.find((r) => r.company === "Portfolio")!;
  assert.ok(p, "Portfolio role");
  assert.match(p.text, /Trailmap/);
  assert.match(p.text, /Ledgerly/);
  assert.doesNotMatch(p.text, /Corrections to propagate/);
});

test("parseLedger without project names keeps only the Portfolio projects section", () => {
  const p = parseLedger(LEDGER).roles.find((r) => r.company === "Portfolio")!;
  assert.match(p.text, /component library/);
  assert.doesNotMatch(p.text, /Trailmap/);
});

test("companyOf handles separators and parentheses", () => {
  assert.equal(companyOf("Globex --- Senior Software Engineer (Remote)"), "Globex");
  assert.equal(companyOf("Hooli (Initech Labs) — SQE (Austin, TX)"), "Hooli");
});

test("loadConfig defaults without config.local.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "apply-cfg-"));
  copyFileSync(join(import.meta.dirname, "..", "config.json"), join(dir, "config.json"));
  const c = loadConfig(dir);
  assert.equal(c.token, "");
  assert.equal(c.extensionId, "");
  assert.equal(c.port, 4317);
  assert.equal(c.profileDir, join(dir, "profile"));
  assert.ok(c.guildDir.startsWith("/") && !c.guildDir.includes("~"));
  rmSync(dir, { recursive: true });
});
