// DOM wiring for the Guild app. Logic lives in app-logic.js; every string goes in through textContent.
import { todayList, groupAnswers, historyList, inboxSummary, postingLine } from "./app-logic.js";

const TOKEN = document.querySelector('meta[name="gf-token"]').content;
const REFRESH_MS = 30_000;
const VERSION_MS = 5_000;
const TABS = ["today", "history", "answers", "gaps"];
/** History's stages, in the order a filter chip lists them, with the words the user reads. */
const STAGES = [
  ["submitted", "Applied"],
  ["interviewing", "Interviewing"],
  ["offer", "Offer"],
  ["rejected", "Rejected"],
  ["skipped", "Passed"],
];
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c !== null && c !== undefined) node.append(c);
  return node;
}

async function api(path, body = {}) {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json", "X-Apply-Token": TOKEN }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || res.statusText);
  return json;
}

let statusTimer = 0;
/** A short message in the header; it fades after a few seconds unless it's an error. */
function status(text, { sticky = false } = {}) {
  $("status").textContent = text;
  clearTimeout(statusTimer);
  if (!sticky)
    statusTimer = setTimeout(() => {
      $("status").textContent = "";
    }, 6000);
}

function fill(id, nodes, emptyText) {
  $(id).replaceChildren(...(nodes.length || !emptyText ? nodes : [el("p", { className: "empty", textContent: emptyText })]));
}

function setCount(id, n, alert = false) {
  const badge = $(id);
  badge.textContent = n ? String(n) : "";
  badge.hidden = !n;
  badge.classList.toggle("alert", alert && n > 0);
}

// ---------- tabs ----------

function showTab(name, focus = false) {
  const tab = TABS.includes(name) ? name : "today";
  for (const t of TABS) {
    const button = $(`tab-${t}`);
    button.setAttribute("aria-selected", String(t === tab));
    button.tabIndex = t === tab ? 0 : -1;
    $(`panel-${t}`).hidden = t !== tab;
  }
  if (focus) $(`tab-${tab}`).focus();
  if (location.hash !== `#${tab}`) history.replaceState(null, "", `#${tab}`);
}

for (const t of TABS) $(`tab-${t}`).addEventListener("click", () => showTab(t));
document.querySelector("nav.tabs").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const current = TABS.findIndex((t) => $(`tab-${t}`).getAttribute("aria-selected") === "true");
  showTab(TABS[(current + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length], true);
});
addEventListener("hashchange", () => showTab(location.hash.slice(1)));

// ---------- Today ----------

/** The job's tailored PDF, shown in its card; pressing Resume again hides it. */
async function toggleResume(job, item, button) {
  const shown = item.querySelector("iframe.pdf");
  if (shown) {
    URL.revokeObjectURL(shown.src);
    return shown.remove();
  }
  button.disabled = true;
  try {
    const res = await fetch("/jobs/pdf", { method: "POST", headers: { "Content-Type": "application/json", "X-Apply-Token": TOKEN }, body: JSON.stringify({ jobId: job.id }) });
    if (!res.ok) return status(`Couldn't open the resume for ${job.company}.`);
    item.append(el("iframe", { className: "pdf", title: `Tailored resume for ${job.company}`, src: URL.createObjectURL(await res.blob()) }));
  } finally {
    button.disabled = false;
  }
}

function fitBadge(score) {
  const level = score >= 70 ? "" : score >= 50 ? " mid" : " low";
  return el("span", { className: `fit${level}`, textContent: `Fit ${score}`, title: "How well your facts ledger backs this posting, 0 to 100" });
}

/** Takes a job off Today (a pulled posting, a role he won't apply to) by moving it to History's Passed stage. */
function passButton(job) {
  const pass = el("button", { className: "button", type: "button", textContent: "Pass", title: "Move to History as Passed" });
  pass.addEventListener("click", async () => {
    pass.disabled = true;
    try {
      await api("/jobs/update", { id: job.id, patch: { status: "skipped" } });
      status(`Passed on ${job.company}. It's in History under Passed.`);
      await loadJobs();
    } catch (e) {
      pass.disabled = false;
      status(`Couldn't pass on ${job.company}: ${e.message}`, { sticky: true });
    }
  });
  return pass;
}

/** For sites the extension can't fill or track: records the application by hand, the way the extension does on
 *  submit (stage Applied, Date Applied today if it's empty), and moves the job to History. */
