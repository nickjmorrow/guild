// Ashby: jobs.ashbyhq.com/<org>/<posting> (Overview) and .../application.
// The page is a React app; every question sits in a [data-field-path] entry.
//
// Ids: text and file inputs use their id; radio groups use the radio name;
// checkbox groups, yes/no button questions and autocomplete dropdowns have no
// shared name, so they use the entry's data-field-path.
//
// Yes/no questions are two buttons over a hidden checkbox; they read as "radio"
// with Yes/No, and setValue answers them through the checkbox. Dropdowns are
// autocomplete comboboxes whose options only exist once opened; writing one
// needs a click, so they read as "select" with no options and setValue returns
// false for them: the panel flags them for the user.
//
// Native radios and checkboxes go through checkByClick: React records them
// only from a click (a checked-setter plus input/change is undone on the next
// render; checked live 2026-10-18).
//
// The /application page doesn't render the description. readJob falls back to
// the posting JSON Ashby puts in a script tag (window.__appData).
(() => {
  const AH = globalThis.ApplyHelper;

  function entries(doc) {
    return [...doc.querySelectorAll("[data-field-path]")];
  }

  function entryFor(doc, path) {
    return entries(doc).find((e) => e.getAttribute("data-field-path") === path) || null;
  }

  function title(entry) {
    return entry.querySelector(".ashby-application-form-question-title") || entry.querySelector("label");
  }

  function entryLabel(entry) {
    const t = title(entry);
    return t ? AH.clean(t.textContent) : "";
  }

  function entryRequired(entry, controls) {
    const t = title(entry);
    return (!!t && /(^|\s)_required_/.test(AH.attr(t, "class"))) || controls.some((c) => c.hasAttribute("required"));
  }

  /** @returns {Field | null} */
  function readEntry(entry) {
    const path = entry.getAttribute("data-field-path");
    const label = entryLabel(entry);
    if (!label) return null;
    const buttons = [...entry.querySelectorAll("button[aria-pressed]")];
    const controls = [...entry.querySelectorAll("input, textarea, select")].filter((c) => !AH.isSkippable(c));
    const required = entryRequired(entry, controls);
    if (buttons.length) {
      return AH.field({ id: path, label, type: "radio", options: buttons.map((b) => AH.clean(b.textContent)), required });
    }
    const radios = controls.filter((c) => AH.inputType(c) === "radio");
    if (radios.length) {
      return AH.field({ id: AH.attr(radios[0], "name") || path, label, type: "radio", options: radios.map(AH.optionLabel), required });
    }
    const boxes = controls.filter((c) => AH.inputType(c) === "checkbox");
    if (boxes.length) {
      const options = boxes.length > 1 ? boxes.map(AH.optionLabel) : undefined;
      return AH.field({ id: path, label, type: "checkbox", options, required });
    }
    const el = controls[0];
    if (!el) return null;
    if (AH.isCombobox(el)) return AH.field({ id: path, label, type: "select", required });
    const type = AH.fieldType(el);
    const options = el.tagName === "SELECT" ? [...el.querySelectorAll("option")].filter((o) => AH.attr(o, "value") !== "").map((o) => AH.clean(o.textContent)) : undefined;
    return AH.field({ id: el.id || AH.attr(el, "name") || path, label, type, options, maxLength: AH.maxLengthOf(el), required });
  }

  function appData(doc) {
    for (const s of doc.querySelectorAll("script")) {
      const m = (s.textContent || "").match(/window\.__appData\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
      if (!m) continue;
      try {
        return JSON.parse(m[1]);
      } catch {
        return null;
      }
    }
    return null;
  }

  function htmlToText(doc, html) {
    return AH.readableText(AH.parseHtml(doc, `<!DOCTYPE html><html><body>${html}</body></html>`).body);
  }

  /** @type {Adapter} */
  const ashby = {
    matches: (url) => /^https:\/\/jobs\.ashbyhq\.com\//.test(url),

    readJob(doc) {
      const t = AH.clean(doc.title);
      const at = t.lastIndexOf(" @ ");
      const h1 = doc.querySelector(".ashby-job-posting-heading");
      const desc = doc.querySelector(".ashby-job-posting-description");
      const data = desc ? null : appData(doc);
      const posting = (data && data.posting) || {};
      return {
        company: at >= 0 ? t.slice(at + 3) : (data && data.organization && data.organization.name) || "",
        role: (h1 && AH.clean(h1.textContent)) || AH.meta(doc, "og:title") || posting.title || (at >= 0 ? t.slice(0, at) : t),
        jd: desc ? AH.readableText(desc) : posting.descriptionHtml ? htmlToText(doc, posting.descriptionHtml) : "",
        url: AH.pageUrl(doc),
      };
    },

    readFields(doc) {
      /** @type {Field[]} */
      const out = [];
      const seen = new Set();
      for (const entry of entries(doc)) {
        const f = readEntry(entry);
        if (f && !seen.has(f.id)) {
          seen.add(f.id);
          out.push(f);
        }
      }
      return out;
    },

    locate(doc, id) {
      const el = doc.getElementById(id);
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return el;
      const entry = entryFor(doc, id);
      if (entry) {
        const combo = [...entry.querySelectorAll("input")].find(AH.isCombobox);
        return combo || entry;
      }
      return AH.locateControl(doc, id);
    },
  };

  AH.adapters.ashby = ashby;
})();
