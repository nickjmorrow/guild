import type { TailorPlan } from "./types.ts";

function itemsOf(block: string): string[] {
  return block
    .split(/\\item\b/)
    .slice(1)
    .map((s) => s.replace(/\\end\{itemize\}[\s\S]*$/, "").trim())
    .filter(Boolean);
}

function splitList(line: string | undefined): string[] {
  return (line ?? "")
    .split(", ")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function planFromTex(tex: string): TailorPlan {
  const roles: TailorPlan["roles"] = [];
  const sub = /\\begin\{rSubsection\}\{([^}]*)\}[\s\S]*?\\end\{rSubsection\}/g;
  for (const m of tex.matchAll(sub)) {
    roles.push({ company: m[1].trim(), bullets: itemsOf(m[0]).map((t) => ({ text: t, source: t })) });
  }
  const portfolio = /\\begin\{rSection\}\{Portfolio\}([\s\S]*?)\\end\{rSection\}/.exec(tex);
  if (portfolio) {
    roles.push({ company: "Portfolio", bullets: itemsOf(portfolio[1]).map((t) => ({ text: t, source: t })) });
  }
  const languages = /\\textbf\{Languages:\}\s*([^\n]*)/.exec(tex)?.[1];
  const technologies = /\\textbf\{Technologies:\}\s*([^\n]*)/.exec(tex)?.[1];
  return { roles, skills: { languages: splitList(languages), technologies: splitList(technologies) } };
}

/** The project headings of the Portfolio section, in order: `{\bf Trailmap}` gives "Trailmap". */
export function portfolioHeadings(tex: string): string[] {
  const body = /\\begin\{rSection\}\{Portfolio\}([\s\S]*?)\\end\{rSection\}/.exec(tex)?.[1] ?? "";
  return [...body.matchAll(/\{\\bf\s+([^}]*)\}|\\textbf\{([^}]*)\}/g)].map((m) => (m[1] ?? m[2]).trim());
}

const SPECIAL = "\\%&$#_{}~^";

/** Escape LaTeX specials. A special already preceded by a backslash is left alone. */
export function escapeTex(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && SPECIAL.includes(s[i + 1])) {
      out += c + s[i + 1];
      i++;
    } else if (c === "\\") out += "\\textbackslash{}";
    else if (c === "~") out += "\\textasciitilde{}";
    else if (c === "^") out += "\\textasciicircum{}";
    else if (SPECIAL.includes(c)) out += "\\" + c;
    else out += c;
  }
  return out;
}

const ITEM_LINE = /^[ \t]*\\item\b.*$/;

/** Replace the \item lines of `block` in order. Extra new items are inserted after the last
 *  old one; missing ones fall back to the old line when `keepMissing` is set, else are dropped. */
function replaceItems(block: string, texts: string[], keepMissing: boolean): string {
  const lines = block.split("\n");
  const idx = lines.map((l, i) => (ITEM_LINE.test(l) ? i : -1)).filter((i) => i >= 0);
  if (!idx.length || !texts.length) return block;
  const indent = /^[ \t]*/.exec(lines[idx[0]])![0];
  const fresh = texts.map((t) => `${indent}\\item ${escapeTex(t)}`);
  if (keepMissing) {
    const out = [...lines];
    idx.forEach((li, n) => {
      if (n < fresh.length) out[li] = fresh[n];
    });
    return out.join("\n");
  }
  const out = lines.slice(0, idx[0]).concat(fresh, lines.slice(idx[idx.length - 1] + 1));
  return out.join("\n");
}

/** Write a plan into the base tex. Only \item lines and the two Skills lines change. */
export function applyPlan(baseTex: string, plan: TailorPlan): string {
  const byCompany = new Map(plan.roles.map((r) => [r.company, r.bullets.map((b) => b.text)]));
  let tex = baseTex.replace(/\\begin\{rSubsection\}\{([^}]*)\}[\s\S]*?\\end\{rSubsection\}/g, (block, company: string) => {
    const texts = byCompany.get(company.trim());
    return texts?.length ? replaceItems(block, texts, false) : block;
  });
  const pf = byCompany.get("Portfolio");
  if (pf?.length) {
    tex = tex.replace(/(\\begin\{rSection\}\{Portfolio\})([\s\S]*?)(\\end\{rSection\})/, (_m, a: string, body: string, z: string) => a + replaceItems(body, pf, true) + z);
  }
  const line = (label: string, items: string[]) => (m: string, head: string) => (items.length ? head + items.map(escapeTex).join(", ") : m);
  tex = tex
    .replace(/(\\textbf\{Languages:\}[ \t]*)[^\n]*/, line("Languages", plan.skills.languages))
    .replace(/(\\textbf\{Technologies:\}[ \t]*)[^\n]*/, line("Technologies", plan.skills.technologies));
  return tex;
}
