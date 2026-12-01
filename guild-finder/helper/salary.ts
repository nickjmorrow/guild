/** The most a salary question is answered with (config salaryCap): the top of the posted band, never above this;
 *  this when no band is posted. */
export const DEFAULT_SALARY_CAP = 150_000;

const RANGE = /\$\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?\s?k)\s*(?:-|–|—|to)\s*\$?\s?(\d{2,3}(?:,\d{3})+|\d{2,3}(?:\.\d+)?\s?k)/gi;

function amount(raw: string): number {
  const n = parseFloat(raw.replace(/[$,\sk]/gi, ""));
  return /k$/i.test(raw.trim()) ? n * 1000 : n;
}

/** Highest annual figure in any "$X - $Y" range in the text (zone tables list several), or null. Like payTopFromText
 *  in scripts/sweep.js. */
export function payTop(text: string): number | null {
  let top: number | null = null;
  for (const m of text.matchAll(RANGE)) {
    const high = amount(m[2]);
    if (high >= 50_000 && high <= 1_000_000 && (top === null || high > top)) top = high;
  }
  return top;
}

/** The salary to ask for on this posting, written like "$200,000". */
export function salaryTarget(jd: string, cap: number = DEFAULT_SALARY_CAP): string {
  const top = payTop(jd);
  return `$${Math.min(top ?? cap, cap).toLocaleString("en-US")}`;
}
