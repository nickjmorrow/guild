// Lever: jobs.lever.co/<company>/<posting> (the description) and
// .../<posting>/apply (the form). The apply page only carries the posting's
// share text (og:description: the opening paragraphs). When that is under
// 1500 characters, readJob fetches the posting page (same origin, the URL
// without /apply) and reads the full description there; if the fetch fails
// it keeps the share text. So readJob is async here.
(() => {
  const AH = globalThis.ApplyHelper;

  function question(el) {
    return el.closest(".application-question");
  }

  function label(el) {
    const q = question(el);
    const heading = q && q.querySelector(".application-label .text, .application-label");
    if (heading) {
      const t = AH.clean(heading.textContent);
      if (t) return t;
    }
    const l = AH.labelFor(el.ownerDocument, el.id);
    return (l && AH.clean(l.textContent)) || AH.clean(AH.attr(el, "aria-label")) || AH.clean(AH.attr(el, "placeholder"));
  }

  function required(el, group) {
    if (group.some((g) => g.hasAttribute("required"))) return true;
    const q = question(el);
    return !!(q && q.querySelector(".application-label .required"));
  }

  const LEVER = /^https:\/\/jobs\.lever\.co\//;
  const FULL_JD = 1500;

  /** @returns {Job} */
  function readPage(doc) {
    const logo = doc.querySelector(".main-header-logo img");
    const title = AH.clean(doc.title);
    const company = (logo && AH.clean(AH.attr(logo, "alt")).replace(/\s*logo$/i, "")) || title.split(" - ")[0];
    const h2 = doc.querySelector(".posting-header h2, .posting-headline h2");
    const descStart = doc.querySelector('[data-qa="job-description"]');
    const desc = descStart && (descStart.closest(".section-wrapper") || descStart);
    return {
      company,
      role: (h2 && AH.clean(h2.textContent)) || title.split(" - ").slice(1).join(" - "),
      jd: desc ? AH.readableText(desc) : AH.meta(doc, "og:description") || AH.meta(doc, "twitter:description"),
      url: AH.pageUrl(doc),
    };
  }

  /** @type {Adapter} */
  const lever = {
    matches: (url) => LEVER.test(url),

    async readJob(doc) {
      const job = readPage(doc);
      const posting = job.url.replace(/\/apply\/?(?:[?#].*)?$/, "");
      if (job.jd.length >= FULL_JD || posting === job.url || !LEVER.test(posting) || typeof globalThis.fetch !== "function") {
        return job;
      }
      try {
        const res = await globalThis.fetch(posting, { credentials: "same-origin" });
        if (res.ok) {
          const full = readPage(AH.parseHtml(doc, await res.text())).jd;
          if (full.length > job.jd.length) job.jd = full;
        }
      } catch {
        // Keep the share text.
      }
      return job;
    },

    readFields(doc) {
      const root = doc.querySelector("#application-form") || doc.body;
      return AH.collectFields(root, { label, required });
    },

    locate: (doc, id) => AH.locateControl(doc, id),
  };

  AH.adapters.lever = lever;
})();