function appliedButton(job) {
  const applied = el("button", { className: "button", type: "button", textContent: "Applied", title: "I applied: move to History as Applied, dated today" });
  applied.addEventListener("click", async () => {
    applied.disabled = true;
    try {
      const { job: updated } = await api("/jobs/submitted", { url: job.url });
      if (!updated) throw new Error("the job wasn't found");
      status(`Marked ${job.company} as applied. It's in History under Applied.`);
      await loadJobs();
    } catch (e) {
      applied.disabled = false;
      status(`Couldn't mark ${job.company} as applied: ${e.message}`, { sticky: true });
    }
  });
  return applied;
}

function jobItem(job) {
  const head = el("div", { className: "row" });
  if (job.fitScore != null) head.append(fitBadge(job.fitScore));
  head.append(el("span", { className: "grow" }, el("span", { className: "title", textContent: job.role }), el("span", { className: "company", textContent: ` · ${job.company}` })));
  if (job.status === "blocked") head.append(el("span", { className: "pill", textContent: "Blocked" }));
  const item = el("article", { className: "job" }, head);
  const posting = postingLine(job);
  if (posting) item.append(el("div", { className: "muted posting", textContent: posting }));
  if (job.pdfPath) {
    const resume = el("button", { className: "button", type: "button", textContent: "Resume" });
    resume.addEventListener("click", () => toggleResume(job, item, resume));
    head.append(resume);
  }
  head.append(passButton(job), appliedButton(job));
  head.append(el("a", { className: "button primary", href: job.url, target: "_blank", rel: "noopener", textContent: "Open" }));
  if (job.fitReason) item.append(el("div", { className: "reason", textContent: job.fitReason }));
  if (job.gaps?.length)
    item.append(
      el("div", { className: "tags" }, el("span", { className: "muted", textContent: "Gaps" }), ...job.gaps.map((g) => el("span", { className: "tag", textContent: g }))),
    );
  if (job.changes?.length) {
    item.append(
      el("details", {}, el("summary", { textContent: "What changed in the resume" }), el("ul", { className: "changes" }, ...job.changes.map((c) => el("li", { textContent: c })))),
    );
  }
  if (job.note) item.append(el("div", { className: "note", textContent: job.note }));
  return item;
}

function renderToday(jobs) {
  const today = todayList(jobs);
  fill("ready", today.ready.map(jobItem), "Nothing ready yet. New jobs appear here once they're prepared.");
  $("more-ready").textContent = today.moreReady ? `${today.moreReady} more ready, with lower fit.` : "";
  $("unscored-block").hidden = !today.unscored.length;
  fill("unscored", today.unscored.map(jobItem));
  fill("blocked", today.blocked.map(jobItem), "Nothing blocked.");
  $("preparing").textContent = today.preparing.length ? `${today.preparing.length} more being prepared.` : "";
  setCount("count-today", today.ready.length + today.moreReady + today.unscored.length);
}

/**
 * The Run sweep prompt names the skill by path: the desktop app can ignore `folder` and start the session in
 * a scratch folder (it did on 2026-10-28), where the project skill /job-sweep doesn't exist.
 */
const sweepPrompt = (folder) =>
  `Run my job sweep. Project folder: ${folder}. Use the job-sweep skill if it's listed; otherwise read ${folder}/CLAUDE.md, ` +
  `then follow ${folder}/.claude/skills/job-sweep/SKILL.md exactly, running commands from the project folder.`;

/** When the last sweep ran, every board or source it couldn't read, and the link that starts the next one. */
function renderSweep(sweep) {
  $("run-sweep").href = `claude://code/new?folder=${encodeURIComponent(sweep.folder)}&q=${encodeURIComponent(sweepPrompt(sweep.folder))}`;
  const issues = [...sweep.failed.map((b) => `${b.company} (${b.ats}): ${b.error}`), ...sweep.problems.map((p) => `${p.source}: ${p.message}`)];
  const when = sweep.fetchedAt
    ? `Last run ${new Date(sweep.fetchedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · ${sweep.boards} boards in the feed`
    : "No sweep has run yet.";
  $("sweep-when").textContent = sweep.fetchedAt ? `${when} · ${issues.length ? `${issues.length} couldn't be read fully` : "every board and source read"}` : when;
  $("sweep-issues").replaceChildren(...issues.map((text) => el("li", { textContent: text })));
}

// ---------- History ----------

const historyState = { jobs: [], stage: "", text: "", open: new Set() };

