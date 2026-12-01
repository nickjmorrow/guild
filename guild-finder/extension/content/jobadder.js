// JobAdder: apply.jobadder.com/<region>/<account>/<job ad>/<token>. The page is
// just the form (server-rendered ASP.NET, jQuery), so there is no description
// and no company name (the logo has empty alt text): readJob gives the role from
// the h1 and leaves company and jd empty for the panel's Company and Job
// description boxes.
//
// Labels are plain <label>s that sit before their control, usually without a
// working for=, so the label is the nearest preceding <label> among the
// siblings of the control or of one of its ancestors. Phone and Mobile are
// "<Name>.FormattedNumber" inputs inside a wrapper; the country picker input
// has no id or name and is skipped by collectFields.
//
// Screening questions (JobAdScreeningQuestion_N) are single-line text inputs
// that hold whole answers, so they read as "textarea" and land in the panel's
// Questions section; setValue writes them like any text input.
(() => {
  const AH = globalThis.ApplyHelper;

  const APPLY = /^https:\/\/apply\.jobadder\.com\//;

  function isPlainLabel(n) {
    return n.tagName === "LABEL" && !n.querySelector("input, textarea, select") && !!AH.clean(n.textContent);
  }

  /** Nearest preceding plain label among the siblings of el and of each ancestor. */
  function precedingLabel(el) {
    const form = el.closest("form") || el.ownerDocument.body;
    for (let node = el; node && node !== form; node = node.parentElement) {
      for (let s = node.previousElementSibling; s; s = s.previousElementSibling) {
        if (isPlainLabel(s)) return AH.clean(s.textContent);
      }
    }
    return "";
  }

  /** "CandidateCoverLetter" -> "Cover letter". */
  function fromName(el) {
    const raw = (AH.attr(el, "name") || el.id).replace(/^Candidate/, "").replace(/\..*$/, "");
    const words = raw.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    return words ? words[0].toUpperCase() + words.slice(1) : "";
  }

  function label(el, group) {
    const type = AH.inputType(el);
    if (type === "radio" || type === "checkbox") {
      const wrap = el.closest(".form-field");
      const l = wrap && [...wrap.querySelectorAll("label")].find(isPlainLabel);
      if (l) return AH.clean(l.textContent);
    }
    const btn = el.closest(".btn-file");
    if (btn) return AH.clean(btn.textContent);
    const own = AH.labelFor(el.ownerDocument, el.id);
    if (own && isPlainLabel(own)) return AH.clean(own.textContent);
    return precedingLabel(el) || AH.clean(AH.attr(el, "placeholder")) || (type === "file" ? fromName(el) : "");
  }

  function required(el, group) {
    return group.some((g) => g.hasAttribute("required"));
  }

  /** @type {Adapter} */
  const jobadder = {
    matches: (url) => APPLY.test(url),

    readJob(doc) {
      const h1 = doc.querySelector("h1");
      return {
        company: "",
        role: AH.clean((h1 && h1.textContent) || doc.title),
        jd: "",
        url: AH.pageUrl(doc),
      };
    },

    readFields(doc) {
      const root = doc.querySelector("#form") || doc.body;
      return AH.collectFields(root, { label, required }).map((f) => (/^JobAdScreeningQuestion_/.test(f.id) && f.type === "text" ? { ...f, type: "textarea" } : f));
    },

    locate: (doc, id) => AH.locateControl(doc, id),
  };

  AH.adapters.jobadder = jobadder;
})();
