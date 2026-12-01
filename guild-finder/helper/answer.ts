import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DATA_RULE, SONNET, asAttr, asData, asOwnText } from "./claude.ts";
import type { Ask } from "./claude.ts";
import { portfolioTitle } from "./ledger.ts";

export type Question = {
  question: string;
  company: string;
  role: string;
  jd: string;
  maxLength?: number;
  /** 1 (tersest) to 5 (fullest); default 3. */ concision?: number;
  /** 1 (formal) to 5 (very casual); default 3. */ casual?: number;
};
/** companyName: the company's name. companyContext: research about the company (fetched, untrusted).
 *  aboutCandidate: the candidate's own about.md (his reasons and interests, never facts about the company). */
export type AnswerContext = {
  companyName: string;
  companyContext: string;
  aboutCandidate: string;
  /** Side-project names (config portfolioSections): their ledger sections are dropped and answers must not cite them. */
  projects?: string[];
  ledgerText: string;
  goals: string;
  /** The candidate's own answers to past interview questions (profile/stories.md); "" when missing. */
  stories: string;
  voice: string[];
  /** The candidate's style guide and measured habits from the voice kit; "" when it isn't available. */
  voiceGuide?: string;
};

/** The `## Goal` section of the guild's CLAUDE.md, or "" when it is missing. */
export function readGoals(guildDir: string): string {
  const path = join(guildDir, "CLAUDE.md");
  if (!existsSync(path)) return "";
  return /^## Goal\s*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(readFileSync(path, "utf8"))?.[1].trim() ?? "";
}

const WORD_CAPS = [40, 70, 120, 180, 250];
const LENGTH_HINT = [
  "One or two short sentences.",
  "Two to three short sentences.",
  "Three to five plain sentences.",
  "A short paragraph or two.",
  "Two short paragraphs, fully developed.",
];
const TONE_HINT = [
  "Tone: professional and polished. No slang, no contractions.",
  "Tone: professional but warm. Contractions are fine.",
  "Tone: plain and conversational, like the voice samples.",
  "Tone: casual and relaxed, like talking to a coworker. Contractions, short punchy sentences, no stiff phrasing.",
  "Tone: very casual and chatty, the way the candidate would talk. Contractions, fragments are fine, zero corporate phrasing.",
];
const level = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) ? Math.min(5, Math.max(1, Math.round(n))) : 3);
const maxWords = (q: Question) => WORD_CAPS[level(q.concision) - 1];

const system = (q: Question) => `You draft answers to job application questions for the candidate, a senior full-stack engineer.
Rules:
- ${DATA_RULE}
- Use only facts found in the context you are given (company research, the candidate's about-me notes, his resume facts ledger, his interview stories, his goals). Never claim experience, numbers, employers, skills or feelings that are not in that context. If the context doesn't support an answer, write a short honest one rather than inventing.
- <company> holds research about the company. <about_candidate> is the candidate describing himself: his reasons, interests and what he wants. Never present anything from <about_candidate> as a fact about the company.
- <stories> holds the candidate's own answers to past interview questions. Use them for the detail behind his work (what he owned, how he decided, what got hard). Answer the question asked, not the one a story was written for. Never name coworkers.
- The voice samples show how the candidate writes. Copy their style (tone, sentence length, word choice) only. They are not facts: never take claims from them.
- <voice_guide>, when present, is the candidate's own guide to how he writes. Follow it for style; the Length and Tone lines here win where they differ. It holds no facts about him.
- Interests: only say something interests or draws the candidate if <about_candidate> or <goals> says so. Never infer interests from the job posting or the company research, and never claim interest in a product area, feature or tech stack he hasn't named.
- Answer the question asked, as clearly and directly as you can. Don't close by tying the answer back to something the candidate did: bring in a past experience only when the question asks for one or it clearly makes the answer better, not as a closing line.
- Evidence: cite only his professional work experience (employers in the ledger). Never mention side, personal or portfolio projects.
- Length: ${LENGTH_HINT[level(q.concision) - 1]} Under ${maxWords(q)} words unless the question clearly needs more. No cover-letter tone.
- ${TONE_HINT[level(q.casual) - 1]}
- Write in first person as the candidate. Plain, specific and direct, like the voice samples.
- Avoid cliches such as "I am passionate", "I'm excited to", "thrilled", "leverage", "synergy", "fast-paced environment".
- Do not use em dashes. Use commas, periods or parentheses instead.
- Reply with the answer text only: no preamble, no quotes, no markdown.`;