/** Saves one edit; a failure says why and puts the old value back. */
async function save(job, field, input, previous) {
  try {
    const { job: updated } = await api("/jobs/update", { id: job.id, patch: { [field]: input.value } });
    Object.assign(job, updated);
    status(`Saved ${job.company}.`);
    renderHistoryFilters();
    return true;
  } catch (e) {
    input.value = previous;
    status(`Couldn't save ${job.company}: ${e.message}`, { sticky: true });
    return false;
  }
}

function editor(job, field, make) {
  const input = make();
  input.value = job[field] ?? "";
  let previous = input.value;
  input.addEventListener("change", async () => {
    if (await save(job, field, input, previous)) previous = input.value;
  });
  return input;
}

function labelled(input, label) {
  input.setAttribute("aria-label", label);
  return input;
}

function stageSelect(job) {
  const select = editor(job, "status", () =>
    labelled(el("select", {}, ...STAGES.map(([value, label]) => el("option", { value, textContent: label }))), `Stage for ${job.company}`),
  );
  const paint = () => {
    select.className = `stage-${select.value}`;
  };
  paint();
  select.addEventListener("change", paint);
  return select;
}

function moreRow(job) {
  const field = (label, key, wide = false, textarea = false) =>
    el(
      "label",
      { className: wide ? "wide" : "" },
      label,
      editor(job, key, () => (textarea ? el("textarea") : el("input", { type: "text" }))),
    );
  return el(
    "tr",
    { className: "more" },
    el(
      "td",
      { colSpan: 6 },
      el(
        "div",
        { className: "more-grid" },
        field("Notes", "notes", true, true),
        field("Location", "location"),
        field("Tier / fit", "tier"),
        field("Glassdoor", "glassdoor"),
        field("What they do", "what", true),
      ),
    ),
  );
}

function historyRow(job) {
  const link = job.url.startsWith("http")
    ? el("a", { href: job.url, target: "_blank", rel: "noopener", textContent: job.role })
    : el("span", { className: "title", textContent: job.role });
  const date = editor(job, "dateApplied", () => labelled(el("input", { type: "date" }), `Date applied for ${job.company}`));
  const note = editor(job, "statusNote", () => labelled(el("input", { type: "text", placeholder: "Add a note" }), `Status note for ${job.company}`));
  const comp = editor(job, "comp", () => labelled(el("input", { type: "text" }), `Comp for ${job.company}`));
  const expanded = historyState.open.has(job.id);
  const toggle = el("button", { className: "expand", type: "button", textContent: expanded ? "Less" : "More" });
  toggle.setAttribute("aria-expanded", String(expanded));
  toggle.addEventListener("click", () => {
    if (historyState.open.has(job.id)) historyState.open.delete(job.id);
    else historyState.open.add(job.id);
    renderHistoryRows();
  });
  const row = el(
    "tr",
    { className: "app" },
    el("td", { className: "role" }, link, el("div", { className: "muted", textContent: job.company })),
    el("td", { className: "date" }, date),
    el("td", { className: "stage" }, stageSelect(job)),
    el("td", { className: "status" }, note),
    el("td", { className: "comp" }, comp),
    el("td", {}, toggle),
  );
  // Labels for the phone layout, where each row becomes a card without the table's header.
  ["Applied", "Stage", "Status note", "Comp"].forEach((label, i) => row.cells[i + 1].setAttribute("data-label", label));
  return expanded ? [row, moreRow(job)] : [row];
}

function renderHistoryFilters() {
  const all = historyList(historyState.jobs);
  const chip = (value, label, n) => {
    const b = el("button", { className: "chip", type: "button" }, label, el("span", { className: "count", textContent: String(n) }));
    b.setAttribute("aria-pressed", String(historyState.stage === value));
    b.addEventListener("click", () => {
      historyState.stage = value;
      renderHistoryFilters();
      renderHistoryRows();
    });
    return b;
  };
  $("history-stages").replaceChildren(chip("", "All", all.length), ...STAGES.map(([value, label]) => chip(value, label, all.filter((j) => j.status === value).length)));
  setCount("count-history", all.length);
}

function renderHistoryRows() {
  const rows = historyList(historyState.jobs, { stage: historyState.stage, text: historyState.text });
  $("history-rows").replaceChildren(...rows.flatMap(historyRow));
  $("history-empty").hidden = rows.length > 0;
}

$("history-search").addEventListener("input", (e) => {
  historyState.text = e.target.value;
  renderHistoryRows();
});

// ---------- Answers ----------

