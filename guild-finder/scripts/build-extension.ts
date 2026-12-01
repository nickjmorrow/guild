// Builds extension/manifest.json (gitignored) from the tracked extension/manifest.base.json plus the
// optional "extraJobSiteMatches" list in config.local.json: match patterns of company careers sites that
// embed a Greenhouse application form natively (for example "https://careers.example.com/jobs/*").
// Each pattern is added to host_permissions and to the content script's matches.
// Run it with `npm run build:extension` after changing config.local.json, then reload the extension.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

type Manifest = { host_permissions: string[]; content_scripts: { matches: string[]; [key: string]: unknown }[]; [key: string]: unknown };

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The base manifest with the extra match patterns merged in (each listed once, base order first). */
export function buildManifest(base: Manifest, extraMatches: string[] = []): Manifest {
  for (const m of extraMatches) {
    if (typeof m !== "string" || !/^https:\/\/[^/]+\/.*$/.test(m))
      throw new Error(`extraJobSiteMatches: "${m}" is not an https match pattern like "https://careers.example.com/jobs/*"`);
  }
  const add = (list: string[]) => [...new Set([...list, ...extraMatches])];
  const manifest = structuredClone(base);
  manifest.host_permissions = add(base.host_permissions);
  manifest.content_scripts[0].matches = add(base.content_scripts[0].matches);
  return manifest;
}

/** Writes extension/manifest.json for the repo at `dir` (default: this repo's guild-finder folder). */
export function writeManifest(dir: string = root) {
  const base = JSON.parse(readFileSync(join(dir, "extension", "manifest.base.json"), "utf8"));
  const localFile = join(dir, "config.local.json");
  const local = existsSync(localFile) ? JSON.parse(readFileSync(localFile, "utf8")) : {};
  const manifest = buildManifest(base, local.extraJobSiteMatches ?? []);
  writeFileSync(join(dir, "extension", "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const m = writeManifest();
  console.log(`extension/manifest.json written (${m.content_scripts[0].matches.length} match patterns)`);
}
