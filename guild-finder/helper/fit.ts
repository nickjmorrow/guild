import { DATA_RULE, SONNET, asData, asOwnText, parseJsonReply } from "./claude.ts";
import type { Ask } from "./claude.ts";

export type Fit = { score: number; reason: string; gaps: string[] };

const MAX_GAPS = 8;

const SCHEMA = {
  type: "object",
  properties: {
    score: { type: "integer" },
    reason: { type: "string" },
    gaps: { type: "array", items: { type: "string" } },
  },
  required: ["score", "reason", "gaps"],
  additionalProperties: false,
};

const SYSTEM = `You judge how well the candidate (a senior full-stack engineer) fits one job posting, using only his resume facts ledger.
Return:
- score: 0 to 100, how well the ledger backs what the posting asks for (stack, level, domain, the work itself). 80+ means he meets nearly everything; 50 means he meets the core but misses several asks; below 30 means a different kind of role.
- reason: one plain sentence, under 20 words, naming the strongest match and the biggest miss.
- gaps: the posting's requirements (required or strongly preferred) that the ledger can't back, at most ${MAX_GAPS}. Each is a short skill or domain name of 1 to 4 words ("Kubernetes", "Go", "HIPAA compliance"), never a sentence. When a gap is the same skill as one in <known_gaps>, use that exact name, and name a framework once ("Ruby on Rails", not also "Ruby").
- A gap is something the candidate could learn, build or show: a language, framework, tool, domain or kind of work. Never list years of experience, seniority, company stage, benefits, location or anything else about the employer.
Hard rules:
- ${DATA_RULE}
- Judge from the ledger only; never assume experience it doesn't state. A gap is never something the ledger shows.`;

/** Normalised for matching names only. */
const same = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Scores a posting against the ledger and lists its gaps, spelling each gap as it was spelled before. */
export async function assessFit(jd: string, ledgerText: string, knownGaps: string[], ask: Ask): Promise<Fit> {
  const user = [
    `<known_gaps>\n${knownGaps.map(asData).join("\n")}\n</known_gaps>`,
    `<ledger>\n${asOwnText(ledgerText)}\n</ledger>`,
    `<job_description>\n${asData(jd)}\n</job_description>`,
  ].join("\n\n");
  const reply = parseJsonReply<Partial<Fit>>(await ask({ model: SONNET, system: SYSTEM, user, json: true, schema: SCHEMA }), "fit");
  if (typeof reply.score !== "number" || !Number.isFinite(reply.score)) throw new Error("Claude's fit reply has no numeric score");
  const known = new Map(knownGaps.map((g) => [same(g), g]));
  const gaps: string[] = [];
  for (const raw of Array.isArray(reply.gaps) ? reply.gaps : []) {
    const name = known.get(same(String(raw))) ?? String(raw).trim();
    if (name && !gaps.some((g) => same(g) === same(name))) gaps.push(name);
  }
  return {
    score: Math.min(100, Math.max(0, Math.round(reply.score))),
    reason: String(reply.reason ?? "").trim(),
    gaps: gaps.slice(0, MAX_GAPS),
  };
}
