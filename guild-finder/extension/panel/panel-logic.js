// Pure logic for the side panel, kept out of panel.js so node can test it.
import { HelperOff, HelperError } from "./api.js";

export const HELPER_OFF_TEXT = "Helper is off. Run: launchctl kickstart gui/$UID/com.nick.guild-finder";
export const REJECTED_EXTENSION_TEXT =
  "Helper rejected this extension. Put its ID in config.local.json (extensionId), then run: launchctl kickstart -k gui/$UID/com.nick.guild-finder";
export const NO_JD_TEXT = "No job description found on this page; paste it here";
export const NO_COMPANY_TEXT = "No company name found on this page; type it in the Company box.";
export const NO_RESEARCH_TEXT = "No company research found; answer uses the job description only";

export const APPLY_DIALOG_TEXT = "Click Apply on Wellfound to open the application, then Reload";
export const PROFILE_RESUME_TEXT =
  "Wellfound takes the resume from your Wellfound profile, so there is nothing to attach here. Propose and approve, then upload the saved PDF to your profile yourself.";
export const NO_RESUME_FIELD_TEXT = "No resume upload field found on this page.";

/** A JD shorter than this is treated as not found: the panel shows an editable box for it. */
export const MIN_JD_CHARS = 200;

/** Thrown when the tab was read again while an action was in flight. */
export class PageChanged extends Error {
  constructor() {
    super("Page changed, run it again.");
    this.name = "PageChanged";
  }
}

/**
 * Actions snapshot { generation, tabId, fields, planId } when they start;
 * each Reload bumps state.generation, so a result that lands afterwards
 * belongs to the old page and must be dropped.
 */
export function isStale(snap, state) {
  return snap.generation !== state.generation;
}

export function assertFresh(snap, state) {
  if (isStale(snap, state)) throw new PageChanged();
}

/** Human-readable text for anything the panel's actions throw. */
export function errorText(e) {
  if (e instanceof HelperOff) return HELPER_OFF_TEXT;
  if (e instanceof PageChanged) return e.message;
  if (e instanceof HelperError) {
    if (e.status === 401) {
      return "The helper rejected the token. Paste the token from guild-finder/config.local.json into Settings, then press Test.";
    }
    if (e.status === 403) return REJECTED_EXTENSION_TEXT;
    if (e.status === 400 && /^Missing "jd"$/.test(e.message)) return NO_JD_TEXT;
    if (e.status === 400 && /^Missing "company"$/.test(e.message)) return NO_COMPANY_TEXT;
    if (e.status === 503) {
      return "No Claude API key. Add it to Keychain in Terminal: security add-generic-password -s apply-helper -a anthropic -w (it asks for the key), then try again.";
    }
    if (e.status === 400 && /profile\.example/.test(e.message)) {
      return "No profile yet. Copy profile.example/profile.json to profile/profile.json in guild-finder and fill it in.";
    }
    return `Helper error ${e.status}: ${e.message}`;
  }
  return String((e && e.message) || e);
}

/** A 401: the Settings row should open so the user can fix the token. */
export function needsToken(e) {
  return e instanceof HelperError && e.status === 401;
}

/** Base64 in 32 KB chunks, so no call gets a huge argument list. */
export function bytesToBase64(bytes) {
  const CHUNK = 0x8000;
  let bin = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return globalThis.btoa(bin);
}

/**
 * Marks a bullet changed when the other list has no unmatched copy of the
 * same text (a multiset match, so a dropped duplicate is marked).
 * changed is true for the role if any bullet changed or the order did.
 */
export function markBullets(before, after) {
  const mark = (list, other) => {
    const left = new Map();
    for (const t of other) left.set(t, (left.get(t) || 0) + 1);
    return list.map((text) => {
      const n = left.get(text) || 0;
      if (n) left.set(text, n - 1);
      return { text, changed: n === 0 };
    });
  };
  const b = mark(before, after);
  const a = mark(after, before);
  const same = before.length === after.length && before.every((t, i) => t === after[i]);
  return { before: b, after: a, changed: !same };
}

const OWN_SECTION = new Set(["textarea", "file"]);

/** Fields the Fill table covers: everything but textareas (Questions) and files (Resume). */
export function fillFields(fields) {
  return fields.filter((f) => !OWN_SECTION.has(f.type));
}

/**
 * Rows for the Fill table. flag: "left" (the page wouldn't take it),
 * "skip" (helper skipped it), "empty" (no value), or null.
 */
