import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ask } from "./claude.ts";
import type { Config } from "./config.ts";
import { readGoals } from "./answer.ts";
import type { AnswerContext } from "./answer.ts";
import { getCompanyContext } from "./company.ts";
import { readVoice } from "./vox.ts";

export type ContextDeps = { ask: Ask; fetchFn: typeof fetch; cacheDir: string; seenPath?: string; readVoice?: typeof readVoice };

const readText = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** Everything draftAnswer needs about the candidate and the company, shared by the /answer route and the prep worker. */
export function makeAnswerContext(config: Config, deps: ContextDeps) {
  return async (company: string, jobUrl: string, question: string): Promise<AnswerContext> => {
    const voice = (deps.readVoice ?? readVoice)(config.profileDir, question);
    return {
      companyName: company,
      companyContext: await getCompanyContext(company, jobUrl, deps.cacheDir, deps.fetchFn, deps.seenPath ?? join(config.guildDir, "sweeps", "seen.json"), deps.ask),
      aboutCandidate: readText(join(config.profileDir, "about.md")),
      projects: config.portfolioSections,
      ledgerText: readText(config.ledgerPath),
      goals: readGoals(config.guildDir),
      stories: readText(join(config.profileDir, "stories.md")),
      voice: voice.samples,
      voiceGuide: voice.guide,
    };
  };
}
