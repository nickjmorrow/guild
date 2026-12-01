// Wellfound: wellfound.com/jobs?job_listing_slug=<id>-<slug>, /jobs/<id>-<slug>
// and /company/<company>/jobs/<id>-<slug>. A React single-page app: the job is
// a modal (or slide-in) over the search page, and the user's click on Apply opens
// a second dialog, [data-test=JobApplication-Modal], holding the form.
//
// readFields reads only inside that dialog; with it closed there are no
// fields, and readJob sets needsApplyDialog so the panel can say so. The
// extension never clicks Apply or Send application: the user opens the dialog.
//
// Each custom question is a <label> that wraps its textarea or input (an
// implicit label, no for=). Ids are the element ids, like
// "form-input--customQuestionAnswers[369177][answer]"; locate also takes the
// bare name. Both contain brackets, so nothing here builds a selector from
// them: lookups go through getElementById and name comparison.
//
// There is no file input. The resume comes from the Wellfound profile, so
// readJob sets resumeFromProfile and the panel offers no attach.
(() => {
  const AH = globalThis.ApplyHelper;

  const DIALOG = "[data-test=JobApplication-Modal]";
  const JOB = "[data-test=JobListingSlideIn]";

  function label(el) {
    return AH.labelText(el) || AH.clean(AH.attr(el, "aria-label")) || AH.clean(AH.attr(el, "placeholder"));
  }

  function required(el) {
    return el.hasAttribute("required") || AH.attr(el, "aria-required") === "true";
  }

  /** The newest application dialog that isn't hidden (React leaves closed ones behind, aria-hidden). */
  function openDialog(doc) {
    const all = [...doc.querySelectorAll(DIALOG)].filter((d) => !d.closest('[aria-hidden="true"]'));
    return all[all.length - 1] || null;
  }

  function headingText(root, re) {
    return [...root.querySelectorAll("h2")].find((h) => re.test(AH.clean(h.textContent))) || null;
  }

  /** The text of every sibling after a heading up to the next h2, else the heading's parent minus the heading. */
  function sectionText(h) {
    const parts = [];
    for (let n = h.nextElementSibling; n && n.tagName !== "H2"; n = n.nextElementSibling) parts.push(AH.readableText(n));
    if (parts.length) return parts.filter(Boolean).join("\n\n");
    const copy = h.parentElement.cloneNode(true);
    const own = copy.querySelector("h2");
    if (own) own.remove();
    return AH.readableText(copy);
  }

  function linkText(root, selector) {
    for (const a of root.querySelectorAll(selector)) {
      const t = AH.clean(a.textContent);
      if (t) return t;
    }
    return "";
  }

  /** @type {Adapter} */
  const wellfound = {
    origin: "https://wellfound.com",

    matches: (url) => /^https:\/\/wellfound\.com\/(jobs([/?#]|$)|company\/[^/?#]+\/jobs\/)/.test(url),

    readJob(doc) {
      const dialog = openDialog(doc);
      const job = doc.querySelector(JOB) || doc;
      const header = doc.querySelector("[data-test=JobListingCompanyHeader]");
      const h1 = job.querySelector("h1") || (dialog && dialog.querySelector("h1")) || doc.querySelector("h1");
      const about = headingText(job, /^about the job$/i);
      const company = headingText(job, /^about the company$/i);
      const jd = [about && sectionText(about), company && "About the company\n" + sectionText(company)].filter(Boolean).join("\n\n");
      return {
        company: (header && linkText(header, "a")) || (dialog && linkText(dialog, 'a[href^="/company/"]')) || "",
        role: (h1 && AH.clean(h1.textContent)) || "",
        jd,
        url: AH.pageUrl(doc),
        needsApplyDialog: !dialog,
        resumeFromProfile: true,
      };
    },

    readFields(doc) {
      const dialog = openDialog(doc);
      if (!dialog) return [];
      return AH.collectFields(dialog.querySelector("form") || dialog, { label, required });
    },

    locate(doc, id) {
      const dialog = openDialog(doc);
      if (!dialog) return null;
      const el = [...dialog.querySelectorAll("[id]")].find((e) => e.id === id);
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return el;
      const named = AH.byName(dialog, id);
      return named.length === 1 ? named[0] : null;
    },
  };

  AH.adapters.wellfound = wellfound;
})();
