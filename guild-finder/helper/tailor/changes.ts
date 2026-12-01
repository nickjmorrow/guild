import { texToDisplay } from "./propose.ts";
import { planFromTex } from "./tex.ts";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Whether the items both lists share appear in a different order. */
function reordered(before: string[], after: string[]): boolean {
  const shared = after.filter((x) => before.includes(x));
  const inBase = before.filter((x) => shared.includes(x));
  return shared.some((x, i) => x !== inBase[i]);
}

/** One role's bullets: a bullet that's gone and one that's new count as a rewrite; the rest are drops or adds. */
function roleLine(company: string, before: string[], after: string[]): string | null {
  const gone = before.filter((b) => !after.includes(b)).length;
  const fresh = after.filter((b) => !before.includes(b)).length;
  const rewrote = Math.min(gone, fresh);
  const counts: [number, string][] = [
    [rewrote, "rewrote"],
    [fresh - rewrote, "added"],
    [gone - rewrote, "dropped"],
  ];
  const parts = counts.filter(([n]) => n > 0).map(([n, verb], i) => (i === 0 ? `${verb} ${plural(n, "bullet")}` : `${verb} ${n}`));
  if (reordered(before, after)) parts.push("reordered");
  return parts.length ? `${company}: ${parts.join(", ")}` : null;
}

function skillsLine(label: string, before: string[], after: string[]): string | null {
  const added = after.filter((s) => !before.includes(s));
  const removed = before.filter((s) => !after.includes(s));
  const parts = [];
  if (added.length) parts.push(`added ${added.join(", ")}`);
  if (removed.length) parts.push(`removed ${removed.join(", ")}`);
  if (reordered(before, after)) {
    // Name what now leads: the shared skills placed ahead of where the base had them.
    const shared = after.filter((s) => before.includes(s));
    const inBase = before.filter((s) => shared.includes(s));
    const moved = shared.filter((s, i) => i < inBase.indexOf(s));
    parts.push(`moved ${moved.join(", ")} to the front`);
  }
  return parts.length ? `${label}: ${parts.join("; ")}` : null;
}

/** What tailoring changed from the base resume, one short line per role or skills list that changed. */
export function summarizeChanges(baseTex: string, tailoredTex: string): string[] {
  const base = planFromTex(baseTex);
  const tailored = planFromTex(tailoredTex);
  const lines: (string | null)[] = base.roles.map((role) => {
    const after = tailored.roles.find((r) => r.company === role.company);
    const before = role.bullets.map((b) => b.text);
    return after
      ? roleLine(
          role.company,
          before,
          after.bullets.map((b) => b.text),
        )
      : `${role.company}: dropped the role`;
  });
  const shown = (skills: string[]) => skills.map(texToDisplay);
  lines.push(skillsLine("Languages", shown(base.skills.languages), shown(tailored.skills.languages)));
  lines.push(skillsLine("Technologies", shown(base.skills.technologies), shown(tailored.skills.technologies)));
  return lines.filter((l): l is string => l !== null);
}
