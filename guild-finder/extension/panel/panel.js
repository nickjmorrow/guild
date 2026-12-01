// DOM wiring for the side panel. Logic lives in panel-logic.js (tested in
// node); this file only reads the tab, calls the helper and renders. Every
// page or helper string goes in through textContent, never as HTML.
import { call, fetchBytes, HelperError, pair } from "./api.js";
import { reloadIfChanged } from "../dev-reload.js";
import { autofillSummary } from "./panel-logic.js";
import {
  errorText,
  needsToken,
  bytesToBase64,
  markBullets,
  fillRows,
  fillValues,
  fillFields,
  resumeField,
  questionFields,
  counter,
  assertFresh,
  overLimitWarning,
  jobInputs,
  jobBody,
  tailorBlocker,
  researchNote,
  applyDialogHint,
  resumeNote,
  NO_JD_TEXT,
} from "./panel-logic.js";

const $ = (id) => document.getElementById(id);

/** Build an element; string children become text nodes. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else node[k] = v;
  }
  for (const c of children) if (c != null) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

// edits: what the user typed in the Company / Job description boxes (jd only while its box shows).
const state = { generation: 0, tabId: null, job: null, edits: {}, fields: [], values: [], left: [], planId: null };

/**
 * What an action works on, taken when it starts. Results are checked with
 * assertFresh(snap, state) after every await, so a Reload mid-action can't
 * send one page's results to another.
 */
function snapshot() {
  const { generation, tabId, job, fields, planId } = state;
  return { generation, tabId, job, edits: { ...state.edits }, fields, planId };
}

function showStatus(text, ok = false) {
  const s = $("status");
  s.textContent = text;
  s.className = ok ? "status ok" : "status";
  s.hidden = !text;
}

function showError(e, target) {
  const text = errorText(e);
  if (target) {
    target.textContent = text;
    target.className = "small error";
  } else showStatus(text);
  if (needsToken(e)) $("settings").open = true;
}

function note(target, text) {
  target.textContent = text;
  target.className = "muted small";
}

/**
 * Runs an action with its button disabled; errors land in target (or the
 * status line). If the tab was read again meanwhile, renderAll owns the
 * button's state, so it isn't re-enabled here.
 */
async function busy(button, target, work) {
  const generation = state.generation;
  button.disabled = true;
  try {
    await work();
  } catch (e) {
    showError(e, target);
  } finally {
    if (generation === state.generation) button.disabled = false;
  }
}

/** Message the content script in the given tab; it replies { error } on failure. */
async function toPage(tabId, msg) {
  if (tabId == null) throw new Error("Read an application page first (Reload).");
  let reply;
  try {
    reply = await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    throw new Error("The page isn't answering. Reload the application tab, then press Reload here.");
  }
  if (!reply) throw new Error("The page sent no reply. Reload the application tab, then press Reload here.");
  if (reply.error) throw new Error(`Page: ${reply.error}`);
  return reply;
}

// ---- reading the tab --------------------------------------------------------

async function readTab() {
  showStatus("");
  const generation = ++state.generation;
  state.tabId = null;
  state.job = null;
  state.edits = {};
  state.fields = [];
  state.values = [];
  state.left = [];
  state.planId = null;
  renderAll();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (generation !== state.generation) return; // a newer Reload took over
  if (!tab) return showStatus("No active tab.");
  try {
    const { job, fields } = await toPage(tab.id, { type: "read" });
    if (generation !== state.generation) return;
    state.tabId = tab.id;
    state.job = job;
    const inputs = jobInputs(job);
    state.edits = inputs.showJd ? { company: inputs.company, jd: inputs.jd } : { company: inputs.company };
    state.fields = Array.isArray(fields) ? fields : [];
    const key = `autofill:${tab.id}`;
    const report = (await chrome.storage.session.get(key).catch(() => ({})))[key];
    if (generation === state.generation && report && report.url === job.url) showStatus(autofillSummary(report), !report.error);
  } catch (e) {
    if (generation !== state.generation) return;
    showStatus(`Open a Greenhouse, Lever, Ashby, Wellfound or JobAdder application, then press Reload. (${errorText(e)})`);
  }
  renderAll();
}

