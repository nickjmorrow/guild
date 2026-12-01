import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resumeBasename } from "../config.ts";
import { BUILD_TIMEOUT_MS, DOCKER, buildPdf, dockerFailure } from "./build.ts";

const cfg = loadConfig();
const texPath = join(cfg.resumeDir, "main.tex");
const hasDocker = spawnSync(DOCKER, ["image", "inspect", "texlive/texlive:latest"]).status === 0;
const skip = !hasDocker ? "Docker or the texlive/texlive image isn't available" : existsSync(texPath) ? false : "main.tex missing";
const hasPdftotext = spawnSync("pdftotext", ["-v"]).status === 0;

test("buildPdf lays out the base resume exactly like the user's own resume PDF", { skip: skip || (!hasPdftotext && "pdftotext missing"), timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-build-"));
  try {
    const { pdfPath } = await buildPdf(readFileSync(texPath, "utf8"), dir);
    const text = (pdf: string) => spawnSync("pdftotext", ["-layout", pdf, "-"], { encoding: "utf8" }).stdout;
    assert.equal(text(pdfPath), text(join(cfg.resumeDir, `${resumeBasename(cfg.profileDir)}.pdf`)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dockerFailure explains a Docker that isn't running, and passes TeX errors through", () => {
  assert.match(dockerFailure("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?"), /OrbStack/);
  assert.match(dockerFailure("spawn /usr/local/bin/docker ENOENT"), /OrbStack/);
  assert.match(dockerFailure("! Undefined control sequence."), /Undefined control sequence/);
});

test("buildPdf builds the full base resume to 2 pages", { skip, timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-build-"));
  try {
    const { pdfPath, pages } = await buildPdf(readFileSync(texPath, "utf8"), dir);
    assert.equal(pages, 2);
    assert.ok(existsSync(pdfPath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildPdf rejects a resume that spills past one page", { skip, timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-build-"));
  try {
    const extra = Array.from({ length: 40 }, (_, i) => `\\item Extra filler bullet number ${i} with enough words to occupy a line.`).join("\n");
    const tex = readFileSync(texPath, "utf8").replace("\\end{itemize}", `${extra}\n\\end{itemize}`);
    await assert.rejects(buildPdf(tex, dir), /must be at most 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("buildPdf saves the tex as given and the PDF under the resume name", { skip, timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-build-"));
  try {
    const base = readFileSync(texPath, "utf8");
    const { pdfPath } = await buildPdf(base, dir, 2, "jane-doe-resume");
    assert.equal(pdfPath, join(dir, "jane-doe-resume.pdf"));
    assert.equal(readFileSync(join(dir, "jane-doe-resume.tex"), "utf8"), base);
    assert.ok(existsSync(join(dir, "resume.cls")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a build gets 180 s (OrbStack may have to start first)", () => {
  assert.equal(BUILD_TIMEOUT_MS, 180_000);
});

test("labelRoles labels each role heading in order and changes nothing else", async () => {
  const { labelRoles } = await import("./build.ts");
  const tex = [
    "\\begin{rSubsection}{Acme Analytics}{2022 -- 2026}{Senior Software Engineer}{Remote}",
    "\\item Built things.",
    "\\end{rSubsection}",
    "  \\begin{rSubsection}{Globex}{2020 -- 2022}{Senior Software Engineer}{Remote}",
    "\\end{rSubsection}",
  ].join("\n");
  const out = labelRoles(tex);
  assert.ok(out.includes("{Remote}\\label{gf-role-0}\n\\item Built things."));
  assert.ok(out.includes("{Remote}\\label{gf-role-2}\n"));
  assert.equal(out.replace(/\\label\{gf-role-\d+\}/g, ""), tex);
});

test("rolePagesFromAux reads each role's page in order, with or without hyperref", async () => {
  const { rolePagesFromAux } = await import("./build.ts");
  const aux = "\\relax\n\\newlabel{gf-role-1}{{}{2}}\n\\newlabel{gf-role-0}{{}{1}{}{}{}}\n\\newlabel{other}{{3}{9}}\n";
  assert.deepEqual(rolePagesFromAux(aux), [1, 2]);
});

test("sameLayout needs the same page count and every role on the same page", async () => {
  const { sameLayout } = await import("./build.ts");
  assert.equal(sameLayout({ pages: 2, rolePages: [1, 1, 2] }, { pages: 2, rolePages: [1, 1, 2] }), true);
  assert.equal(sameLayout({ pages: 2, rolePages: [1, 1, 2] }, { pages: 1, rolePages: [1, 1, 2] }), false);
  assert.equal(sameLayout({ pages: 2, rolePages: [1, 1, 2] }, { pages: 2, rolePages: [1, 2, 2] }), false);
  assert.equal(sameLayout({ pages: 2, rolePages: [1, 1] }, { pages: 2, rolePages: [1, 1, 2] }), false);
});

test("labelRoles also labels section headings, in document order", async () => {
  const { labelRoles } = await import("./build.ts");
  const tex = "\\begin{rSection}{Experience}\n\\begin{rSubsection}{A}{1}{2}{3}\n\\end{rSubsection}\n\\end{rSection}\n\\begin{rSection}{Skills}\n";
  const out = labelRoles(tex);
  assert.ok(out.startsWith("\\begin{rSection}{Experience}\\label{gf-role-0}\n\\begin{rSubsection}{A}{1}{2}{3}\\label{gf-role-1}"));
  assert.ok(out.includes("\\begin{rSection}{Skills}\\label{gf-role-3}"));
});

test("labelRoles also labels where each role ends, so a role split across pages is caught", async () => {
  const { labelRoles } = await import("./build.ts");
  const tex = "\\begin{rSubsection}{A}{1}{2}{3}\n\\item One.\n  \\end{rSubsection}\n\\begin{rSection}{Skills}\n";
  const out = labelRoles(tex);
  assert.ok(out.includes("{3}\\label{gf-role-0}\n\\item One.\n  \\label{gf-role-1}\\end{rSubsection}"));
  assert.ok(out.includes("\\begin{rSection}{Skills}\\label{gf-role-2}"));
});
