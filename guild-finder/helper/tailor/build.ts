import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resumeBasename } from "../config.ts";

export const BUILD_TIMEOUT_MS = 180_000;
/** OrbStack's docker, by full path: the LaunchAgent's PATH doesn't include /usr/local/bin. */
export const DOCKER = "/usr/local/bin/docker";
/** The TeX Live image the user builds his own resume with (pdfTeX), so tailored PDFs come out the same: same Roboto
 *  Type 1 fonts and the same microtype font expansion, which XeTeX/Tectonic can't do. */
const TEX_IMAGE = "texlive/texlive:latest";

/** A failed build's message: Docker that isn't running gets a plain explanation, TeX errors pass through. */
export function dockerFailure(stderr: string): string {
  if (/Cannot connect to the Docker daemon|docker daemon running|ENOENT/i.test(stderr)) {
    return "Couldn't build the resume: Docker isn't running (open OrbStack)";
  }
  return `pdflatex failed: ${stderr.trim().split("\n").slice(-5).join("\n")}`;
}

export function countPages(pdf: Buffer): number {
  return (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
}

export type Layout = { pages: number; rolePages: number[] };

// A section or role heading (label goes after it), or the end of a role (label goes before it).
const ROLE_MARK = /^(\s*\\begin\{(?:rSection\}\{[^}]*\}|rSubsection\}(?:\{[^}]*\}){4}))|^(\s*)(\\end\{rSubsection\})/gm;

/** Mark where each section and role starts and where each role ends, so the .aux file records the page of each:
 *  a role that ends on a later page than in the base resume has bullets spilling past the break. */
export function labelRoles(tex: string): string {
  let n = 0;
  return tex.replace(ROLE_MARK, (_all, heading?: string, indent?: string, end?: string) =>
    heading !== undefined ? `${heading}\\label{gf-role-${n++}}` : `${indent}\\label{gf-role-${n++}}${end}`,
  );
}

export function rolePagesFromAux(aux: string): number[] {
  const pages: number[] = [];
  for (const m of aux.matchAll(/\\newlabel\{gf-role-(\d+)\}\{\{[^}]*\}\{(\d+)\}/g)) pages[Number(m[1])] = Number(m[2]);
  return pages;
}

/** Same page count and every role starting on the same page: the tailored resume breaks where the base one does. */
export function sameLayout(a: Layout, b: Layout): boolean {
  return a.pages === b.pages && a.rolePages.length === b.rolePages.length && a.rolePages.every((p, i) => p === b.rolePages[i]);
}

/** Save the tex and resume.cls in outDir, build a copy marked with role labels in a temp dir with pdflatex in
 *  Docker, put the PDF in outDir, and require at most maxPages pages. */
export async function buildPdf(
  tex: string,
  outDir: string,
  maxPages: number = loadConfig().maxPages,
  basename: string = resumeBasename(loadConfig().profileDir),
): Promise<{ pdfPath: string; pages: number; rolePages: number[] }> {
  mkdirSync(outDir, { recursive: true });
  const cls = join(loadConfig().resumeDir, "resume.cls");
  copyFileSync(cls, join(outDir, "resume.cls"));
  writeFileSync(join(outDir, `${basename}.tex`), tex);
  const buildDir = mkdtempSync(join(tmpdir(), "guild-finder-tex-"));
  try {
    return await buildInDocker(tex, buildDir, cls, outDir, maxPages, basename);
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }
}

async function buildInDocker(tex: string, buildDir: string, cls: string, outDir: string, maxPages: number, basename: string) {
  copyFileSync(cls, join(buildDir, "resume.cls"));
  // The labels only record pages in the .aux file; they don't move anything (checked against the real PDF).
  writeFileSync(join(buildDir, `${basename}.tex`), labelRoles(tex));
  const args = ["run", "--rm", "-v", `${buildDir}:/work`, "-w", "/work", TEX_IMAGE, "pdflatex", "-interaction=nonstopmode", "-halt-on-error", `${basename}.tex`];
  await new Promise<void>((resolve, reject) => {
    execFile(DOCKER, args, { timeout: BUILD_TIMEOUT_MS }, (err, stdout, stderr) => {
      if (!err) return resolve();
      const timedOut = (err as { killed?: boolean }).killed;
      reject(new Error(timedOut ? "pdflatex in Docker timed out" : dockerFailure(`${stderr}\n${stdout}\n${err.message}`)));
    });
  });
  const builtPdf = join(buildDir, `${basename}.pdf`);
  const log = readFileSync(join(buildDir, `${basename}.log`), "latin1");
  const logged = /Output written on [^\n(]*\((\d+) pages?/.exec(log)?.[1];
  const pages = logged ? Number(logged) : countPages(readFileSync(builtPdf));
  if (pages > maxPages) throw new Error(`Resume is ${pages} pages; must be at most ${maxPages}`);
  const pdfPath = join(outDir, `${basename}.pdf`);
  copyFileSync(builtPdf, pdfPath);
  const rolePages = rolePagesFromAux(readFileSync(join(buildDir, `${basename}.aux`), "latin1"));
  return { pdfPath, pages, rolePages };
}
