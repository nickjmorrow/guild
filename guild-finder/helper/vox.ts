import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** An optional voice kit CLI (~/Projects/vox, skipped when missing): picks a style guide, habits and samples for one audience. */
export const VOX_CLI = join(homedir(), "Projects", "vox", "scripts", "vox.py");
const VOX_TIMEOUT_MS = 10_000;

export type Voice = { guide: string; samples: string[] };
type Run = (file: string, args: string[]) => string;

const runPython: Run = (file, args) => execFileSync("python3", ["-I", file, ...args], { encoding: "utf8", timeout: VOX_TIMEOUT_MS });

/** The kit's application voice for this question, or the samples in profile/voice when the kit is missing or fails. */
export function readVoice(profileDir: string, question: string, run: Run = runPython, cli = VOX_CLI): Voice {
  if (existsSync(cli)) {
    try {
      const ctx = JSON.parse(run(cli, ["context", "--audience", "application", "--topic", question, "--json"]));
      const habits = (ctx.habits as string[]).map((h) => `- ${h}`).join("\n");
      return { guide: `${ctx.guide}\n\nMeasured habits:\n${habits}`, samples: ctx.samples.map((s: { text: string }) => s.text) };
    } catch (e) {
      console.error(`guild-finder: voice kit failed, using profile/voice: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  const voiceDir = join(profileDir, "voice");
  const samples = existsSync(voiceDir)
    ? readdirSync(voiceDir)
        .filter((f) => f.endsWith(".md"))
        .sort()
        .map((f) => readFileSync(join(voiceDir, f), "utf8"))
    : [];
  return { guide: "", samples };
}
