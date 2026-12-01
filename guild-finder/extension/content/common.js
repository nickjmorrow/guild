// Shared helpers for the site adapters. Content scripts declared in an MV3
// manifest are classic scripts, so every file adds itself to one namespace,
// globalThis.ApplyHelper, and the manifest lists them in load order:
// common.js, the adapters, then index.js.
//
// The extension never submits a form. Text values go in through the native
// prototype setters plus bubbling input/change events, so React-controlled
// inputs keep them. Radios and checkboxes are the one exception to "no
// clicks": React only records them from a click, so checkByClick clicks a
// native radio/checkbox input (and nothing else) when its state must change.

/**
 * Mirrors Field in helper/fill.ts.
 * @typedef {{
 *   id: string,
 *   label: string,
 *   type: "text"|"email"|"tel"|"url"|"textarea"|"select"|"radio"|"checkbox"|"file",
 *   options?: string[],
 *   maxLength?: number,
 *   required: boolean,
 * }} Field
 *
 * @typedef {{ company: string, role: string, jd: string, url: string }} Job
 *
 * @typedef {{
 *   matches(url: string): boolean,
 *   readJob(doc: Document): Job | Promise<Job>,
 *   readFields(doc: Document): Field[],
 *   locate(doc: Document, id: string): Element | null,
 * }} Adapter
 */