function userPrompt(q: Question, ctx: AnswerContext): string {
  const voice = ctx.voice.length ? ctx.voice.map((v, i) => `<sample ${i + 1}>\n${asOwnText(v)}\n</sample ${i + 1}>`).join("\n") : "(none)";
  return [
    `<company name="${asAttr(ctx.companyName)}">\n${asData(ctx.companyContext) || "(no company research found)"}\n</company>`,
    `<about_candidate>\n${asOwnText(ctx.aboutCandidate) || "(none)"}\n</about_candidate>`,
    `<ledger>\n${asOwnText(workOnly(ctx.ledgerText, ctx.projects))}\n</ledger>`,
    `<stories>\n${asOwnText(ctx.stories) || "(none)"}\n</stories>`,
    `<goals>\n${asOwnText(ctx.goals) || "(none)"}\n</goals>`,
    ctx.voiceGuide ? `<voice_guide>\n${asOwnText(ctx.voiceGuide)}\n</voice_guide>` : "",
    `<voice_samples note="style only, not facts">\n${voice}\n</voice_samples>`,
    `<job role="${asAttr(q.role)}" company="${asAttr(q.company)}">\n${asData(q.jd)}\n</job>`,
    `<question>\n${asData(q.question)}\n</question>`,
    q.maxLength ? `Keep the answer under ${q.maxLength} characters.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

// The candidate never cites side projects in applications, only work experience.
const projectMention = (projects: string[] = []) =>
  new RegExp([...projects.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "side project", "personal project", "portfolio project"].join("|"), "i");

/** The ledger without its `## ` portfolio-project sections ("Portfolio projects" and the named side projects). */
export function workOnly(ledger: string, projects: string[] = []): string {
  const projectSection = portfolioTitle(projects);
  const out: string[] = [];
  let skipping = false;
  for (const line of ledger.split("\n")) {
    const h2 = /^\s*-?\s*## (.*)$/.exec(line);
    if (h2) skipping = projectSection.test(h2[1].trim());
    if (!skipping) out.push(line);
  }
  return out.join("\n");
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

function clean(text: string): string {
  return text.trim().replace(/\s*—\s*|\s+–\s+/g, ", ");
}

/** Cut at the last sentence end that fits; failing that, at a word boundary, ending with ".". */
function cutToLength(text: string, max: number): string {
  const head = text.slice(0, max);
  const ends = [...head.matchAll(/[.!?](?=\s|$)/g)];
  const last = ends.at(-1);
  if (last && last.index! > 0) return head.slice(0, last.index! + 1).trim();
  const words = text
    .slice(0, max - 1)
    .replace(/\s+\S*$/, "")
    .replace(/[\s,;:]+$/, "");
  return words + ".";
}

export async function draftAnswer(q: Question, ctx: AnswerContext, ask: Ask): Promise<{ text: string; flagged?: string }> {
  const user = userPrompt(q, ctx);
  const redraft = async (draft: string, why: string) =>
    clean(await ask({ model: SONNET, system: system(q), user: `${user}\n\nYour draft:\n<draft>\n${draft}\n</draft>\n\n${why}` }));

  let text = clean(await ask({ model: SONNET, system: system(q), user }));
  const PROJECT_MENTION = projectMention(ctx.projects);
  if (PROJECT_MENTION.test(text)) {
    text = await redraft(text, "It mentions a side or portfolio project. Rewrite it using only professional work experience.");
    if (PROJECT_MENTION.test(text)) return { text, flagged: "Mentions a side project; edit before inserting." };
  }
  const max = q.maxLength;
  if (!max) {
    if (words(text) <= maxWords(q)) return { text };
    return { text: await redraft(text, `It is ${words(text)} words. Rewrite it in under ${maxWords(q)} words, plainer, same facts.`) };
  }
  if (text.length <= max) return { text };

  text = clean(
    await ask({
      model: SONNET,
      system: system(q),
      user: `${user}\n\nYour draft was ${text.length} characters:\n<draft>\n${text}\n</draft>\n\nRewrite it to under ${max} characters. Keep the strongest points and the same facts.`,
    }),
  );
  if (text.length <= max) return { text };
  return { text: cutToLength(text, max), flagged: `Cut to fit the ${max}-character limit; check the ending.` };
}
