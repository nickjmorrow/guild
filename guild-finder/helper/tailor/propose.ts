import { DATA_RULE, OPUS, asAttr, asData, asOwnText, parseJsonReply } from "../claude.ts";
import type { Ask } from "../claude.ts";
import type { Ledger } from "../ledger.ts";
import { applyPlan, planFromTex, portfolioHeadings } from "./tex.ts";
import type { Rejection, TailorPlan } from "./types.ts";
import { norm, validatePlan } from "./validate.ts";

export type RoleDiff = { company: string; before: string[]; after: string[] };

const strings = { type: "array", items: { type: "string" } };
const PLAN_SCHEMA = {
  type: "object",
  properties: {
    roles: {
      type: "array",
      items: {
        type: "object",
        properties: {
          company: { type: "string" },
          bullets: {
            type: "array",
            items: {
              type: "object",
              properties: { text: { type: "string" }, source: { type: "string" } },
              required: ["text", "source"],
              additionalProperties: false,
            },
          },
        },
        required: ["company", "bullets"],
        additionalProperties: false,
      },
    },
    skills: {
      type: "object",
      properties: { languages: strings, technologies: strings },
      required: ["languages", "technologies"],
      additionalProperties: false,
    },
  },
  required: ["roles", "skills"],
  additionalProperties: false,
};

function portfolioRule(headings: string[], count: number): string {
  if (!count) return "";
  const names = headings.length === count ? ` (${headings.join(", ")}, in that order)` : "";
  return `\n- Portfolio is fixed: exactly ${count} bullet${count === 1 ? "" : "s"}, one per project${names}, each under its own heading. You may reword a Portfolio bullet from its own project's sources, but never reorder, add, merge or drop them.`;
}

function system(excluded: string[], portfolio = ""): string {
  return `You tailor the candidate's resume (senior full-stack engineer) to one job description.
You get his base resume bullets per company (each with its source), the job description, and his resume facts ledger.
You may, per company: reorder bullets, reword them toward the job's language, swap in facts from that company's ledger section, and drop weak ones (at most 6 bullets per company). You may reorder the skills lists, and add a skill only if the ledger or base lists it.
Hard rules:
- ${DATA_RULE}
- Every bullet's "source" must be a verbatim quote (copied exactly, at least a full clause) from that company's ledger section or from its base bullet. The bullet must not claim anything the source doesn't say.
- Never invent or change a number, percentage, team size, duration or result. Use only numbers that appear in the source.
- Keep the company names exactly as given. Don't add companies.
- Never mention any of these terms: ${excluded.length ? excluded.join(", ") : "(none)"}.
- Keep the base resume's punctuation exactly, including --- em dashes (TeX). Don't turn them into commas, parentheses or hyphens, and don't add new ones.
- Reuse a base bullet verbatim (same text, same punctuation) unless a change is needed for this job. Only reword when it helps the match.
- Keep bullets about as long as the base ones.${portfolio}
Return the whole plan: every company you keep, with its full bullet list in order, and both skills lists.`;
}

function userPrompt(jd: string, ledger: Ledger, base: TailorPlan, headings: string[] = []): string {
  const bullets = base.roles
    .map((r) => {
      const project = (i: number) => (r.company === "Portfolio" && headings[i] ? `  project: ${asOwnText(headings[i])}\n` : "");
      const items = r.bullets.map((b, i) => `- text: ${asOwnText(b.text)}\n${project(i)}  source: ${asOwnText(b.source)}`).join("\n");
      return `<company name="${asAttr(r.company)}">\n${items}\n</company>`;
    })
    .join("\n");
  const roles = ledger.roles.map((r) => `<ledger_role company="${asAttr(r.company)}">\n${asOwnText(r.text)}\n</ledger_role>`).join("\n");
  return [
    `<base_bullets>\n${bullets}\n</base_bullets>`,
    `<base_skills>\nLanguages: ${base.skills.languages.join(", ")}\nTechnologies: ${base.skills.technologies.join(", ")}\n</base_skills>`,
    `<ledger_skills>\n${asOwnText(ledger.skillsText)}\n</ledger_skills>`,
    `<ledger_roles>\n${roles}\n</ledger_roles>`,
    `<job_description>\n${asData(jd)}\n</job_description>`,
  ].join("\n\n");
}