/** A text box, or a picker when the question has options. */
function valueInput(answer) {
  if (answer.options?.length) {
    const select = labelled(el("select"), answer.question);
    select.append(el("option", { value: "", textContent: "Pick an answer" }), ...answer.options.map((o) => el("option", { value: o, textContent: o })));
    select.value = answer.options.includes(answer.value) ? answer.value : "";
    return select;
  }
  return labelled(el("input", { type: "text", value: answer.value, placeholder: "Your answer" }), answer.question);
}

/** Splits a wording Claude grouped into another question back out on its own. */
function splitButton(wording, question) {
  const split = el("button", { className: "split", type: "button", textContent: "Split" });
  split.addEventListener("click", async () => {
    await api("/answers/split", { wording });
    status(`“${question}” is its own question again.`);
    await load();
  });
  return split;
}

/** Which wordings Claude counted as this question, each with a Split. Null when there are none. */
function groupNotes(answer) {
  const lines = [];
  if (answer.groupedWith) {
    lines.push(el("div", {}, `Counts as “${answer.groupedWith.question}”. `, splitButton(answer.groupedWith.wording, answer.question)));
  }
  for (const other of answer.alsoAsked || []) {
    lines.push(el("div", {}, `Also answers “${other.question}”. `, splitButton(other.wording, other.question)));
  }
  return lines.length ? el("div", { className: "grouped" }, ...lines) : null;
}

function approveWith(answer, input) {
  return async () => {
    if (!input.value.trim()) return status("Type or pick an answer first.");
    await api("/answers/set", { id: answer.id, status: "approved", value: input.value.trim() });
    status(`Saved “${answer.question}”.`);
    await load();
  };
}

/** For a question whose answer is different every time (a security code): it's never asked or saved again. */
function oneOffButton(answer) {
  const button = el("button", { className: "button", type: "button", textContent: "Don't save", title: "Different every time: don't ask or keep an answer" });
  button.addEventListener("click", async () => {
    await api("/answers/one-off", { id: answer.id });
    status(`“${answer.question}” won't be asked or saved again.`);
    await load();
  });
  return button;
}

function neededItem(answer) {
  const input = valueInput(answer);
  const save = el("button", { className: "button primary", type: "button", textContent: "Save" });
  save.addEventListener("click", approveWith(answer, input));
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      save.click();
    }
  });
  const actions = answer.status === "approved" ? [input, save] : [input, save, oneOffButton(answer)];
  return el(
    "div",
    { className: "job" },
    el("div", { className: "title", textContent: answer.question }),
    el("div", { className: "row answer-row" }, ...actions),
    groupNotes(answer),
  );
}

function candidateItem(answer) {
  const item = el("div", { className: "job" }, el("div", { className: "title", textContent: answer.question }));
  const approve = el("button", { className: "button primary", type: "button", textContent: "Approve" });
  const deny = el("button", { className: "button", type: "button", textContent: "Deny" });
  const edit = el("button", { className: "button", type: "button", textContent: "Edit" });
  approve.addEventListener("click", async () => {
    await api("/answers/set", { id: answer.id, status: "approved" });
    status(`Approved “${answer.question}”.`);
    await load();
  });
  deny.addEventListener("click", async () => {
    await api("/answers/set", { id: answer.id, status: "denied" });
    status(`Denied “${answer.question}”.`);
    await load();
  });
  edit.addEventListener("click", () => item.replaceWith(neededItem(answer)));
  item.append(
    el("div", { className: "row" }, el("span", { className: "grow" }, el("span", { className: "value", textContent: answer.value })), approve, deny, edit, oneOffButton(answer)),
  );
  if (answer.alongside)
    item.append(
      el("div", {
        className: "replaces",
        textContent: `Approving adds it alongside ${answer.alongside.map((v) => `“${v}”`).join(", ")}; each form takes the newest one that fits.`,
      }),
    );
  const notes = groupNotes(answer);
  if (notes) item.append(notes);
  return item;
}

function approvedItem(answer) {
  const item = el("div", { className: "job" }, el("div", { className: "title", textContent: answer.question }));
  const edit = el("button", { className: "button", type: "button", textContent: "Edit" });
  edit.addEventListener("click", () => item.replaceWith(neededItem(answer)));
  item.append(el("div", { className: "row" }, el("span", { className: "grow" }, el("span", { className: "value", textContent: answer.value })), edit));
  const notes = groupNotes(answer);
  if (notes) item.append(notes);
  return item;
}

