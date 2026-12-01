// Workday: <tenant>.wdN.myworkdayjobs.com/<site>/job/<location>/<posting>/apply/... (and *.myworkdaysite.com).
// The apply flow is a single-page React wizard (Autofill with Resume, My Information, My Experience,
// Application Questions, Voluntary Disclosures, Review) that only shows a form after the user signs in; each
// step replaces the form, and index.js announces the new fields as they appear.
//
// Questions are label[for] on the control, or a <legend> on the fieldset around a radio group; a required
// one carries an <abbr> asterisk or aria-required. Dropdowns are <button aria-haspopup="listbox"> that open
// a popup list: they read as "select" with no options and are left for the user (writing one needs clicks).
// Multiselect search boxes are skipped for the same reason.
//
// The apply page has no description, so readJob fetches the posting from Workday's own JSON
// (/wday/cxs/<tenant>/<site>/job/...), the same data the posting page renders.
(() => {
  const AH = globalThis.ApplyHelper;

  const WORKDAY = /^https:\/\/([^./]+)\.(?:wd\d+\.)?myworkday(?:jobs|site)\.com\//;

  function questionEl(el) {
    const t = AH.inputType(el);
    if (t === "radio" || (t === "checkbox" && AH.byName(el.ownerDocument, AH.attr(el, "name")).length > 1)) {
      const box = el.closest("fieldset");
      const legend = box && box.querySelector("legend");
      if (legend) return legend;
    }
    return AH.labelFor(el.ownerDocument, el.id);
  }

  function label(el) {
    const q = questionEl(el);
    const text = q ? AH.clean(q.textContent) : "";
    return text || AH.clean(AH.attr(el, "aria-label")) || AH.textOfIds(el.ownerDocument, AH.attr(el, "aria-labelledby"));
  }

  function required(el, group = [el]) {
    if (group.some((g) => g.hasAttribute("required") || AH.attr(g, "aria-required") === "true")) return true;
    const q = questionEl(el);
    return !!q && (!!q.querySelector('abbr[title="required" i]') || /\*\s*$/.test(q.textContent));
  }

  /** Dropdown buttons: Workday's single-choice prompts (Country, State, Phone Device Type, Yes/No questions). */
  function dropdowns(root) {
    return [...root.querySelectorAll('button[aria-haspopup="listbox"]')].filter((b) => b.id && !b.closest('[aria-hidden="true"]'));
  }

  // The resume upload (Autofill with Resume, My Experience) is a bare file input with no id, name or label.
  // Once a file is in, Workday lists it as a file-upload-item and may keep the input, emptied; an upload that
  // already lists a file counts as done, or the re-attach check would upload the resume again (seen 2026-11-03).
  const RESUME_ID = "workday-resume";
  const resumeInput = (root) =>
    [...root.querySelectorAll('input[type="file"]')].find((i) => {
      if (i.id || AH.attr(i, "name") || AH.isSkippable(i)) return false;
      const upload = i.closest('[data-automation-id="resumeUpload"], [data-automation-id^="formField-"]') || i.parentElement;
      return !(upload && upload.querySelector('[data-automation-id="file-upload-item"]'));
    }) || null;

  function formRoot(doc) {
    return doc.querySelector('[data-automation-id="applyFlowPage"]') || doc.querySelector("main") || doc.body;
  }

  /** "40 Acme Insurance Solutions Inc." → "Acme Insurance Solutions Inc." (Workday prefixes a company code). */
  const companyName = (name) => AH.clean(name).replace(/^\d+\s+/, "");

  /** The posting's JSON URL, from an apply or posting page URL; "" when the URL isn't a Workday job. */
  function postingJson(url) {
    // https://<tenant>.wdN.myworkdayjobs.com/en-US/<site>/job/<location>/<posting>/apply/... : the locale is optional,
    // and the apply steps come after.
    const m = String(url).match(/^(https:\/\/([^./]+)\.[^/]+)\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/?#]+)\/(job\/[^?#]+?)(?:\/apply(?:\/[^?#]*)?)?\/?(?:[?#].*)?$/);
    return m ? `${m[1]}/wday/cxs/${m[2]}/${m[3]}/${m[4]}` : "";
  }

  function htmlToText(doc, html) {
    return AH.readableText(AH.parseHtml(doc, `<!DOCTYPE html><html><body>${html}</body></html>`).body);
  }

  // ---- My Experience: one entry per job ---------------------------------------------------------------------
  // Each Work Experience entry's controls have ids "workExperience-<n>--<field>"; the section's Add button makes
  // an empty entry. Entries are filled from the resume (the helper's /experience), only where a field is empty,
  // so what Workday parsed from the resume or the user typed stays. Those controls never go through the fill plan.
  const WORK_ID = /^workExperience-\d+--/;

  /** Work Experience entries on the page: their id prefix ("workExperience-12"), in page order. */
  function workEntries(doc) {
    const prefixes = [];
    for (const el of doc.querySelectorAll('[id^="workExperience-"]')) {
      const m = /^(workExperience-\d+)--/.exec(el.id);
      if (m && !prefixes.includes(m[1])) prefixes.push(m[1]);
    }
    return prefixes;
  }

  /** The Work Experience section's Add button ("Add" before the first entry, "Add Another" after). */
  function workAddButton(doc) {
    const heading = [...doc.querySelectorAll("h2, h3, h4, [role=heading]")].find((h) => AH.clean(h.textContent) === "Work Experience");
    for (let box = heading && heading.parentElement; box && box !== doc.body; box = box.parentElement) {
      const add = [...box.querySelectorAll("button")].find((b) => /^Add( Another)?$/i.test(AH.clean(b.textContent)));
      if (add) return add;
      if (box.querySelector('[id^="workExperience-"]') || box.getAttribute("role") === "group") break;
    }
    return null;
  }

  /** Clicks the section's Add button: a plain button that says Add, never a submit or Save and Continue. */
  function pressAdd(button) {
    const view = (button.ownerDocument && button.ownerDocument.defaultView) || globalThis;
    if (!(button instanceof view.HTMLButtonElement) || AH.attr(button, "type") === "submit" || !/^Add( Another)?$/i.test(AH.clean(button.textContent))) {
      throw new Error("pressAdd: only Workday's Add button can be clicked");
    }
    button.click();
  }

  const two = (n) => String(n).padStart(2, "0");

  /** The value each of an entry's controls takes for one job, by the control id's suffix. */
  function entryValues(job) {
    const v = {
      jobTitle: job.title,
      companyName: job.company,
      location: job.location,
      roleDescription: job.description,
    };
    // Ticked only for a job he still has; an entry Workday marked current is left as it is.
    if (job.current) v.currentlyWorkHere = "true";
    if (job.start) Object.assign(v, { "startDate-dateSectionMonth-input": two(job.start.month), "startDate-dateSectionYear-input": String(job.start.year) });
    if (job.end) Object.assign(v, { "endDate-dateSectionMonth-input": two(job.end.month), "endDate-dateSectionYear-input": String(job.end.year) });
    return v;
  }

  const control = (doc, prefix, key) => doc.getElementById(`${prefix}--${key}`);
  const sameCompany = (a, b) => AH.clean(a).toLowerCase() === AH.clean(b).toLowerCase();

  /**
   * Fill Work Experience from jobs (newest first, as on the resume): an entry already naming a company gets that
   * job; empty entries take the rest in order; Add makes entries for any left. skip(el) is true for a control the user
   * edited himself. Returns how many entries were added and how many controls were written.
   */
  async function fillExperience(doc, jobs, skip = () => false) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let added = 0;
    let filled = 0;
    const done = new Set();
    const assigned = new Map();
    for (const prefix of workEntries(doc)) {
      const company = control(doc, prefix, "companyName");
      const name = company ? company.value : "";
      const job = name ? jobs.find((j, i) => !done.has(i) && sameCompany(j.company, name)) : null;
      if (job) {
        done.add(jobs.indexOf(job));
        assigned.set(prefix, job);
      }
    }
    for (const prefix of workEntries(doc)) {
      if (assigned.has(prefix) || (control(doc, prefix, "companyName") || { value: "" }).value) continue;
      const i = jobs.findIndex((_, k) => !done.has(k));
      if (i < 0) break;
      done.add(i);
      assigned.set(prefix, jobs[i]);
    }
    for (let i = 0; i < jobs.length; i++) {
      if (done.has(i)) continue;
      const add = workAddButton(doc);
      if (!add) break;
      const before = workEntries(doc);
      AH.whileFilling(() => pressAdd(add));
      let fresh = null;
      for (let waited = 0; !fresh && waited < 3000; waited += 100) {
        await sleep(100);
        fresh = workEntries(doc).find((p) => !before.includes(p)) || null;
      }
      if (!fresh) break;
      added++;
      done.add(i);
      assigned.set(fresh, jobs[i]);
    }
    for (const [prefix, job] of assigned) {
      for (const [key, value] of Object.entries(entryValues(job))) {
        const el = control(doc, prefix, key);
        if (!el || skip(el)) continue;
        if (AH.inputType(el) === "checkbox") {
          if (AH.whileFilling(() => AH.setValue(el, value))) filled++;
        } else if (!AH.currentValue(el) && AH.whileFilling(() => AH.setValue(el, value))) filled++;
      }
    }
    return { added, filled };
  }

  /** @type {Adapter} */
  const workday = {
    matches: (url) => WORKDAY.test(url) && /\/job\/.+\/apply(\/|\?|#|$)/.test(url),

    async readJob(doc) {
      const url = AH.pageUrl(doc);
      const h = doc.querySelector('[data-automation-id="jobTitleHeading"], [data-automation-id="jobPostingHeader"]');
      const job = { company: "", role: h ? AH.clean(h.textContent) : "", jd: "", url };
      const json = postingJson(url);
      if (!json || typeof globalThis.fetch !== "function") return job;
      try {
        const res = await globalThis.fetch(json, { credentials: "same-origin", headers: { Accept: "application/json" } });
        if (res.ok) {
          const data = await res.json();
          const info = (data && data.jobPostingInfo) || {};
          job.company = companyName((data.hiringOrganization && data.hiringOrganization.name) || "");
          job.role = job.role || AH.clean(info.title);
          if (info.jobDescription) job.jd = htmlToText(doc, info.jobDescription);
        }
      } catch {
        // Keep what the page shows.
      }
      if (!job.company) job.company = (url.match(WORKDAY) || [])[1] || "";
      return job;
    },

    readFields(doc) {
      const root = formRoot(doc);
      // A multiselect prompt (How Did You Hear About Us?, Country Phone Code) is a search box whose choices show as
      // chips; typing into it chooses nothing, so it's left for the user like the dropdowns.
      const fields = AH.collectFields(root, { label, required }).filter((f) => {
        const el = doc.getElementById(f.id);
        return !(el && el.closest('[data-automation-id="multiselectInputContainer"]')) && !WORK_ID.test(f.id);
      });
      const buttons = dropdowns(root)
        .filter((b) => !WORK_ID.test(b.id))
        .map((b) => ({ b, label: label(b) }))
        .filter((x) => x.label)
        // One already showing a choice (the value is the option's id) isn't flagged as missing.
        .map((x) => AH.field({ id: x.b.id, label: x.label, type: "select", required: required(x.b) && !AH.attr(x.b, "value") }));
      const file = resumeInput(root);
      if (file) buttons.unshift(AH.field({ id: RESUME_ID, label: "Resume", type: "file", required: required(file) }));
      // Keep the page's order: a dropdown sits between the text fields around it.
      const controls = [...root.querySelectorAll("input, textarea, select, button")];
      const at = (f) => controls.indexOf(f.id === RESUME_ID ? file : doc.getElementById(f.id) || AH.byName(doc, f.id)[0]);
      return [...fields, ...buttons].sort((a, b) => at(a) - at(b));
    },

    hasExperience: (doc) => !!workAddButton(doc) || workEntries(doc).length > 0,

    fillExperience,

    locate: (doc, id) => (id === RESUME_ID ? resumeInput(formRoot(doc)) : AH.locateControl(doc, id)),
  };

  workday.postingJson = postingJson;
  AH.adapters.workday = workday;
})();