/** Plain text of a TeX bullet, for showing in the diff only. */
export function texToDisplay(s: string): string {
  return s.replace(/\\([%#&$_])/g, "$1").replace(/---/g, "—");
}

function assertPlanShape(p: unknown): asserts p is TailorPlan {
  const plan = p as TailorPlan | null;
  const fail = (what: string) => {
    throw new Error(`Claude's tailor plan is malformed: ${what}`);
  };
  if (!plan || typeof plan !== "object") fail("not an object");
  if (!Array.isArray(plan!.roles)) fail("roles is not an array");
  for (const r of plan!.roles) {
    if (!r || typeof r.company !== "string") fail("a role has no company");
    if (!Array.isArray(r.bullets)) fail(`bullets for ${r.company} is not an array`);
    for (const b of r.bullets) if (!b || typeof b.text !== "string" || typeof b.source !== "string") fail(`a bullet for ${r.company} lacks text or source`);
  }
  if (!plan!.skills || !Array.isArray(plan!.skills.languages) || !Array.isArray(plan!.skills.technologies)) {
    fail("skills.languages and skills.technologies must be arrays");
  }
}

const H2_LINE = /^\s*- ## /m;

/** Which base Portfolio project (index) a bullet is about, or -1 when it can't be told: its source quotes
 *  that project's base bullet, or names its heading, or sits in a ledger section titled with it. */
function projectOf(b: TailorPlan["roles"][number]["bullets"][number], baseItems: string[], headings: string[], ledger: Ledger): number {
  const src = norm(b.source);
  if (!src) return -1;
  const fromBase = baseItems.findIndex((t) => norm(t).includes(src));
  if (fromBase >= 0) return fromBase;
  const named = (text: string) => {
    const hits = headings.map((h, i) => (h && norm(text).includes(norm(h)) ? i : -1)).filter((i) => i >= 0);
    return hits.length === 1 ? hits[0] : -1;
  };
  const bySource = named(b.source);
  if (bySource >= 0) return bySource;
  const pf = ledger.roles.find((r) => r.company === "Portfolio")?.text ?? "";
  for (const chunk of pf.split(H2_LINE)) {
    if (!norm(chunk).includes(src)) continue;
    const byTitle = named(chunk.split("\n")[0]);
    if (byTitle >= 0) return byTitle;
  }
  return named(b.text);
}

/**
 * Ruling R27: Portfolio is fixed-order, exactly one bullet per base project (each sits under its own
 * heading, and applyPlan writes items in order). A Portfolio role with the wrong count, or whose bullets
 * can't be lined up with their headings, is dropped into `rejected`, so the base Portfolio is kept.
 * A full reorder that can be told apart is put back in base order.
 */
export function checkPortfolio(plan: TailorPlan, baseTex: string, ledger: Ledger): { plan: TailorPlan; rejected: Rejection[] } {
  const baseItems =
    planFromTex(baseTex)
      .roles.find((r) => r.company === "Portfolio")
      ?.bullets.map((b) => b.text) ?? [];
  const role = plan.roles.find((r) => r.company === "Portfolio");
  if (!role || !baseItems.length) return { plan, rejected: [] };
  const headings = portfolioHeadings(baseTex);
  const names = headings.length ? ` (${headings.join(", ")})` : "";
  const drop = (reason: string) => ({
    plan: { ...plan, roles: plan.roles.filter((r) => r !== role) },
    rejected: [{ item: "Portfolio", reason: `${reason}; kept the base Portfolio` }],
  });
  const n = baseItems.length;
  if (role.bullets.length !== n) {
    return drop(`Portfolio needs exactly ${n} bullet${n === 1 ? "" : "s"}, one per project${names}, got ${role.bullets.length}`);
  }
  const idx = role.bullets.map((b) => projectOf(b, baseItems, headings, ledger));
  if (idx.every((j, i) => j === i || j === -1)) return { plan, rejected: [] };
  const isPermutation = idx.every((j) => j >= 0) && new Set(idx).size === n;
  if (!isPermutation) return drop(`Portfolio bullets don't line up with their project headings${names}`);
  const aligned = { ...role, bullets: role.bullets.map((_, pos) => role.bullets[idx.indexOf(pos)]) };
  return { plan: { ...plan, roles: plan.roles.map((r) => (r === role ? aligned : r)) }, rejected: [] };
}

export async function proposeTailor(
  jd: string,
  ledger: Ledger,
  baseTex: string,
  excluded: string[],
  ask: Ask,
): Promise<{ plan: TailorPlan; rejected: Rejection[]; diff: RoleDiff[] }> {
  const base = planFromTex(baseTex);
  const headings = portfolioHeadings(baseTex);
  const pfCount = base.roles.find((r) => r.company === "Portfolio")?.bullets.length ?? 0;
  const reply = await ask({
    model: OPUS,
    system: system(excluded, portfolioRule(headings, pfCount)),
    user: userPrompt(jd, ledger, base, headings),
    json: true,
    schema: PLAN_SCHEMA,
  });
  const proposed = parseJsonReply(reply, "tailor");
  assertPlanShape(proposed);
  const validated = validatePlan(proposed, ledger, baseTex, excluded);
  const portfolio = checkPortfolio(validated.plan, baseTex, ledger);
  const plan = portfolio.plan;
  const rejected = [...validated.rejected, ...portfolio.rejected];
  // The diff is read back from the TeX that will be built, so what the candidate approves is what he gets.
  const built = planFromTex(applyPlan(baseTex, plan));
  const diff = base.roles.map((b) => {
    const before = b.bullets.map((x) => texToDisplay(x.text));
    const after = built.roles.find((r) => r.company === b.company)?.bullets.map((x) => texToDisplay(x.text)) ?? before;
    return { company: b.company, before, after };
  });
  return { plan, rejected, diff };
}

/** About how many characters fit on one resume line (Roboto 10pt across the page), for Claude's sense of length. */
const LINE_CHARS = 105;

function shortenRule(why: string): string {
  return `

This time you are shortening a tailored plan you already wrote, not starting over. Built as a PDF, it ${why}. Return the whole plan again, saving at least one line:
- Tighten the wording of bullets that run just past a line break first (a line holds about ${LINE_CHARS} characters; chars="..." gives each bullet's length), then any bullet that's longer than its base version.
- Prefer shortening bullets you reworded or added over base bullets kept as they were. Drop the weakest bullet you added only if tighter wording can't save the line.
- Keep each bullet's "source" exactly as given, and keep every claim, number and name true to it. Shorter, never different.`;
}

function shortenPrompt(plan: TailorPlan, ledger: Ledger, base: TailorPlan): string {
  const roles = plan.roles
    .map((r) => {
      const items = r.bullets.map((b) => `- text (chars="${texToDisplay(b.text).length}"): ${asOwnText(b.text)}\n  source: ${asOwnText(b.source)}`).join("\n");
      return `<company name="${asAttr(r.company)}">\n${items}\n</company>`;
    })
    .join("\n");
  const baseRoles = base.roles
    .map((r) => `<company name="${asAttr(r.company)}">\n${r.bullets.map((b) => `- (chars="${texToDisplay(b.text).length}") ${asOwnText(b.text)}`).join("\n")}\n</company>`)
    .join("\n");
  const ledgerRoles = ledger.roles.map((r) => `<ledger_role company="${asAttr(r.company)}">\n${asOwnText(r.text)}\n</ledger_role>`).join("\n");
  return [
    `<tailored_plan>\n${roles}\n</tailored_plan>`,
    `<skills>\nLanguages: ${plan.skills.languages.join(", ")}\nTechnologies: ${plan.skills.technologies.join(", ")}\n</skills>`,
    `<base_bullets>\n${baseRoles}\n</base_bullets>`,
    `<ledger_roles>\n${ledgerRoles}\n</ledger_roles>`,
  ].join("\n\n");
}

/** A tailored plan whose PDF ran long (`why` says how), rewritten tighter by Claude and checked by the same rules
 *  as the first tailoring: sources quoted from the ledger or base, no new numbers, Portfolio fixed. */
export async function shortenTailor(plan: TailorPlan, why: string, ledger: Ledger, baseTex: string, excluded: string[], ask: Ask): Promise<TailorPlan> {
  const base = planFromTex(baseTex);
  const headings = portfolioHeadings(baseTex);
  const pfCount = base.roles.find((r) => r.company === "Portfolio")?.bullets.length ?? 0;
  const reply = await ask({
    model: OPUS,
    system: system(excluded, portfolioRule(headings, pfCount)) + shortenRule(why),
    user: shortenPrompt(plan, ledger, base),
    json: true,
    schema: PLAN_SCHEMA,
  });
  const proposed = parseJsonReply(reply, "shorten");
  assertPlanShape(proposed);
  return checkPortfolio(validatePlan(proposed, ledger, baseTex, excluded).plan, baseTex, ledger).plan;
}