/** The Company box (always, once a page is read) and the Job description box (only when the page gave none). */
function renderJobInputs() {
  const j = state.job;
  $("job-inputs").hidden = !j;
  $("company-input").value = state.edits.company || "";
  const showJd = typeof state.edits.jd === "string";
  $("jd-wrap").hidden = !showJd;
  $("jd-input").value = showJd ? state.edits.jd : "";
  note($("jd-msg"), showJd ? NO_JD_TEXT : "");
}

function renderAll() {
  const j = state.job;
  renderJobInputs();
  $("job-role").textContent = j ? j.role || "(role not found)" : "No application page read yet";
  $("job-company").textContent = j ? j.company || "(company not found)" : "";
  for (const id of ["fill-plan", "resume-propose"]) $(id).disabled = !j;
  $("fill-apply").disabled = true;
  $("resume-approve").disabled = true;
  $("fill-table").hidden = true;
  $("resume-diff").replaceChildren();
  $("resume-rejected").replaceChildren();
  $("resume-path").hidden = true;
  note($("fill-msg"), applyDialogHint(j, state.fields) || (j ? `${fillFields(state.fields).length} fields to plan.` : ""));
  note($("resume-msg"), resumeNote(j, state.fields));
  renderQuestions();
}

// ---- Fill ------------------------------------------------------------------

function renderFillTable() {
  const rows = fillRows(state.fields, state.values, state.left);
  const body = $("fill-table").querySelector("tbody");
  body.replaceChildren(
    ...rows.map((r) =>
      el(
        "tr",
        { class: r.flag ? `flag-${r.flag}` : "" },
        el("td", {}, r.label || r.id),
        el("td", {}, r.value == null ? "—" : r.value, r.flagText ? el("span", { class: "flag" }, r.flagText) : null, r.note ? el("span", { class: "note" }, r.note) : null),
        el("td", {}, r.source),
      ),
    ),
  );
  $("fill-table").hidden = rows.length === 0;
}

async function planFill() {
  const snap = snapshot();
  const fields = fillFields(snap.fields);
  const { values } = await call("/fill-plan", { fields });
  assertFresh(snap, state);
  state.values = Array.isArray(values) ? values : [];
  state.left = [];
  renderFillTable();
  const ready = fillValues(state.fields, state.values).length;
  note($("fill-msg"), `${ready} of ${fields.length} ready. Highlighted rows need you.`);
  $("fill-apply").disabled = ready === 0;
}

async function applyFill() {
  const snap = snapshot();
  const values = fillValues(snap.fields, state.values);
  const { filled = [], left = [] } = await toPage(snap.tabId, { type: "fill", values, url: snap.job && snap.job.url });
  assertFresh(snap, state);
  state.left = left;
  renderFillTable();
  const parts = [`Filled ${filled.length}.`, left.length ? `${left.length} left for you (red).` : "", "Check the page before you send it."];
  note($("fill-msg"), parts.filter(Boolean).join(" "));
}

// ---- Resume ----------------------------------------------------------------

function renderDiff(diff) {
  $("resume-diff").replaceChildren(
    ...diff.map((role) => {
      const m = markBullets(role.before || [], role.after || []);
      const list = (items, cls) => el("ul", {}, ...items.map((b) => el("li", { class: b.changed ? cls : "" }, b.text)));
      return el(
        "div",
        { class: "role" },
        el("div", { class: "role-head" }, role.company, m.changed ? "" : el("span", { class: "muted" }, " (unchanged)")),
        ...(m.changed ? [el("h3", {}, "Before"), list(m.before, "removed"), el("h3", {}, "After"), list(m.after, "added")] : [list(m.after, "")]),
      );
    }),
  );
}

