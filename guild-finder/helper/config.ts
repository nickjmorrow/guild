import { chmodSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type Config = {
  ledgerPath: string;
  resumeDir: string;
  outDir: string;
  profileDir: string;
  guildDir: string;
  guildNotesPath: string;
  excluded: string[];
  /** Ledger `## ` sections that are side projects, not jobs (besides "Portfolio projects"): config.local.json. */
  portfolioSections: string[];
  /** The most a salary question is answered with (salary.ts). */
  salaryCap: number;
  maxPages: number;
  port: 4317;
  token: string;
  extensionId: string;
  /** Nightly copies of guild.db. */
  backupDir: string;
  /** The Apps Script inbox feed's web-app address and key (config.local.json only); empty turns the feed off. */
  inboxUrl: string;
  inboxKey: string;
};

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

export function expandHome(p: string): string {
  if (p === "~") return homedir();
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

function readJson(path: string): Record<string, unknown> {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

/** The tailored resume's file name without extension: "first-last-resume" from profile/profile.json, else "resume". */
export function resumeBasename(profileDir: string): string {
  const profile = readJson(join(profileDir, "profile.json"));
  const name = [profile.firstName, profile.lastName].filter((x) => typeof x === "string" && x.trim()).join(" ");
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug ? `${slug}-resume` : "resume";
}

export function loadConfig(root: string = repoRoot): Config {
  const raw = { ...readJson(join(root, "config.json")), ...readJson(join(root, "config.local.json")) } as Record<string, any>;
  return {
    ledgerPath: expandHome(raw.ledgerPath),
    resumeDir: expandHome(raw.resumeDir),
    outDir: expandHome(raw.outDir),
    profileDir: join(root, "profile"),
    guildDir: expandHome(raw.guildDir ?? "~/Projects/guild"),
    guildNotesPath: expandHome(raw.guildNotesPath),
    excluded: raw.excluded ?? [],
    portfolioSections: raw.portfolioSections ?? [],
    salaryCap: raw.salaryCap ?? 150_000,
    maxPages: raw.maxPages ?? 2,
    port: 4317,
    token: raw.token ?? "",
    extensionId: raw.extensionId ?? "",
    backupDir: expandHome(raw.backupDir ?? "~/Sync/records/guild-finder-backups"),
    inboxUrl: raw.inboxUrl ?? "",
    inboxKey: raw.inboxKey ?? "",
  };
}

/** First run, or a placeholder token copied from config.local.example.json ("replace..."): write a fresh
 *  random token to the gitignored config.local.json. The token is never logged. Returns true when it wrote one. */
export function ensureToken(path: string): boolean {
  const current = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  if (typeof current.token === "string" && current.token && !/^replace/i.test(current.token)) return false;
  writeFileSync(path, JSON.stringify({ ...current, token: randomBytes(24).toString("hex"), extensionId: current.extensionId ?? "" }, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
  return true;
}
