export type Field = {
  id: string;
  label: string;
  type: "text" | "email" | "tel" | "url" | "textarea" | "select" | "radio" | "checkbox" | "file";
  options?: string[];
  maxLength?: number;
  required: boolean;
};

export type FillValue = {
  id: string;
  value: string | null;
  source: "answer" | "draft" | "rule" | "llm" | "skip";
  note?: string;
};

export type Profile = {
  firstName: string;
  lastName: string;
  preferredName: string;
  email: string;
  phone: string;
  linkedin: string;
  github: string;
  portfolio: string;
  city: string;
  state: string;
  country: string;
  workAuthorized: string;
  needsSponsorship: string;
  startDate: string;
  salary: string | null;
  howHeard: string;
};

export const EEO = /race|ethnicity|gender|sex\b|veteran|disability|pronoun|sexual orientation|hispanic|latino/i;
/** More demographic labels the base EEO regex misses. */
const DEMOGRAPHIC_LABEL = /lgbt|queer|transgender|military status|\bage\b|ethnic/i;
const CONSENT = /agree|consent|acknowledg|privacy policy|terms|^\W*i accept\b/i;

/** A demographic question, by its label or by any of its options ("Which best describes you?" with race options). */
export function isDemographic(field: Field): boolean {
  return EEO.test(field.label) || DEMOGRAPHIC_LABEL.test(field.label) || (field.options ?? []).some((o) => EEO.test(o));
}

/** A consent-style checkbox (terms, privacy policy, acknowledgement): the user ticks those himself. */
export function isConsent(field: Field): boolean {
  return field.type === "checkbox" && (CONSENT.test(field.label) || (field.options ?? []).some((o) => CONSENT.test(o)));
}

export const DEMOGRAPHIC_NOTE = "demographic question, skipped";
export const CONSENT_NOTE = "consent checkbox, tick it yourself";
export const NO_OPTIONS_NOTE = "dropdown, pick it by hand";

// Labels about someone or something other than the applicant; never fill these by rule.
const NOT_APPLICANT = /emergency|referr?(er|al)|reference|employer|company|school|university|relocat|spouse|manager|previous|former|current (job|role|compensation|salary)/i;

// A second surname or a middle name isn't his first or last name (SmartRecruiters' "Secondary Last Name (optional)"
// once got the last name); those go on to the saved answers and Claude.
const OTHER_NAME = /\b(secondary|second|maternal|paternal|middle)\s+(last\s+|family\s+)?(name|surname)/i;

const FULL_NAME = /^\W*(full\s+|legal\s+)?name\W*(\(optional\))?\W*$/i;

// First match wins, so order matters: sponsorship before authorization (labels
// often mention both), preferred name before first name.
const RULES: [RegExp, keyof Profile][] = [
  [/sponsor/i, "needsSponsorship"],
  [/authori[sz]ed|authori[sz]ation|eligible to work|right to work|legally.*work/i, "workAuthorized"],
  [/preferred.*name|nick\s*name|name.*go by/i, "preferredName"],
  [/first name|given name/i, "firstName"],
  [/last name|surname|family name/i, "lastName"],
  [/e-?mail/i, "email"],
  [/phone|mobile|telephone/i, "phone"],
  [/^\W*linkedin( profile)?( url| link)?\W*(\(optional\))?\W*$/i, "linkedin"],
  [/^\W*github( profile)?( url| link)?\W*(\(optional\))?\W*$/i, "github"],
  [/^\W*(personal\s+(web\s?site|site)|web\s?site|portfolio(\s+(url|link))?)\s*(\*|\(optional\))*\W*$/i, "portfolio"],
  [/\bcity\b|current location|^\W*location\b/i, "city"],
  [/\bstate\b|province/i, "state"],
  [/country/i, "country"],
  [/when can you start|start date|available to (start|begin)|earliest (start|available)/i, "startDate"],
  [/(desired|expected|expectation|target|requirement).*(salary|compensation|pay)|(salary|compensation|pay).*(desired|expected|expectation|target|requirement)/i, "salary"],
  [/hear about|how did you find/i, "howHeard"],
];

// The profile fields a yes/no question can take as its answer. Any other rule that matches a yes/no question
// ("Are you able to work remotely from a state ...?" matching state) has the wrong kind of value for it.
const YES_NO_KEYS = new Set<keyof Profile>(["workAuthorized", "needsSponsorship"]);

function isYesNo(field: Field): boolean {
  const options = (field.options ?? []).map((o) => o.trim().toLowerCase()).sort();
  return options.length === 2 && options[0] === "no" && options[1] === "yes";
}

function pickOption(value: string, options: string[]): string | null {
  const v = value.trim().toLowerCase();
  return options.find((o) => o.trim().toLowerCase() === v) ?? options.find((o) => o.trim().toLowerCase().startsWith(v)) ?? null;
}

export function ruleFill(fields: Field[], profile: Profile): { filled: FillValue[]; unmatched: Field[] } {
  const filled: FillValue[] = [];
  const unmatched: Field[] = [];
  for (const field of fields) {
    if (field.type !== "file" && isDemographic(field)) {
      filled.push({ id: field.id, value: null, source: "skip", note: DEMOGRAPHIC_NOTE });
      continue;
    }
    if (isConsent(field)) {
      filled.push({ id: field.id, value: null, source: "skip", note: CONSENT_NOTE });
      continue;
    }
    if (field.type === "file" || field.type === "textarea" || field.type === "checkbox") {
      unmatched.push(field);
      continue;
    }
    if (NOT_APPLICANT.test(field.label) || OTHER_NAME.test(field.label)) {
      unmatched.push(field);
      continue;
    }
    if (FULL_NAME.test(field.label)) {
      filled.push({ id: field.id, value: `${profile.firstName} ${profile.lastName}`.trim(), source: "rule" });
      continue;
    }
    const rule = RULES.find(([re]) => re.test(field.label));
    if (!rule) {
      unmatched.push(field);
      continue;
    }
    const key = rule[1];
    if (isYesNo(field) && !YES_NO_KEYS.has(key)) {
      unmatched.push(field);
      continue;
    }
    const raw = profile[key];
    if (raw == null || raw === "") {
      filled.push({ id: field.id, value: null, source: "rule", note: `fill ${key} in profile.json` });
      continue;
    }
    if (field.type === "select" && !field.options?.length) {
      filled.push({ id: field.id, value: null, source: "rule", note: NO_OPTIONS_NOTE });
      continue;
    }
    if (field.type === "select" || field.type === "radio") {
      const opt = pickOption(raw, field.options ?? []);
      filled.push(opt === null ? { id: field.id, value: null, source: "rule", note: `no option matches "${raw}"` } : { id: field.id, value: opt, source: "rule" });
      continue;
    }
    filled.push({ id: field.id, value: raw, source: "rule" });
  }
  return { filled, unmatched };
}