function renderRejected(rejected) {
  if (!rejected.length) return $("resume-rejected").replaceChildren();
  $("resume-rejected").replaceChildren(
    el("h3", {}, `Rejected (${rejected.length})`),
    el("ul", { class: "rejected" }, ...rejected.map((r) => el("li", {}, r.item, el("span", { class: "reason" }, ` — ${r.reason}`)))),
  );
}

async function proposeResume() {
  const snap = snapshot();
  note($("resume-msg"), "Asking Claude to tailor the resume…");
  $("resume-approve").disabled = true;
  $("resume-path").hidden = true;
  const body = jobBody(snap.job, snap.edits);
  const blocker = tailorBlocker(body);
  if (blocker) {
    if (!body.jd && typeof state.edits.jd !== "string") {
      state.edits.jd = "";
      renderJobInputs();
    }
    throw new Error(blocker);
  }
  const { planId, diff = [], rejected = [] } = await call("/tailor", body);
  assertFresh(snap, state);
  state.planId = planId;
  renderDiff(diff);
  renderRejected(rejected);
  note($("resume-msg"), "Changed bullets are marked. Approve to build the PDF and attach it.");
  $("resume-approve").disabled = false;
}

async function approveResume() {
  const snap = snapshot();
  const field = resumeField(snap.fields);
  note($("resume-msg"), "Building the PDF…");
  const { pdfPath, fileName } = await call("/tailor/build", { planId: snap.planId });
  assertFresh(snap, state);
  const p = $("resume-path");
  p.textContent = `Saved: ${pdfPath}`;
  p.hidden = false;
  if (!field) {
    note(
      $("resume-msg"),
      snap.job && snap.job.resumeFromProfile ? "Built. Upload this PDF to your Wellfound profile yourself." : "Built. No resume upload field on this page, so attach it yourself.",
    );
    return;
  }
  const bytes = await fetchBytes(`/tailor/pdf/${encodeURIComponent(snap.planId)}`);
  assertFresh(snap, state);
  const { ok } = await toPage(snap.tabId, { type: "attach", url: snap.job && snap.job.url, fieldId: field.id, bytes: bytesToBase64(bytes), name: fileName });
  assertFresh(snap, state);
  if (ok) note($("resume-msg"), `Attached ${fileName} to “${field.label || field.id}”.`);
  else throw new Error("The page didn't take the file. Attach it yourself from the path below.");
}

// ---- Questions -------------------------------------------------------------

function renderQuestions() {
  const qs = questionFields(state.fields);
  note($("questions-msg"), state.job && !qs.length ? "No free-text questions on this page." : "");
  $("question-cards").replaceChildren(...qs.map(questionCard));
}

function questionCard(field) {
  const snap = snapshot(); // the card belongs to the page read that made it
  const draft = el("textarea", { rows: 6, placeholder: "Press Draft, or write your own." });
  const count = el("span", { class: "count" });
  const msg = el("p", { class: "muted small" });
  const research = el("p", { class: "muted small", hidden: true });
  const draftBtn = el("button", { type: "button" }, "Draft");
  const insertBtn = el("button", { type: "button", class: "primary", disabled: true }, "Insert");
  const update = () => {
    const c = counter(draft.value, field.maxLength);
    count.textContent = c.text;
    count.className = c.over ? "count over" : "count";
    insertBtn.disabled = !draft.value.trim();
  };
  draft.addEventListener("input", update);
  draftBtn.addEventListener("click", () =>
    busy(draftBtn, msg, async () => {
      note(msg, "Drafting…");
      research.hidden = true;
      const body = { question: field.label || field.id, ...jobBody(snap.job, state.edits) };
      if (typeof field.maxLength === "number") body.maxLength = field.maxLength;
      body.concision = Number($("concision").value);
      body.casual = Number($("casual").value);
      const { text, flagged, companyContext } = await call("/answer", body);
      assertFresh(snap, state);
      draft.value = text || "";
      research.textContent = researchNote(companyContext);
      research.hidden = !research.textContent;
      update();
      note(msg, flagged ? `Check this: ${flagged}` : "Edit as you like, then Insert.");
    }),
  );
  insertBtn.addEventListener("click", () =>
    busy(insertBtn, msg, async () => {
      assertFresh(snap, state);
      const text = draft.value;
      const { ok } = await toPage(snap.tabId, { type: "insert", url: snap.job && snap.job.url, fieldId: field.id, text });
      if (!ok) return note(msg, "The page didn't take it. Paste it in yourself.");
      const warning = overLimitWarning(text, field.maxLength);
      if (warning) {
        msg.textContent = warning;
        msg.className = "small error";
      } else note(msg, "Inserted. Check it on the page.");
    }),
  );
  update();
  return el("div", { class: "card" }, el("div", { class: "q" }, field.label || field.id), draft, el("div", { class: "tools" }, count, draftBtn, insertBtn), msg, research);
}

