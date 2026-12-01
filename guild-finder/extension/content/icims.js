// iCIMS: <tenant>.icims.com/jobs/<id>/<slug>/<page>. The top page is the company's branding; the posting,
// login and application pages (candidate, questions, ...) are a same-origin iframe whose URL carries in_iframe=1,
// so that frame is the one matched. Its forms are plain HTML: label[for] on each control, a radio group's question
// in the fieldset legend, native selects.
//
// The application pages don't show the description, so readJob fetches the posting page
// (/jobs/<id>/<slug>/job?in_iframe=1) and reads .iCIMS_JobContent there.
(() => {
  const AH = globalThis.ApplyHelper;

  const ICIMS = /^https:\/\/([^./]+)\.icims\.com\/jobs\/(\d+)\/([^/?#]+)(?:\/[^?#]*)?\?(?:[^#]*&)?in_iframe=1(?:[&#]|$)/;

  function label(el, group) {
    const doc = el.ownerDocument;
    if (group.length > 1 || AH.inputType(el) === "radio") {
      const box = el.closest("fieldset");
      const legend = box && box.querySelector("legend");
      if (legend && AH.clean(legend.textContent)) return AH.clean(legend.textContent);
    }
    const l = AH.labelFor(doc, el.id);
    return (l && AH.clean(l.textContent)) || AH.clean(AH.attr(el, "aria-label")) || AH.labelText(el);
  }

  function required(el, group) {
    if (group.some((g) => g.hasAttribute("required") || AH.attr(g, "aria-required") === "true")) return true;
    const l = AH.labelFor(el.ownerDocument, el.id);
    return !!l && /\*\s*$/.test(l.textContent);
  }

  /** "careers-acmelabs" → "acmelabs": iCIMS hosts put the company after a "careers-" prefix. */
  const tenantName = (tenant) => tenant.replace(/^(careers|jobs|uscareers|external)-/i, "");

  function readPosting(doc) {
    const h1 = doc.querySelector("h1.iCIMS_Header, .iCIMS_JobHeaderGroup h1, h1");
    const content = doc.querySelector(".iCIMS_JobContent");
    return { role: h1 ? AH.clean(h1.textContent) : "", jd: content ? AH.readableText(content) : "" };
  }

  /** @type {Adapter} */
  const icims = {
    matches: (url) => ICIMS.test(url),

    async readJob(doc) {
      const url = AH.pageUrl(doc);
      const m = url.match(ICIMS) || [];
      const job = { company: tenantName(m[1] || ""), ...readPosting(doc), url };
      if (job.jd || !m[0] || typeof globalThis.fetch !== "function") return job;
      try {
        const posting = `https://${m[1]}.icims.com/jobs/${m[2]}/${m[3]}/job?in_iframe=1`;
        const res = await globalThis.fetch(posting, { credentials: "same-origin" });
        if (res.ok) {
          const page = readPosting(AH.parseHtml(doc, await res.text()));
          job.jd = page.jd;
          job.role = job.role || page.role;
        }
      } catch {
        // Keep what the page shows.
      }
      return job;
    },

    readFields(doc) {
      const root = doc.querySelector("form#cp_form, form.iCIMS_Form, main form, form") || doc.body;
      // A section iCIMS keeps hidden (the GDPR consent for EU residents) isn't part of this application.
      return AH.collectFields(root, { label, required }).filter((f) => {
        const el = AH.locateControl(doc, f.id);
        return !(el && el.closest('[style*="display: none"], [style*="display:none"]'));
      });
    },

    locate: (doc, id) => AH.locateControl(doc, id),
  };

  AH.adapters.icims = icims;
})();