export function fillRows(fields, values, left = []) {
  const byId = new Map(values.map((v) => [v.id, v]));
  const leftSet = new Set(left);
  return fillFields(fields).map((f) => {
    const v = byId.get(f.id);
    const value = v && v.value != null ? v.value : null;
    const source = v ? v.source : "";
    let flag = null;
    if (leftSet.has(f.id)) flag = "left";
    else if (source === "skip") flag = "skip";
    else if (value == null) flag = "empty";
    const flagText = { left: "do this one yourself", skip: "skipped", empty: "no value" }[flag] || "";
    return { id: f.id, label: f.label, value, source, note: (v && v.note) || "", flag, flagText };
  });
}

/** The values the fill message sends: Fill-table fields with a real value (not null, empty or skipped). */
export function fillValues(fields, values) {
  const ids = new Set(fillFields(fields).map((f) => f.id));
  return values.filter((v) => ids.has(v.id) && v.value != null && v.value !== "" && v.source !== "skip");
}

// "resume", "résumé" or "cv" as a whole word. Letters-only lookarounds instead
// of \b: \b treats "_" as a word character (so "_systemfield_resume" would miss)
// and "é" as a non-word one (so "Resumé" would miss).
const RESUME = /(?<![a-z\u00e0-\u00ff])(r[eé]sum[eé]|cv)(?![a-z\u00e0-\u00ff])/i;
const COVER = /cover/i;

/** The resume upload: a file field whose label (preferred) or id says resume/CV, never a cover letter. */
export function resumeField(fields) {
  const files = fields.filter((f) => f.type === "file" && !COVER.test(f.label || "") && !COVER.test(f.id || ""));
  return files.find((f) => RESUME.test(f.label || "")) || files.find((f) => RESUME.test(f.id || "")) || null;
}

/** Free-text questions, one card each. */
export function questionFields(fields) {
  return fields.filter((f) => f.type === "textarea");
}

/** Character counter: "n / max" (red when over) or just "n" with no limit. */
export function counter(text, maxLength) {
  const n = text.length;
  if (typeof maxLength !== "number") return { text: String(n), over: false };
  return { text: `${n} / ${maxLength}`, over: n > maxLength };
}

/** Message for an Insert over the limit: it still goes in, the user decides. */
export function overLimitWarning(text, maxLength) {
  if (typeof maxLength !== "number" || text.length <= maxLength) return "";
  return `Inserted, but it's ${text.length - maxLength} over the ${maxLength} limit. Trim it on the page.`;
}

/** True when the page gave no usable job description (empty or under MIN_JD_CHARS). */
export function jdTooShort(jd) {
  return String(jd || "").trim().length < MIN_JD_CHARS;
}

/**
 * The editable job inputs after a page read: the company box always shows,
 * pre-filled from the page; the JD box shows only when the page's JD is too
 * short, pre-filled with whatever was found.
 */
export function jobInputs(job) {
  const j = job || {};
  return { company: j.company || "", jd: j.jd || "", showJd: jdTooShort(j.jd) };
}

/**
 * The job fields sent to /tailor and /answer. What the user typed in the panel
 * (edits.company, edits.jd) wins over what the page gave.
 */
export function jobBody(job, edits = {}) {
  const j = job || {};
  const pick = (edited, found) => (typeof edited === "string" ? edited.trim() : found || "");
  return { jd: pick(edits.jd, j.jd), company: pick(edits.company, j.company), role: j.role || "", jobUrl: j.url || "" };
}

/** Why /tailor can't run yet, before calling it (empty string when it can). */
export function tailorBlocker(body) {
  if (!body.jd) return NO_JD_TEXT;
  if (!body.company) return NO_COMPANY_TEXT;
  return "";
}

/** The muted note under a drafted answer when the helper found no company research. */
export function researchNote(companyContext) {
  return companyContext === "none" ? NO_RESEARCH_TEXT : "";
}

/** Shown instead of the field count when the adapter says the application dialog isn't open yet. */
export function applyDialogHint(job, fields) {
  return job && job.needsApplyDialog && !(fields && fields.length) ? APPLY_DIALOG_TEXT : "";
}

/** The note under Resume before anything is proposed: why there may be nothing to attach to. */
export function resumeNote(job, fields) {
  if (!job) return "";
  if (job.resumeFromProfile) return PROFILE_RESUME_TEXT;
  return resumeField(fields) ? "" : NO_RESUME_FIELD_TEXT;
}

/** One line on what auto-fill did when the page opened (from the background worker's report). */
export function autofillSummary(report) {
  if (!report) return "";
  if (report.error) return `Auto-fill didn't run: ${report.error}.`;
  if (!report.filled && !report.attached) return "Auto-fill found nothing to fill.";
  const filled = `Auto-filled ${report.filled} field${report.filled === 1 ? "" : "s"}${report.attached ? " and attached your resume" : ""}.`;
  return report.left && report.left.length ? `${filled} Left for you: ${report.left.join(", ")}.` : filled;
}
