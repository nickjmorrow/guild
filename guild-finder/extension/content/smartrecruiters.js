// SmartRecruiters: the application form is jobs.smartrecruiters.com/oneclick-ui/company/<company>/publication/<uuid>,
// an Angular app built from SmartRecruiters' own web components (spl-input, spl-autocomplete, spl-phone-field,
// spl-select, spl-dropzone and the like). Each field is one such element in the page, carrying the label and
// required attributes; its native control is inside its shadow root (City's and the phone number's one level deeper).
//
// Checked live on Pharmaco's form, 2026-11-05: a native value write plus input/change is what Angular records; City is
// chosen by typing and clicking the matching suggestion; a spl-select by clicking its spl-select-option; and the resume
// dropzone uploads as soon as a file lands on its input, then empties the input (the upload shows in its files
// attribute, which hasFile reads).
//
// The second step (.../publication/<uuid>/screening, seen live the same day) puts its questions inside the shadow root
// of <sr-screening-questions-form>, each spl-* element labelled by its [slot="label-content"] child. Its dropdowns are
// spl-autocompletes that list every option on opening; the options are also in the form's definition attribute (JSON),
// which is where readFields gets them. Its radios are spl-radio elements with role="radio" and no native input inside,
// so choosing one clicks that element. The consent "Select all" box isn't a field: it would tick every consent at once.
//
// Ids are "sr:" + the element's id where the page names it (first-name-input, question_<uuid>), else its name, else
// the label, since the spl-form-element_N ids are counters. readJob reads SmartRecruiters' public posting API, which the page's origin may call.
(() => {
  const AH = globalThis.ApplyHelper;
  const FORM = /^https:\/\/jobs\.smartrecruiters\.com\/oneclick-ui\/company\/([^/?#]+)\/publication\/([0-9a-f-]{36})/i;
  const TAGS = "spl-input, spl-textarea, spl-number-field, spl-autocomplete, spl-phone-field, spl-select, spl-dropzone, spl-checkbox, spl-radio-group";

  /** Every element matching sel under root, inside shadow roots too. */
  function deepAll(root, sel) {
    const out = [...root.querySelectorAll(sel)];
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, sel));
    return out;
  }

  const tag = (el) => el.tagName.toLowerCase();
  const nativeIn = (host, sel) => deepAll(host.shadowRoot || host, sel).find((c) => !AH.isSkippable(c)) || null;

  /** The native control a field writes to; the element itself for spl-select and radio groups. */
  function controlOf(host) {
    switch (tag(host)) {
      case "spl-select":
      case "spl-radio-group":
        return host;
      case "spl-dropzone":
        return nativeIn(host, 'input[type="file"]');
      case "spl-checkbox":
        return nativeIn(host, 'input[type="checkbox"]');
      case "spl-phone-field":
        return nativeIn(host, 'input[type="tel"]');
      case "spl-textarea":
        return nativeIn(host, "textarea");
      default:
        return nativeIn(host, "input");
    }
  }

  /** A section's title (the resume's "Resume *"), for elements with no label of their own. */
  function sectionTitle(host) {
    for (let box = host.parentElement; box; box = box.parentElement) {
      const title = box.querySelector("spl-typography-title");
      if (title) return title;
    }
    return null;
  }

  function labelOf(host) {
    const slot = [...host.children].find((c) => AH.attr(c, "slot") === "label-content");
    if (slot && AH.clean(slot.textContent)) return AH.clean(slot.textContent);
    const own = AH.attr(host, "label") || AH.attr(host, "splarialabel") || AH.attr(host, "arialabel");
    if (AH.clean(own)) return AH.clean(own);
    if (tag(host) === "spl-checkbox") return AH.clean(host.textContent);
    const title = sectionTitle(host);
    return title ? AH.clean(title.textContent) : "";
  }

  function requiredOf(host) {
    if (host.hasAttribute("required")) return true;
    const title = AH.attr(host, "label") ? null : sectionTitle(host);
    return !!(title && title.querySelector('[data-test="section-required-mark"]'));
  }

  const optionText = (o) => AH.clean(AH.attr(o, "label") || o.textContent);

  /** The field elements under root in page order, looking inside the shadow roots of everything that isn't a field
   *  itself (the screening step's form), but not inside a field's own. */
  function fieldHosts(root, out = []) {
    for (const el of root.querySelectorAll("*")) {
      if (el.matches(TAGS)) {
        if (!out.includes(el)) out.push(el);
      } else if (el.shadowRoot && !el.closest(TAGS)) fieldHosts(el.shadowRoot, out);
    }
    return out;
  }

  /** The screening step's form definition, for the options of its dropdowns: the question whose id is in the
   *  element's id (question_<uuid>). */
  function questionOf(host) {
    const root = host.getRootNode();
    const form = root && root.host;
    const def = form && AH.attr(form, "definition");
    const qid = (host.id || AH.attr(host, "name")).replace(/^question_/, "");
    if (!def || !qid) return null;
    try {
      return (JSON.parse(def).questions || []).find((q) => q.id === qid) || null;
    } catch {
      return null;
    }
  }

  function questionOptions(host) {
    const q = questionOf(host);
    const fields = (q && (q.questionsFields || q.fields)) || [];
    return fields.flatMap((f) => (f.questionsFieldValues || f.values || []).map((v) => AH.clean(v.label))).filter(Boolean);
  }

  const SELECT_ALL = /^select all\b/i;

  /** Each field once, in page order: { id, host, label, control }. The Easy Apply dropzone (which parses a resume
   *  into the form) isn't a field. */
  function entries(doc) {
    const out = [];
    const counts = new Map();
    for (const host of fieldHosts(doc)) {
      if (host.hasAttribute("disabled") || host.closest('[data-test="apply-with-resume-container"], [aria-hidden="true"]')) continue;
      const control = controlOf(host);
      const label = labelOf(host);
      if (!control || !label || SELECT_ALL.test(label)) continue;
      const named = host.id && !/^spl-/.test(host.id) ? host.id : AH.attr(host, "name");
      let id = "sr:" + (named || label);
      const n = (counts.get(id) || 0) + 1;
      counts.set(id, n);
      if (n > 1) id += ` #${n}`;
      out.push({ id, host, label, control });
    }
    return out;
  }

  /** @returns {Field} */
  function toField(e) {
    const required = requiredOf(e.host);
    switch (tag(e.host)) {
      case "spl-select":
        return AH.field({ id: e.id, label: e.label, type: "select", options: [...e.host.querySelectorAll("spl-select-option")].map(optionText), required });
      case "spl-radio-group":
        return AH.field({ id: e.id, label: e.label, type: "radio", options: [...e.host.querySelectorAll("spl-radio")].map(optionText), required });
      case "spl-dropzone":
        return AH.field({ id: e.id, label: e.label, type: "file", required });
      case "spl-phone-field":
        return AH.field({ id: e.id, label: e.label, type: "tel", required });
      case "spl-autocomplete":
        return AH.field({ id: e.id, label: e.label, type: "select", options: questionOptions(e.host), required });
      default:
        return AH.field({ id: e.id, label: e.label, type: AH.fieldType(e.control), maxLength: AH.maxLengthOf(e.control), required });
    }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** The option meaning value: bestOption's match, else the first whose city part is the value ("Chicago" picks
   *  "Chicago, IL, US" over "Chicago Heights, IL, US"). */
  function matchOption(options, value, text) {
    const best = AH.bestOption(options, value, text);
    if (best) return best;
    const want = AH.clean(value).toLowerCase().split(",")[0].trim();
    return options.find((o) => text(o).toLowerCase().split(",")[0].trim() === want) || null;
  }

  async function chooseSelect(host, value) {
    const options = [...host.querySelectorAll("spl-select-option")];
    const option = matchOption(options, value, optionText);
    if (!option) return false;
    const want = AH.attr(option, "value");
    if (AH.attr(host, "value") === want) return true;
    AH.whileFilling(() => option.click());
    for (let waited = 0; AH.attr(host, "value") !== want && waited < 1000; waited += 50) await sleep(50);
    return AH.attr(host, "value") === want;
  }

  /** A native radio inside the spl-radio is clicked through checkByClick; the screening step's spl-radios have none
   *  (the element itself has role="radio"), so that element is clicked, and only when it isn't already checked. */
  async function chooseRadio(host, value) {
    const radios = [...host.querySelectorAll("spl-radio")];
    const radio = matchOption(radios, value, optionText);
    if (!radio) return false;
    const input = nativeIn(radio, 'input[type="radio"]');
    if (input) return AH.whileFilling(() => AH.checkByClick(input, true));
    const checked = () => AH.attr(radio, "aria-checked") === "true";
    if (checked()) return true;
    if (AH.attr(radio, "role") !== "radio") return false;
    AH.whileFilling(() => radio.click());
    for (let waited = 0; !checked() && waited < 1000; waited += 50) await sleep(50);
    return checked();
  }

  function typeInto(input, text) {
    const view = input.ownerDocument.defaultView || globalThis;
    AH.whileFilling(() => {
      AH.nativeSet(input, "value", text);
      // composed: the autocomplete listens outside the spl-input whose shadow root holds this input.
      input.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
    });
  }

  /** City and other place pickers: type the value (then its city alone), wait for suggestions, click the match. */
  async function chooseSuggestion(input, value) {
    const host = AH.lightHost(input);
    const text = (o) => AH.clean(o.textContent);
    if (input.value && matchOption([{ textContent: input.value }], value, text)) return true;
    const v = AH.clean(value);
    // "" first: a dropdown (the screening step's) lists every option on opening; City lists nothing until typed in.
    for (const query of [...new Set(["", v, v.split(",")[0].trim()])]) {
      input.focus && input.focus();
      typeInto(input, query);
      let items = [];
      for (let waited = 0; waited < (query ? 3000 : 500); waited += 100) {
        await sleep(100);
        items = deepAll(host.shadowRoot || host, "spl-dropdown-item").filter((i) => text(i));
        if (items.length) break;
      }
      const item = matchOption(items, v, text);
      if (item) {
        const option = (item.shadowRoot && item.shadowRoot.querySelector('[role="option"]')) || item;
        AH.whileFilling(() => option.click());
        await sleep(200);
        return !!input.value;
      }
    }
    typeInto(input, "");
    return false;
  }

  /** @type {Adapter} */
  const smartrecruiters = {
    matches: (url) => FORM.test(url),

    async readJob(doc) {
      const url = AH.pageUrl(doc);
      // The tab's title is "Easy apply - <role> - <company>".
      const parts = AH.clean(doc.title)
        .replace(/^easy apply\s*-\s*/i, "")
        .split(/\s+-\s+/);
      const job = { company: parts.length > 1 ? parts.pop() : "", role: parts.join(" - "), jd: "", url };
      const m = FORM.exec(url || "");
      if (!m || typeof globalThis.fetch !== "function") return job;
      try {
        const res = await globalThis.fetch(`https://api.smartrecruiters.com/v1/companies/${m[1]}/postings/${m[2]}`);
        if (!res.ok) return job;
        const p = await res.json();
        const sections = Object.values((p.jobAd && p.jobAd.sections) || {})
          .filter((s) => s && s.text)
          .map((s) => (s.title ? s.title + "\n" : "") + AH.readableText(AH.parseHtml(doc, `<!DOCTYPE html><html><body>${s.text}</body></html>`).body));
        return {
          company: (p.company && p.company.name) || job.company,
          role: p.name || job.role,
          jd: sections.join("\n\n"),
          url,
        };
      } catch {
        return job;
      }
    },

    readFields: (doc) => entries(doc).map(toField),

    /** Shadow roots whose changes index.js watches too: the screening form draws its questions inside one. */
    shadowRoots: (doc) => [...doc.querySelectorAll("sr-screening-questions-form")].map((f) => f.shadowRoot).filter(Boolean),

    locate(doc, id) {
      const e = entries(doc).find((x) => x.id === id);
      return e ? e.control : null;
    },

    /** The field element around a control, for the outline: the screening form's own host would outline every question. */
    markTarget(el) {
      for (let node = el; node; node = node.getRootNode && node.getRootNode().host) {
        if (node.matches && node.matches(TAGS)) {
          // City's spl-input sits inside the spl-autocomplete that is the field.
          const outer = node.getRootNode().host;
          return outer && outer.matches && outer.matches(TAGS) ? outer : node;
        }
      }
      return null;
    },

    isChoice: (el) => /^SPL-(SELECT|RADIO-GROUP)$/.test(el.tagName) || AH.isCombobox(el),

    choose(el, value) {
      if (el.tagName === "SPL-SELECT") return chooseSelect(el, value);
      if (el.tagName === "SPL-RADIO-GROUP") return chooseRadio(el, value);
      return chooseSuggestion(el, value);
    },

    /** The dropzone empties its input once the upload starts; what it holds is in its files attribute. */
    hasFile(input) {
      const host = input && AH.lightHost(input);
      try {
        const files = JSON.parse((host && AH.attr(host, "files")) || "[]");
        return Array.isArray(files) && files.length > 0;
      } catch {
        return false;
      }
    },
  };

  AH.adapters.smartrecruiters = smartrecruiters;
})();
