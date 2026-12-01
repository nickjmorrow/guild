import type { Ledger } from "../ledger.ts";
import { planFromTex } from "./tex.ts";
import type { Rejection, TailorPlan } from "./types.ts";

const MAX_BULLETS = 6;
const NUMBER_WORDS = [
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  "thousand",
  "million",
  "dozen",
  "double",
  "triple",
  "half",
  "percent",
];
const NUMBER = /\d+(\.\d+)?\s*(%|\+|x)?/g;

/** Unescape TeX, treat dashes as spaces, collapse whitespace, ignore case. */
export function norm(s: string): string {
  return s
    .replace(/\\([%#&$_])/g, "$1")
    .replace(/---|—/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWord(haystack: string, needle: string): boolean {
  return new RegExp(`(?<!\\w)${escapeRe(needle)}(?!\\w)`, "i").test(haystack);
}

function hasNumber(haystack: string, token: string): boolean {
  return new RegExp(`(?<![\\d.])${escapeRe(token)}(?!\\d|\\.\\d)`).test(haystack);
}

function baseCompanies(tex: string): string[] {
  return [...tex.matchAll(/\\begin\{rSubsection\}\{([^}]*)\}/g)].map((m) => m[1].trim());
}

function baseSkillsText(tex: string): string {
  return /\\begin\{rSection\}\{Skills\}([\s\S]*?)\\end\{rSection\}/.exec(tex)?.[1] ?? "";
}

export function validatePlan(plan: TailorPlan, ledger: Ledger, baseTex: string, excluded: string[]): { plan: TailorPlan; rejected: Rejection[] } {
  const rejected: Rejection[] = [];
  const allowed = new Set([...baseCompanies(baseTex), "Portfolio"]);
  const baseNorm = norm(baseTex);
  const basePlan = planFromTex(baseTex);
  const skillsNorm = norm(ledger.skillsText) + "\n" + norm(baseSkillsText(baseTex));
  const excludedIn = (text: string) => excluded.find((term) => hasWord(text, term));

  const roles: TailorPlan["roles"] = [];
  for (const role of plan.roles) {
    if (!allowed.has(role.company)) {
      rejected.push({ item: role.company, reason: "company is not in the base resume" });
      continue;
    }
    const ledgerRole = ledger.roles.find((r) => r.company === role.company);
    const hay = norm(ledgerRole?.text ?? "") + "\n" + baseNorm;
    const baseItems = basePlan.roles.find((r) => r.company === role.company)?.bullets.map((b) => b.text) ?? [];
    const numHay = norm(ledgerRole?.text ?? "").replace(/\b(19|20)\d\d\b/g, " ") + "\n" + norm(baseItems.join("\n"));
    const kept: TailorPlan["roles"][number]["bullets"] = [];
    for (const b of role.bullets) {
      const reject = (reason: string) => rejected.push({ item: b.text, reason });
      const term = excludedIn(b.text);
      if (term) {
        reject(`contains excluded term "${term}"`);
        continue;
      }
      if (!norm(b.source) || !hay.includes(norm(b.source))) {
        reject("source not found in ledger or base resume");
        continue;
      }
      const bad = (norm(b.text).match(NUMBER) ?? []).map((t) => t.replace(/\s+/g, "")).find((t) => !hasNumber(numHay, t));
      if (bad) {
        reject(`number ${bad} not found in ledger or base resume`);
        continue;
      }
      const word = NUMBER_WORDS.find((w) => hasWord(norm(b.text), w) && !hasWord(numHay, w));
      if (word) {
        reject(`number word "${word}" not found in ledger or base resume`);
        continue;
      }
      if (kept.length >= MAX_BULLETS) {
        reject(`over the ${MAX_BULLETS}-bullet limit for ${role.company}`);
        continue;
      }
      kept.push(b);
    }
    if (kept.length === 0) {
      rejected.push({ item: role.company, reason: "no valid bullets left for this role" });
      continue;
    }
    roles.push({ company: role.company, bullets: kept });
  }

  const keepSkills = (list: string[]) =>
    list.filter((s) => {
      const term = excludedIn(s);
      if (term) {
        rejected.push({ item: s, reason: `contains excluded term "${term}"` });
        return false;
      }
      if (!hasWord(skillsNorm, norm(s))) {
        rejected.push({ item: s, reason: "skill not in ledger or base resume" });
        return false;
      }
      return true;
    });

  return {
    plan: {
      roles,
      skills: { languages: keepSkills(plan.skills.languages), technologies: keepSkills(plan.skills.technologies) },
    },
    rejected,
  };
}
