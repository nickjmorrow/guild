// The user's work history as structured entries, read from the resume's Experience section, for forms that ask for
// it job by job (Workday's My Experience). The resume is the source, so the entries match it word for word.

export type MonthYear = { month: number; year: number };
export type WorkEntry = {
  company: string;
  title: string;
  location: string;
  start: MonthYear | null;
  end: MonthYear | null; // null with current: true is a job he still has
  current: boolean;
  description: string;
};

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function monthYear(s: string): MonthYear | null {
  const m = /([a-z]+)\.?\s+(\d{4})/i.exec(s.trim());
  if (!m) return null;
  const month = MONTHS.findIndex((name) => name.startsWith(m[1].toLowerCase().slice(0, 3))) + 1;
  return month ? { month, year: Number(m[2]) } : null;
}

/** LaTeX to the plain text a form field takes: quotes, dashes, escapes and simple commands. */
export function plainTex(s: string): string {
  return s
    .replace(/``/g, "“")
    .replace(/''/g, "”")
    .replace(/---/g, "—")
    .replace(/--/g, "–")
    .replace(/\\([%#&$_])/g, "$1")
    .replace(/\\[a-zA-Z]+\*?\{([^{}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/[{}~]/g, (c) => (c === "~" ? " " : ""))
    .replace(/\s+/g, " ")
    .trim();
}

/** Each \begin{rSubsection}{Company}{Dates}{Title}{Location} in the Experience section, newest first as on the resume. */
export function parseExperience(tex: string): WorkEntry[] {
  const section = /\\begin\{rSection\}\{Experience\}([\s\S]*?)\\end\{rSection\}/.exec(tex)?.[1] ?? "";
  const out: WorkEntry[] = [];
  const sub = /\\begin\{rSubsection\}\{([^}]*)\}\{([^}]*)\}\{([^}]*)\}\{([^}]*)\}([\s\S]*?)\\end\{rSubsection\}/g;
  for (const m of section.matchAll(sub)) {
    const [from, to = ""] = m[2].split(/\s*--+\s*/);
    const current = /present|current|now/i.test(to);
    const bullets = m[5]
      .split(/\\item\b/)
      .slice(1)
      .map((b) => plainTex(b.replace(/\\end\{itemize\}[\s\S]*$/, "")))
      .filter(Boolean);
    out.push({
      company: plainTex(m[1]),
      title: plainTex(m[3]),
      location: plainTex(m[4]),
      start: monthYear(from),
      end: current ? null : monthYear(to),
      current,
      description: bullets.map((b) => `• ${b}`).join("\n"),
    });
  }
  return out;
}
