// JazzHR: <company>.applytojob.com/apply/<job id>/<slug>. The description and the application form are on the same
// server-rendered page (jQuery). readJob reads the JobPosting JSON-LD the page carries.
//
// Labels are label[for]s ending in an <i class="asterisk">*</i> when required. The address block is one label with
// four inputs; City, State/Province and Postal are labelled only by their placeholders.
//
// A questionnaire question with fixed answers (Yes/No) is drawn as checkboxes, one per answer, each with its own
// name, plus a hidden input (resumator-questionnaire-qN, the target of the question's label) that the page's script
// copies the ticked answer into. Only one answer is kept, so the question reads as a radio group keyed by that hidden
// input's id, and locate gives its .form-group.
//
// The resume file input sits in a wrapper hidden until "Attach resume" is clicked; attaching to it works without the
// click. The paste-resume textarea and the hidden XML textarea are left out. The reCAPTCHA is the user's.
(() => {
  const AH = globalThis.ApplyHelper;

  const APPLY = /^https:\/\/[^./]+\.applytojob\.com\/apply\/[^/?#]+\/[^/?#]+/;
  const QUESTION_BOX = "resumator-questionnaire-checkbox";
  const LEFT_OUT = new Set(["resumator-resumetext-value", "resumator-xml-value"]);
  const NO_ANSWER = "resumator_no_selection";

  const form = (doc) => doc.querySelector("#form_submit_new_resume") || doc.body;

  /** A label's text without its required asterisk. */
  function labelOf(label) {
    const copy = label.cloneNode(true);
    for (const a of [...copy.querySelectorAll(".asterisk")]) a.remove();
    return AH.clean(copy.textContent).replace(/\s*\*$/, "");
  }

  const isRequired = (label) => !!(label && label.querySelector(".asterisk"));

  /** The hidden answer input of the question a checkbox belongs to. */
  function answerInput(box) {
    const group = box.closest(".form-group");
    return group && group.querySelector('input[type="hidden"][id^="resumator-questionnaire-q"]');
  }

  function questionField(doc, answer) {
    const group = answer.closest(".form-group");
    const label = AH.labelFor(doc, answer.id);
    const boxes = [...group.querySelectorAll("." + QUESTION_BOX)];
    return AH.field({
      id: answer.id,
      label: label ? labelOf(label) : "",
      type: "radio",
      options: boxes.map(AH.optionLabel),
      required: isRequired(label),
    });
  }

  function controlField(doc, el) {
    const label = AH.labelFor(doc, el.id);
    const text = label ? labelOf(label) : AH.clean(AH.attr(el, "placeholder"));
    if (!text) return null;
    const options = el.tagName === "SELECT" ? [...el.querySelectorAll("option")].filter((o) => AH.attr(o, "value") !== NO_ANSWER).map((o) => AH.clean(o.textContent)) : undefined;
    return AH.field({ id: el.id, label: text, type: AH.fieldType(el), options, maxLength: AH.maxLengthOf(el), required: isRequired(label) });
  }

  function posting(doc) {
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const data = JSON.parse(s.textContent || "");
        if (data && data["@type"] === "JobPosting") return data;
      } catch {
        // Not JSON; try the next one.
      }
    }
    return null;
  }

  /** @type {Adapter} */
  const jazzhr = {
    matches: (url) => APPLY.test(url),

    readJob(doc) {
      const p = posting(doc) || {};
      const html = p.description || "";
      return {
        company: (p.hiringOrganization && p.hiringOrganization.name) || "",
        role: p.title || AH.clean(doc.title),
        jd: html ? AH.readableText(AH.parseHtml(doc, `<!DOCTYPE html><html><body>${html}</body></html>`).body) : "",
        url: AH.pageUrl(doc),
      };
    },

    readFields(doc) {
      const out = [];
      const asked = new Set();
      for (const el of form(doc).querySelectorAll("input, textarea, select")) {
        if (AH.isSkippable(el) || LEFT_OUT.has(el.id)) continue;
        if (el.classList.contains(QUESTION_BOX)) {
          const answer = answerInput(el);
          if (!answer || asked.has(answer.id)) continue;
          asked.add(answer.id);
          out.push(questionField(doc, answer));
          continue;
        }
        const f = controlField(doc, el);
        if (f) out.push(f);
      }
      return out;
    },

    locate(doc, id) {
      const el = doc.getElementById(id);
      if (el && AH.inputType(el) === "hidden") return el.closest(".form-group");
      return AH.locateControl(doc, id);
    },
  };

  AH.adapters.jazzhr = jazzhr;
})();
