// Workable: apply.workable.com/<account>/j/<shortcode>/apply/. A React page that draws the form after load. readJob
// takes role and company from the page title ("<role> - <company> - Application") and the description from the API
// the page itself calls (/api/v2/accounts/<account>/jobs/<shortcode>, same origin).
//
// Each control is labelled by a span (aria-labelledby, "<name>_label"); required ones have aria-required or
// required. Fields are keyed by the stable data-ui name, since a file input's own id is random on every load.
//
// - A Yes/No question is a fieldset[role=radiogroup] whose radios are aria-hidden; clicking the radio ticks it, but
//   React only settles checked a moment later (seen live 2026-11-10), so choose waits for it.
// - A dropdown is a readonly role=combobox input whose options appear in its listbox only once it is clicked.
// - City, postcode and country are aria-hidden copies the address autocomplete fills; they're left out.
(() => {
  const AH = globalThis.ApplyHelper;

  const APPLY = /^https:\/\/apply\.workable\.com\/([^/?#]+)\/j\/([^/?#]+)\/apply/;
  const SETTLE_MS = 1500;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const form = (doc) => doc.querySelector('form[data-ui="application-form"]') || doc.body;

  /** The question's own label: the first aria-labelledby id (a file input's second is its "Choose file" button). */
  function labelOf(doc, el) {
    const first = AH.attr(el, "aria-labelledby").split(/\s+/)[0];
    return first ? AH.textOfIds(doc, first) : "";
  }

  const isRequired = (el) => AH.attr(el, "aria-required") === "true" || el.hasAttribute("required");

  function radioField(doc, group) {
    const radios = [...group.querySelectorAll('input[type="radio"]')];
    return AH.field({
      id: AH.attr(group, "data-ui"),
      label: labelOf(doc, group),
      type: "radio",
      options: radios.map(AH.optionLabel),
      required: radios.some(isRequired),
    });
  }

  function controlField(doc, el) {
    const holder = el.closest("[data-ui]");
    const id = AH.attr(el, "data-ui") || AH.attr(el, "name") || (holder && AH.attr(holder, "data-ui"));
    const label = labelOf(doc, el);
    if (!id || !label) return null;
    return AH.field({ id, label, type: AH.fieldType(el), maxLength: AH.maxLengthOf(el), required: isRequired(el) });
  }

  /** The radio a question is answered with, by its label (YES/NO) or value (true/false). */
  function radioFor(group, value) {
    const radios = [...group.querySelectorAll('input[type="radio"]')];
    const want = AH.clean(value).toLowerCase();
    return radios.find((r) => AH.optionLabel(r).toLowerCase() === want || AH.attr(r, "value") === want) || null;
  }

  async function chooseRadio(group, value) {
    const radio = radioFor(group, value);
    if (!radio) return false;
    if (!radio.checked) AH.whileFilling(() => AH.checkByClick(radio, true));
    for (let waited = 0; !radio.checked && waited < SETTLE_MS; waited += 50) await sleep(50);
    return !!radio.checked;
  }

  async function chooseDropdown(input, value) {
    if (!AH.clean(value)) return false;
    const listbox = () => input.ownerDocument.getElementById(AH.attr(input, "aria-controls"));
    const options = () => {
      const box = listbox();
      return box ? [...box.querySelectorAll("[role=option]")] : [];
    };
    const view = input.ownerDocument.defaultView || globalThis;
    AH.whileFilling(() => {
      for (const type of ["mousedown", "mouseup", "click"]) input.dispatchEvent(new view.MouseEvent(type, { bubbles: true }));
    });
    for (let waited = 0; !options().length && waited < SETTLE_MS; waited += 50) await sleep(50);
    const option = AH.bestOption(options(), value);
    if (!option) {
      AH.whileFilling(() => input.dispatchEvent(new view.KeyboardEvent("keydown", { bubbles: true, key: "Escape" })));
      return false;
    }
    AH.whileFilling(() => option.click());
    for (let waited = 0; !input.value && waited < SETTLE_MS; waited += 50) await sleep(50);
    return !!input.value;
  }

  /** @type {Adapter} */
  const workable = {
    matches: (url) => APPLY.test(url),

    async readJob(doc) {
      const url = AH.pageUrl(doc);
      const parts = AH.clean(doc.title)
        .replace(/\s+-\s+Application$/, "")
        .split(" - ");
      const job = { company: parts.length > 1 ? parts.pop() : "", role: parts.join(" - "), jd: "", url };
      const m = APPLY.exec(url);
      if (!m || typeof globalThis.fetch !== "function") return job;
      try {
        const res = await globalThis.fetch(`https://apply.workable.com/api/v2/accounts/${m[1]}/jobs/${m[2]}`, { credentials: "same-origin" });
        if (!res.ok) return job;
        const data = await res.json();
        const html = [data.description, data.requirements, data.benefits].filter(Boolean).join("");
        if (html) job.jd = AH.readableText(AH.parseHtml(doc, `<!DOCTYPE html><html><body>${html}</body></html>`).body);
        if (data.title) job.role = data.title;
      } catch {
        // Keep what the title gave.
      }
      return job;
    },

    readFields(doc) {
      const out = [];
      for (const el of form(doc).querySelectorAll('input, textarea, fieldset[role="radiogroup"]')) {
        if (el.tagName === "FIELDSET") {
          out.push(radioField(doc, el));
          continue;
        }
        if (AH.isSkippable(el)) continue;
        const f = controlField(doc, el);
        if (f) out.push(f);
      }
      return out;
    },

    locate(doc, id) {
      const named = doc.getElementById(id);
      if (named && /^(INPUT|TEXTAREA)$/.test(named.tagName)) return named;
      const holder = [...form(doc).querySelectorAll("[data-ui]")].find((e) => AH.attr(e, "data-ui") === id);
      if (!holder || /^(INPUT|TEXTAREA|FIELDSET)$/.test(holder.tagName)) return holder || null;
      return holder.querySelector("input[role=combobox]") || holder.querySelector("input:not([aria-hidden]), textarea");
    },

    isChoice: (el) => el.tagName === "FIELDSET" || AH.isCombobox(el),

    choose: (el, value) => (el.tagName === "FIELDSET" ? chooseRadio(el, value) : chooseDropdown(el, value)),
  };

  AH.adapters.workable = workable;
})();