async function loadAnswers() {
  const { answers } = await api("/answers");
  const groups = groupAnswers(answers);
  fill("needed", groups.needed.map(neededItem), "No questions waiting on you.");
  fill("candidates", groups.candidates.map(candidateItem), "No candidates to review.");
  fill("approved", groups.approved.map(approvedItem), "No approved answers yet.");
  setCount("count-answers", groups.needed.length + groups.candidates.length, true);
}

// ---------- Gaps ----------

function renderGaps(gaps) {
  const most = Math.max(1, ...gaps.map((g) => g.count));
  fill(
    "gap-list",
    gaps.map(({ gap, count }) => {
      const bar = el("div", { className: "gap-bar" });
      bar.style.transform = `scaleX(${count / most})`;
      return el(
        "div",
        { className: "gap" },
        el("div", {}, el("div", { textContent: gap }), bar),
        el("span", { className: "gap-count", textContent: `${count} posting${count === 1 ? "" : "s"}` }),
      );
    }),
    "No gaps recorded yet. They appear as jobs are prepared.",
  );
}

// ---------- loading ----------

async function loadJobs() {
  const [{ jobs }, { gaps }, sweep] = await Promise.all([api("/jobs"), api("/gaps"), api("/sweep")]);
  renderSweep(sweep);
  renderToday(jobs);
  renderGaps(gaps);
  historyState.jobs = jobs;
  renderHistoryFilters();
  renderHistoryRows();
}

/** Searches Gmail now (the helper also checks every 15 minutes) for confirmations and rejections, and adds or
 *  updates applications from them, so an application the extension couldn't track still lands in History. */
$("check-email").addEventListener("click", async () => {
  const button = $("check-email");
  button.disabled = true;
  button.textContent = "Checking…";
  status("Checking your email…", { sticky: true });
  try {
    const { configured, changes } = await api("/inbox/check");
    if (!configured) {
      status("Email checking isn't set up yet: the inbox script needs deploying and its address and key in config.local.json.", { sticky: true });
      return;
    }
    status(inboxSummary(changes), { sticky: changes.length > 0 });
    if (changes.length) await loadJobs();
  } catch (e) {
    status(`Couldn't check email: ${e.message}`, { sticky: true });
  } finally {
    button.disabled = false;
    button.textContent = "Check email";
  }
});

/** Everything, after one of the user's actions. */
async function load() {
  try {
    await Promise.all([loadJobs(), loadAnswers()]);
  } catch (e) {
    status(`Couldn't load: ${e.message}. Is the helper running?`, { sticky: true });
  }
}

/** The timer waits while anything is open or being typed, so a refresh never wipes it. */
function quiet() {
  const active = document.activeElement;
  const typing = active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
  return !typing && !document.querySelector("iframe.pdf, details[open]") && !historyState.open.size;
}

showTab(location.hash.slice(1));
status("Loading…", { sticky: true });
load().then(() => {
  if ($("status").textContent === "Loading…") status("");
});
const refreshFailed = (e) => status(`Couldn't refresh: ${e.message}. Is the helper running?`, { sticky: true });
setInterval(() => {
  if (!quiet()) return;
  loadJobs().catch(refreshFailed);
}, REFRESH_MS);

/** Coming back to the tab refreshes at once: a background tab's timer is slowed, so without
 *  this the app could be minutes stale. Expanded History rows survive a redraw, so only typing, an open resume
 *  preview or an open "What changed" block holds it back. Tab switches fire both events; one refresh is enough. */
let lastReturn = 0;
function onReturn() {
  if (document.visibilityState !== "visible" || Date.now() - lastReturn < 2000) return;
  const active = document.activeElement;
  if ((active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) || document.querySelector("iframe.pdf, details[open]")) return;
  lastReturn = Date.now();
  Promise.all([loadJobs(), loadAnswers()]).catch(refreshFailed);
  checkVersion();
}
document.addEventListener("visibilitychange", onReturn);
window.addEventListener("focus", onReturn);

// A "Reload now" bar once the app's files change or the helper restarts. Errors (a restart in progress) are skipped.
let appVersion = null;
async function checkVersion() {
  const { version } = await api("/app-version").catch(() => ({}));
  if (!version) return;
  appVersion ??= version;
  $("reload").hidden = version === appVersion;
}
$("reload-now").addEventListener("click", () => location.reload());
checkVersion();
setInterval(checkVersion, VERSION_MS);