// ---- Settings --------------------------------------------------------------

async function testHelper() {
  const msg = $("settings-msg");
  await call("/health");
  try {
    await call("/fill-plan", { fields: [] });
    note(msg, "Helper is running and the token works.");
  } catch (e) {
    if (e instanceof HelperError && e.status === 400) note(msg, `Token works. ${errorText(e)}`);
    else throw e;
  }
}

/** While the panel is open, code changes reload the extension within about this long. */
const RELOAD_CHECK_MS = 1000;
const LENGTH_LABELS = ["very short", "short", "medium", "long", "fullest"];
const TONE_LABELS = ["professional", "warm", "conversational", "casual", "very casual"];

/** Wires the length/tone sliders; their values persist across panel opens. */
async function initStyleControls() {
  const sliders = [
    ["concision", LENGTH_LABELS],
    ["casual", TONE_LABELS],
  ];
  const saved = await chrome.storage.local.get(["concision", "casual"]).catch(() => ({}));
  for (const [id, labels] of sliders) {
    const input = $(id);
    if (typeof saved[id] === "number") input.value = String(saved[id]);
    const show = () => {
      $(`${id}-val`).textContent = `· ${labels[Number(input.value) - 1]}`;
    };
    input.addEventListener("input", () => {
      show();
      chrome.storage.local.set({ [id]: Number(input.value) }).catch(() => {});
    });
    show();
  }
}

async function init() {
  await initStyleControls();
  let { token } = await chrome.storage.local.get("token");
  if (!token) token = await pair().catch(() => "");
  $("token").value = typeof token === "string" ? token : "";
  if (!token) $("settings").open = true;
  $("company-input").addEventListener("input", () => {
    state.edits.company = $("company-input").value;
  });
  $("jd-input").addEventListener("input", () => {
    state.edits.jd = $("jd-input").value;
  });
  $("token").addEventListener("change", () => chrome.storage.local.set({ token: $("token").value.trim() }));
  $("test").addEventListener("click", () =>
    busy($("test"), $("settings-msg"), async () => {
      await chrome.storage.local.set({ token: $("token").value.trim() });
      await testHelper();
    }),
  );
  // Reload is never disabled: a newer read always wins (see readTab's generation checks).
  $("reload").addEventListener("click", () => readTab().catch((e) => showError(e)));
  $("fill-plan").addEventListener("click", () => busy($("fill-plan"), $("fill-msg"), planFill));
  $("fill-apply").addEventListener("click", () => busy($("fill-apply"), $("fill-msg"), applyFill));
  $("resume-propose").addEventListener("click", () => busy($("resume-propose"), $("resume-msg"), proposeResume));
  $("resume-approve").addEventListener("click", () => busy($("resume-approve"), $("resume-msg"), approveResume));
  setInterval(reloadIfChanged, RELOAD_CHECK_MS);
  await readTab();
}

init().catch((e) => showError(e));