(() => {
  const AH = (globalThis.ApplyHelper = globalThis.ApplyHelper || {});
  /** @type {Record<string, Adapter>} */
  AH.adapters = AH.adapters || {};

  const BLOCK = new Set(["P", "DIV", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "SECTION", "ARTICLE", "TABLE", "TR", "BLOCKQUOTE", "PRE", "HEADER", "FOOTER"]);
  const SKIP_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);
  const TEXT_TYPES = new Set(["email", "tel", "url", "textarea", "file", "radio", "checkbox"]);

  /** Collapse whitespace and drop trailing required markers (*, ✱). */
  function clean(s) {
    return String(s || "")
      .replace(/\s+/g, " ")
      .replace(/[\s*✱]+$/, "")
      .trim();
  }

  /** Text of an element with line breaks between block elements. */
  function readableText(node) {
    let out = "";
    (function walk(n) {
      if (n.nodeType === 3) {
        out += n.data;
        return;
      }
      if (n.nodeType !== 1) return;
      if (n.tagName === "BR") {
        out += "\n";
        return;
      }
      const block = BLOCK.has(n.tagName);
      if (block) out += "\n";
      for (const c of n.childNodes) walk(c);
      if (block) out += "\n";
    })(node);
    return out
      .replace(/[ \t ]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  /** The first element matching the earliest selector in the list that matches anything. */
  function firstMatch(root, selectors) {
    for (const s of selectors) {
      const el = root.querySelector(s);
      if (el) return el;
    }
    return null;
  }

  /** Parse an HTML string into a separate, inert document (no scripts run, nothing loads). */
  function parseHtml(doc, html) {
    const view = doc.defaultView || globalThis;
    return new view.DOMParser().parseFromString(html, "text/html");
  }

  function meta(doc, key) {
    const el = doc.querySelector(`meta[property="${key}"], meta[name="${key}"]`);
    return (el && el.getAttribute("content")) || "";
  }

  function pageUrl(doc) {
    const loc = doc.defaultView && doc.defaultView.location;
    return (loc && loc.href) || meta(doc, "og:url");
  }

  function attr(el, name) {
    return el.getAttribute(name) || "";
  }

  function inputType(el) {
    if (el.tagName === "TEXTAREA") return "textarea";
    if (el.tagName === "SELECT") return "select";
    return (attr(el, "type") || "text").toLowerCase();
  }

  /** Text inputs that open a custom option list (react-select, Ashby autocomplete). */
  function isCombobox(el) {
    return el.tagName === "INPUT" && (attr(el, "role") === "combobox" || /^(true|listbox)$/.test(attr(el, "aria-haspopup")));
  }

  /** @returns {Field["type"]} */
  function fieldType(el) {
    if (isCombobox(el)) return "select";
    const t = inputType(el);
    return t === "select" || TEXT_TYPES.has(t) ? /** @type {any} */ (t) : "text";
  }

  /** Controls that never become fields: hidden inputs, buttons, aria-hidden helpers, captcha. */
  function isSkippable(el) {
    if (SKIP_TYPES.has(inputType(el))) return true;
    if (el.closest('[aria-hidden="true"]')) return true;
    if (/captcha/i.test(attr(el, "name") + " " + el.id)) return true;
    return el.hasAttribute("disabled");
  }

  function byName(root, name) {
    return [...root.querySelectorAll("[name]")].filter((e) => e.getAttribute("name") === name && !isSkippable(e));
  }

  function labelFor(doc, id) {
    if (!id) return null;
    return [...doc.querySelectorAll("label[for]")].find((l) => l.getAttribute("for") === id) || null;
  }

  /**
   * The text of the label tied to a control: a label[for] pointing at its id,
   * else the label that wraps it (an implicit label). The control's own text
   * (a textarea's default value, a select's options) is left out.
   */
  function labelText(el) {
    const l = labelFor(el.ownerDocument, el.id) || el.closest("label");
    if (!l) return "";
    const copy = l.cloneNode(true);
    for (const c of [...copy.querySelectorAll("input, textarea, select")]) c.remove();
    return clean(copy.textContent);
  }

  function textOfIds(doc, ids) {
    return clean(
      ids
        .split(/\s+/)
        .map((i) => doc.getElementById(i))
        .filter(Boolean)
        .map((e) => e.textContent)
        .join(" "),
    );
  }

  /** The text a person sees next to one radio or checkbox. */
  function optionLabel(el) {
    const doc = el.ownerDocument;
    const own = labelFor(doc, el.id) || el.closest("label");
    if (own) {
      const alt = own.querySelector(".application-answer-alternative");
      const t = clean((alt || own).textContent);
      if (t) return t;
    }
    const v = attr(el, "value");
    return v && v !== "on" ? v : attr(el, "name");
  }

  /** Deepest element containing all of els. */
  function commonAncestor(els) {
    let anc = els[0].parentElement;
    while (anc && !els.every((e) => anc.contains(e))) anc = anc.parentElement;
    return anc;
  }

  /** Find a control by id, then by name; a radio/checkbox group by name gives its container. */
  function locateControl(doc, id) {
    const el = doc.getElementById(id);
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return el;
    const named = byName(doc, id);
    if (named.length === 1) return named[0];
    if (named.length > 1) return commonAncestor(named);
    return el;
  }

  function maxLengthOf(el) {
    const n = parseInt(attr(el, "maxlength") || attr(el, "maxLength"), 10);
    return n > 0 ? n : undefined;
  }

  /**
   * @param {Partial<Field> & {id: string, label: string, type: Field["type"], required: boolean}} f
   * @returns {Field}
   */
  function field(f) {
    /** @type {any} */
    const out = { id: f.id, label: f.label, type: f.type };
    if (f.options && f.options.length) out.options = f.options;
    if (f.maxLength) out.maxLength = f.maxLength;
    out.required = !!f.required;
    return out;
  }

  /**
   * Turn the native controls under root into Fields. Radios (and checkboxes
   * sharing a name) become one group Field keyed by the group name.
   * @param {Element} root
   * @param {{ label(el: Element, group: Element[]): string, required(el: Element, group: Element[]): boolean }} site
   * @returns {Field[]}
   */
  function collectFields(root, site) {
    /** @type {Field[]} */
    const out = [];
    const seen = new Set();
    for (const el of root.querySelectorAll("input, textarea, select")) {
      if (isSkippable(el)) continue;
      const type = fieldType(el);
      const name = attr(el, "name");
      const grouped = type === "radio" || type === "checkbox";
      const id = grouped ? name || el.id : el.id || name;
      if (!id || seen.has(id)) continue;
      const group = grouped && name ? byName(root, name) : [el];
      let options;
      if (type === "radio" || (type === "checkbox" && group.length > 1)) options = group.map(optionLabel);
      if (type === "select" && el.tagName === "SELECT") {
        options = [...el.querySelectorAll("option")].filter((o) => attr(o, "value") !== "").map((o) => clean(o.textContent));
      }
      const label = site.label(el, group) || (type === "checkbox" ? optionLabel(el) : "");
      if (!label) continue;
      seen.add(id);
      out.push(field({ id, label, type, options, maxLength: grouped ? undefined : maxLengthOf(el), required: site.required(el, group) }));
    }
    return out;
  }

  /** Call the setter from the element's native prototype, so React's value tracker sees a change. */
  function nativeSet(el, prop, value) {
    const view = (el.ownerDocument && el.ownerDocument.defaultView) || globalThis;
    const ctor = { INPUT: "HTMLInputElement", TEXTAREA: "HTMLTextAreaElement", SELECT: "HTMLSelectElement" }[el.tagName];
    const proto = ctor && view[ctor] && view[ctor].prototype;
    const desc = proto && Object.getOwnPropertyDescriptor(proto, prop);
    if (desc && desc.set) desc.set.call(el, value);
    else el[prop] = value;
  }

  function fire(el, types = ["input", "change"]) {
    const view = (el.ownerDocument && el.ownerDocument.defaultView) || globalThis;
    for (const type of types) el.dispatchEvent(new view.Event(type, { bubbles: true }));
  }

  function same(a, b) {
    return clean(a).toLowerCase() === clean(b).toLowerCase();
  }

  function pick(els, value, labelOf) {
    return els.find((e) => same(labelOf(e), value) || same(attr(e, "value"), value)) || null;
  }

  /**
   * Clicks a native radio or checkbox input
   * when its checked state differs from target, so React sees a real change
   * (the browser then fires input and change itself). Throws for anything
   * else: buttons, links and submit inputs are never clicked.
   * @param {Element} el
   * @param {boolean} target
   * @returns {boolean} whether the input now has the target state
   */
  function checkByClick(el, target = true) {
    const view = (el && el.ownerDocument && el.ownerDocument.defaultView) || globalThis;
    if (!(el instanceof view.HTMLInputElement) || (el.type !== "radio" && el.type !== "checkbox")) {
      throw new Error("checkByClick: only a radio or checkbox input can be clicked");
    }
    if (!!el.checked !== target) el.click();
    return !!el.checked === target;
  }

  function setRadios(radios, value) {
    const r = pick(radios, value, optionLabel);
    return r ? checkByClick(r, true) : false;
  }

  const TRUE = /^(true|yes|on|1|checked)$/i;
  const FALSE = /^(false|no|off|0|unchecked|)$/i;

  /** One checkbox takes "true"/"false"; a group takes option labels separated by ";". */
  function setCheckboxes(boxes, value) {
    let want;
    if (boxes.length === 1 && (TRUE.test(value) || FALSE.test(value))) want = [TRUE.test(value)];
    else {
      const parts = value.split(/\s*[;\n]\s*/).filter(Boolean);
      want = boxes.map((b) => parts.some((p) => same(optionLabel(b), p) || same(attr(b, "value"), p)));
      if (!want.some(Boolean)) return false;
    }
    return boxes.map((b, i) => checkByClick(b, want[i])).every(Boolean);
  }

  /**
   * A yes/no question drawn as two toggle buttons over a hidden checkbox (Ashby): the
   * checkbox drives it, checked pressing Yes and unchecked pressing No (checked live
   * 2026-10-27), so the buttons themselves, submit buttons by default, are never clicked.
   */
  function setYesNo(group, value) {
    const box = [...group.querySelectorAll("input")].find((i) => inputType(i) === "checkbox");
    if (!box || !value || !(TRUE.test(value) || FALSE.test(value))) return false;
    const yes = TRUE.test(value);
    const want = [...group.querySelectorAll("button[aria-pressed]")].find((b) => same(b.textContent, yes ? "Yes" : "No"));
    if (want && attr(want, "aria-pressed") === "true") return true;
    // Unanswered, the box is already unchecked, so pressing No takes a check and an uncheck.
    if (!yes && !box.checked) checkByClick(box, true);
    return checkByClick(box, yes);
  }

  /**
   * Write a value the way a person typing would look to React. Works on a
   * control or on a group container from locate(). Returns false, leaving the
   * field for the user, when writing would need a click: custom comboboxes (an
   * adapter may handle them with chooseOption), file inputs (use attachFile),
   * or no matching option.
   * @param {Element | null} el
   * @param {string} value
   * @returns {boolean}
   */
  function setValue(el, value) {
    if (!el) return false;
    const v = String(value == null ? "" : value);
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) {
      const t = inputType(el);
      if (t === "radio") return setRadios(byName(el.ownerDocument, attr(el, "name")), v);
      if (t === "checkbox") return setCheckboxes([el], v);
      if (t === "file" || isCombobox(el)) return false;
      if (t === "select") {
        const opt = pick([...el.querySelectorAll("option")], v, (o) => o.textContent);
        if (!opt) return false;
        nativeSet(el, "value", attr(opt, "value") || opt.textContent);
        if (!opt.selected) opt.selected = true;
        fire(el);
        return true;
      }
      nativeSet(el, "value", v);
      fire(el);
      return true;
    }
    if (el.querySelector("button[aria-pressed]")) return setYesNo(el, v);
    const inputs = [...el.querySelectorAll("input")].filter((i) => !isSkippable(i));
    const radios = inputs.filter((i) => inputType(i) === "radio");
    if (radios.length) return setRadios(radios, v);
    const boxes = inputs.filter((i) => inputType(i) === "checkbox");
    if (boxes.length) return setCheckboxes(boxes, v);
    const one = el.querySelector("input, textarea, select");
    return one && one !== el ? setValue(one, v) : false;
  }

  const MIME = { pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", txt: "text/plain" };

  /**
   * Put a file on a file input through DataTransfer, then fire change.
   * @param {HTMLInputElement} input
   * @param {ArrayBuffer | Uint8Array} bytes
   * @param {string} name
   */
  function attachFile(input, bytes, name) {
    if (!input || inputType(input) !== "file") return false;
    const view = (input.ownerDocument && input.ownerDocument.defaultView) || globalThis;
    const ext = (name.split(".").pop() || "").toLowerCase();
    const file = new view.File([bytes], name, { type: MIME[ext] || "application/octet-stream" });
    const dt = new view.DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    fire(input);
    return true;
  }

  // ---- react-select comboboxes (Greenhouse) -----------------------------------
  // Greenhouse's menus open on keyup or mouseup (keydown and mousedown alone leave them shut; seen live
  // 2026-10-28) and list options as [role=option] with ids react-select-<input id>-option-N. Picking one
  // takes a click on that option div: never a button, link or submit, and only inside this combobox's menu.

  function comboOptions(input) {
    const doc = input.ownerDocument;
    const own = input.id ? [...doc.querySelectorAll("[role=option]")].filter((o) => o.id.startsWith(`react-select-${input.id}-option`)) : [];
    if (own.length) return own;
    const listbox = doc.getElementById(attr(input, "aria-controls"));
    return listbox ? [...listbox.querySelectorAll("[role=option]")] : [];
  }

  /** What a react-select shows as chosen ("" when nothing is): its input only holds typed text. */
  function comboChoice(input) {
    const control = input.closest('[class*="__control"]');
    const shown = control ? [...control.querySelectorAll('[class*="single-value"], [class*="multi-value__label"]')] : [];
    return shown.map((s) => clean(s.textContent)).join("; ");
  }

  /** The option meaning value: its exact text, else the one option that starts with it ("United States +1"),
   *  else for a place ("Chicago, IL") the site's first match on the city ("Chicago, Illinois, United States"). */
  function bestOption(options, value, textOf = (o) => o.textContent) {
    const text = (o) => clean(textOf(o)).toLowerCase();
    const want = clean(value).toLowerCase();
    const exact = options.find((o) => text(o) === want);
    if (exact) return exact;
    const starts = options.filter((o) => text(o).startsWith(want) && /^\W/.test(text(o).slice(want.length)));
    // "United States +1" over "United States Minor Outlying Islands +1": only a code or symbol after it.
    const suffixed = starts.filter((o) => !/[a-z]/.test(text(o).slice(want.length)));
    if (suffixed.length === 1) return suffixed[0];
    if (starts.length === 1) return starts[0];
    if (!want.includes(",")) return null;
    const city = want.split(",")[0].trim();
    return options.find((o) => text(o).split(",")[0].trim() === city) || null;
  }

  function typeInto(input, text, code) {
    const view = (input.ownerDocument && input.ownerDocument.defaultView) || globalThis;
    whileFilling(() => {
      nativeSet(input, "value", text);
      fire(input, ["input"]);
      input.dispatchEvent(new view.KeyboardEvent("keyup", { bubbles: true, code }));
    });
  }

  async function optionsWithin(input, ms) {
    const sleep = (t) => new Promise((r) => setTimeout(r, t));
    for (let waited = 0; ; waited += 100) {
      const options = comboOptions(input);
      if (options.length || waited >= ms) return options;
      await sleep(100);
    }
  }

  /**
   * Choose value in a react-select: open the menu as it is and, when it lists nothing until you type, type
   * the value (and, for a place, its city) so the search loads; click the matching option. Without one it clears what it typed, closes
   * the menu and returns false, leaving the field for the user.
   * @param {HTMLInputElement} input
   * @param {string} value
   * @returns {Promise<boolean>}
   */
  async function chooseOption(input, value) {
    const v = clean(value);
    if (!input || !isCombobox(input) || !v) return false;
    const city = v.split(",")[0].trim();
    for (const query of [...new Set(["", v, city])]) {
      typeInto(input, query, query ? "KeyA" : "ArrowDown");
      const options = await optionsWithin(input, query ? 2000 : 300);
      const option = bestOption(options, v);
      if (option) {
        whileFilling(() => option.click());
        // React shows the choice on its next render, not during the click.
        for (let waited = 0; comboChoice(input) === "" && waited < 1000; waited += 50) await new Promise((r) => setTimeout(r, 50));
        return comboChoice(input) !== "";
      }
      // A list that shows its options on opening has nothing more to find by typing.
      if (!query && options.length) break;
    }
    typeInto(input, "", "Escape");
    return false;
  }

  // ---- auto-fill support ------------------------------------------------------

  // True while the extension itself is writing values, so its own input/change events don't count as the user's.
  let filling = false;

  /** Runs fn with the extension's own events marked as not the user's. */
  function whileFilling(fn) {
    filling = true;
    try {
      return fn();
    } finally {
      filling = false;
    }
  }

  /** The elements the user changed himself: every input/change event the extension didn't cause, and any
   *  dropdown he clicked or typed in (picking or clearing an option fires neither event). */
  function watchUserEdits(doc) {
    const edited = new Set();
    const note = (e) => {
      if (!filling && e.target) edited.add(e.target);
    };
    const touch = (e) => {
      const control = e.isTrusted && e.target && e.target.closest ? e.target.closest('[class*="__control"]') : null;
      const input = control && [...control.querySelectorAll("input")].find(isCombobox);
      if (input) edited.add(input);
    };
    doc.addEventListener("input", note, true);
    doc.addEventListener("change", note, true);
    doc.addEventListener("mousedown", touch, true);
    doc.addEventListener("keydown", touch, true);
    return edited;
  }

  /** The element in the page itself that holds el: el, or the outermost shadow host around it. */
  function lightHost(el) {
    let out = el;
    for (let root = out.getRootNode && out.getRootNode(); root && root.host; root = out.getRootNode()) out = root.host;
    return out;
  }

  /** True when the user edited this control or anything inside it (a radio group's inputs). A control inside a shadow
   *  root (SmartRecruiters) counts as edited when its host was: the page sees his events on the host. */
  function wasEdited(edited, control) {
    if (!control) return false;
    const host = lightHost(control);
    for (const el of edited) if (el === control || el === host || (control.contains && control.contains(el))) return true;
    return false;
  }

  const MARK_STYLE = "[data-gf-check]{outline:2px dashed #c98a2b !important;outline-offset:2px}" + "[data-gf-missing]{outline:2px solid #c2410c !important;outline-offset:2px}";

  function addMarkStyle(doc, root) {
    if (root.querySelector("style[data-gf]")) return;
    const style = doc.createElement("style");
    style.setAttribute("data-gf", "");
    style.textContent = MARK_STYLE;
    (root === doc ? doc.head || doc.documentElement : root).appendChild(style);
  }

  /** Outline fields the user should check (drafted by Claude) and required ones left empty. A control inside a shadow
   *  root is outlined by the element the adapter names (markTarget: SmartRecruiters' field element), else by its
   *  outermost host; a target inside a shadow root gets the style sheet there, since the page's doesn't reach in. */
  function mark(doc, adapter, checks, missing) {
    addMarkStyle(doc, doc);
    for (const [ids, name] of [
      [checks, "data-gf-check"],
      [missing, "data-gf-missing"],
    ]) {
      for (const id of ids || []) {
        const el = adapter.locate(doc, id);
        if (!el) continue;
        const target = (adapter.markTarget && adapter.markTarget(el)) || lightHost(el);
        const root = target.getRootNode ? target.getRootNode() : doc;
        if (root !== doc && root.host) addMarkStyle(doc, root);
        target.setAttribute(name, "");
      }
    }
  }

  /** What a control holds now, as text: the value, the chosen option's label, or the ticked options' labels. */
  function currentValue(control) {
    if (!control) return "";
    if (control.tagName === "SELECT") {
      const opt = [...control.querySelectorAll("option")].find((o) => o.selected);
      return opt ? clean(opt.textContent) : "";
    }
    if (/^(INPUT|TEXTAREA)$/.test(control.tagName)) {
      const t = inputType(control);
      if (t === "file") return "";
      if (t === "radio" || t === "checkbox") return control.checked ? optionLabel(control) : "";
      if (isCombobox(control) && control.closest('[class*="__control"]')) return comboChoice(control);
      return control.value || "";
    }
    return [...control.querySelectorAll("input")]
      .filter((i) => i.checked)
      .map(optionLabel)
      .join("; ");
  }

  Object.assign(AH, {
    whileFilling,
    watchUserEdits,
    wasEdited,
    mark,
    currentValue,
    clean,
    readableText,
    firstMatch,
    parseHtml,
    meta,
    pageUrl,
    attr,
    inputType,
    isCombobox,
    fieldType,
    isSkippable,
    byName,
    labelFor,
    labelText,
    textOfIds,
    optionLabel,
    commonAncestor,
    locateControl,
    maxLengthOf,
    field,
    collectFields,
    setValue,
    checkByClick,
    attachFile,
    chooseOption,
    bestOption,
    nativeSet,
    lightHost,
  });
})();
