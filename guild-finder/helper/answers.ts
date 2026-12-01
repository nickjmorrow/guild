import { isDemographic } from "./fill.ts";
import type { Field, FillValue } from "./fill.ts";
import type { Answer, Store } from "./store.ts";

/** Questions every form words its own way ("Phone" and "Phone Number"), so one answer covers them all.
 *  Matched against the normalised label; first match wins, so transgender comes before gender. */
const ALIASES: [RegExp, string][] = [
  [/^((mobile|cell|home) )?(phone|telephone)( number)?$|^mobile( number)?$/, "phone"],
  [/^(current )?(location|city)( city)?$|^where are you (currently )?(located|based)$/, "location"],
  [/\bpronouns?\b/, "pronouns"],
  [/\bsexual orientation\b/, "sexual orientation"],
  [/\btransgender\b/, "transgender"],
  [/^gender$|\bgender identity\b|^what is your gender$/, "gender"],
  [/^race$|^race ethnicity$|\bracial\b|\bidentify your race\b/, "race"],
  [/\bveteran/, "veteran status"],
  [/\bdisability\b/, "disability status"],
  [/\bsponsor(ship)?\b/, "visa sponsorship"],
  [/\bauthori[sz]ed to work\b|\beligible to work\b/, "work authorization"],
  // Not "current salary": that asks about pay today, not the target.
  [/^(?!.*\bcurrent\b).*(\bsalary\b|\bcompensation (expectation|requirement)s?\b)/, "salary"],
];

/** What makes two labels the same question: case, asterisks, "(required)", punctuation and spacing don't count,
 *  and the common questions in ALIASES share one key however they're worded. */
export function questionKey(label: string): string {
  const key = label
    .toLowerCase()
    .replace(/\(required\)|\*/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return ALIASES.find(([re]) => re.test(key))?.[1] ?? key;
}

/** The key a label's answer lives under: its own questionKey, or the group Claude (or the user) put that wording in. */
export function answerKey(label: string, store: Store): string {
  const wording = questionKey(label);
  return store.groupFor(wording)?.key ?? wording;
}

/** A question that only makes sense for one company or job; its answers aren't kept for other forms. */
export function isOneOff(label: string, store: Store): boolean {
  return store.groupFor(questionKey(label))?.oneOff === true;
}

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Fields with options take an approved answer only when it is one of the options (the option's own spelling wins). */
function pick(field: Field, value: string): string | null {
  if (!field.options?.length) return value;
  return field.options.find((o) => sameText(o, value)) ?? null;
}

/** An answer approved from a pick-from-options field (radio, dropdown) rather than a typed one. */
const isChoice = (a: Answer) => a.options.length > 0;

/** Which of a question's approved answers (newest first) this field takes: one of its options, if it lists them;
 *  a typed answer for a text box, so a phone number never lands in a consent radio nor "Yes, I consent" in a
 *  phone box; anything for a dropdown whose options the page can't show (the Claude pass sorts that out). */
export function usableAnswer(field: Field, approved: Answer[]): string | null {
  for (const a of approved) {
    if (field.options?.length) {
      const hit = pick(field, a.value);
      if (hit !== null) return hit;
    } else if (field.type === "select" || field.type === "radio" || !isChoice(a)) return a.value;
  }
  return null;
}

/** The user's approved answers first, then this job's drafts. Everything else is left for rules and Claude. An approved
 *  answer this form words differently ("Male" where it offers "Man") comes back in `theirs`, by field id, so the
 *  Claude pass can pick the option that means the same. */
export function fillFromAnswers(fields: Field[], store: Store, drafts: Record<string, string> = {}): { filled: FillValue[]; rest: Field[]; theirs: Record<string, string> } {
  const filled: FillValue[] = [];
  const rest: Field[] = [];
  const theirs: Record<string, string> = {};
  for (const field of fields) {
    // Drafts are this job's, saved under the posting's own wording.
    const draftKey = questionKey(field.label);
    const approvedRows = store.answersFor(answerKey(field.label, store)).filter((a) => a.status === "approved");
    const approved = usableAnswer(field, approvedRows);
    const draft = drafts[draftKey] ? pick(field, drafts[draftKey]) : null;
    if (approved !== null) filled.push({ id: field.id, value: approved, source: "answer" });
    else if (draft !== null) filled.push({ id: field.id, value: draft, source: "draft" });
    else {
      rest.push(field);
      // Only an option field gets a typed answer to translate; a text box has nothing to translate it into.
      const his = field.options?.length ? (approvedRows.find(isChoice) ?? approvedRows[0]) : undefined;
      if (his) theirs[field.id] = his.value;
    }
  }
  return { filled, rest, theirs };
}

/** Log the questions nobody could answer so the user can answer them once in the Guild app. Free-text questions are
 *  job-specific (drafted per job), so only required short fields and unanswered demographic questions are logged,
 *  and never a question Claude judged one-off. */
export function recordNeeded(fields: Field[], values: FillValue[], store: Store, jobId: number | null): void {
  const unfilled = new Set(values.filter((v) => v.value === null).map((v) => v.id));
  for (const field of fields) {
    if (!unfilled.has(field.id) || field.type === "textarea" || field.type === "file") continue;
    if (!field.required && !isDemographic(field)) continue;
    if (isOneOff(field.label, store)) continue;
    const key = answerKey(field.label, store);
    // Already answered or already waiting, for this kind of field (a pick from options, or typed text).
    const choice = Boolean(field.options?.length);
    const rows = store.answersFor(key);
    if (rows.some((r) => (r.status === "approved" ? usableAnswer(field, [r]) !== null : isChoice(r) === choice))) continue;
    store.upsertAnswer({ key, question: field.label, options: field.options ?? [], value: "", status: "needed", jobId });
  }
}
