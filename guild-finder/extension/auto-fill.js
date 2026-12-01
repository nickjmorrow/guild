// Fills an application page as soon as its form appears. The content script announces the fields
// ("page-ready"); this asks the helper for a fill plan and sends fill, attach and mark back to that frame.
// Nothing here ever submits. With the helper off, the page is simply left as it was.
import { bytesToBase64, resumeField } from "./panel/panel-logic.js";

const CHECK_SOURCES = new Set(["llm", "draft"]);

/** Sends one round of planned values to the page; returns the ones the page reports it wrote. */
async function fillRound(url, values, deps) {
  const planned = values.filter((v) => v.value != null);
  if (!planned.length) return [];
  const reply = await deps.send({ type: "fill", url, values: planned });
  const written = new Set((reply && reply.filled) || []);
  return planned.filter((v) => written.has(v.id));
}

/** Two rounds: the instant one (approved answers, drafts, profile rules) fills straight away; Claude then gets only
 *  the fields still empty. Returns what was filled, whether the resume went in, the labels left for the user and,
 *  when the helper couldn't be reached, why.
 *  deps: { call(path, body), fetchBytes(path, body), send(msg) → the page's reply }. */
export async function autoFill(msg, deps) {
  const url = msg.job && msg.job.url;
  const fields = Array.isArray(msg.fields) ? msg.fields : [];
  try {
    const fast = (await deps.call("/fill-plan", { fields, url, claude: false })).values || [];
    const filled = [...(await fillRound(url, fast, deps))];
    const attached = await attachResume(url, fields, deps);
    const filledIds = new Set(filled.map((v) => v.id));
    const rest = fields.filter((f) => f.type !== "file" && !filledIds.has(f.id));
    const slow = rest.length ? (await deps.call("/fill-plan", { fields: rest, url })).values || [] : [];
    filled.push(...(await fillRound(url, slow, deps)));
    const done = new Set(filled.map((v) => v.id));
    const checks = filled.filter((v) => CHECK_SOURCES.has(v.source)).map((v) => v.id);
    const left = fields.filter((f) => f.required && f.type !== "file" && !done.has(f.id));
    await deps.send({ type: "mark", url, checks, missing: left.map((f) => f.id) });
    return { filled: filled.length, attached, left: left.map((f) => f.label) };
  } catch (e) {
    return { filled: 0, attached: false, left: [], error: (e && e.message) || String(e) };
  }
}

/** The file name the page sees: the tailored PDF's own name. */
function resumeName(pdfPath) {
  return (typeof pdfPath === "string" && pdfPath.split("/").pop()) || "resume.pdf";
}

/** The prepared, tailored resume goes into the page's resume field, when both exist. */
async function attachResume(url, fields, deps) {
  const field = resumeField(fields);
  if (!field) return false;
  const { job, hasPdf } = await deps.call("/jobs/for-page", { url });
  if (!job || !hasPdf) return false;
  const bytes = await deps.fetchBytes("/jobs/pdf", { jobId: job.id });
  const reply = await deps.send({ type: "attach", url, fieldId: field.id, bytes: bytesToBase64(bytes), name: resumeName(job.pdfPath) });
  return Boolean(reply && reply.ok);
}

/** The user clicked Submit: keep what he typed as candidate answers, and mark the job submitted (the page's company
 *  and role let the helper add a job it didn't have). */
export async function onSubmitted(msg, deps) {
  try {
    await deps.call("/answers/candidates", { url: msg.url, entries: msg.entries || [] });
    const job = msg.job || {};
    await deps.call("/jobs/submitted", { url: msg.url, ...(job.company && job.role ? { company: job.company, role: job.role } : {}) });
  } catch {
    // Helper off: the submit itself already happened on the page; nothing to undo.
  }
}

/** A work history section appeared (Workday's My Experience): send it the jobs from this job's resume. */
export async function fillExperience(msg, deps) {
  try {
    const { jobs } = await deps.call("/experience", { url: msg.url });
    if (jobs && jobs.length) return await deps.send({ type: "experience", url: msg.url, jobs });
  } catch {
    // Helper off: the section stays as it is.
  }
  return null;
}
