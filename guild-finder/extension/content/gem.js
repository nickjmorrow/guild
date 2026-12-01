// Gem: jobs.gem.com/<company>/<posting>. The description and the application form are on the same page, a React app.
// Its text inputs have no id, name or label[for]: each question is a column whose first child is the question's
// <span> (ending in a requiredAsterisk span when required), with the control further down. Radios have ids but no
// shared name, so a radio group is the question's column.
//
// Ids are "gem:" + the question text, since the page gives nothing steadier; a repeated question gets " #2", " #3".
// readJob reads the JobPosting JSON-LD Gem puts in the page (title, description, hiringOrganization).
(() => {
  const AH = globalThis.ApplyHelper;

  /** The column holding a control's question: the nearest ancestor whose first child is (or starts with) a <span>
   *  that isn't around the control. */
  function questionOf(el) {
    for (let box = el.parentElement; box; box = box.parentElement) {
      const head = box.firstElementChild;
      if (!head || head.contains(el)) continue;
      const title = head.tagName === "SPAN" ? head : head.querySelector(":scope > span");
      if (title && AH.clean(title.textContent)) return { box, title };
    }
    return null;
  }

  const controls = (root) => [...root.querySelectorAll("input, textarea, select")].filter((c) => !AH.isSkippable(c));

  /** Each question once, in page order: { id, box, title, controls }. */
  function questions(doc) {
    const out = [];
    const byBox = new Map();
    const counts = new Map();
    for (const el of controls(doc.body || doc)) {
      const q = questionOf(el);
      if (!q) continue;
      if (byBox.has(q.box)) {
        byBox.get(q.box).controls.push(el);
        continue;
      }
      const text = AH.clean(q.title.textContent);
      const n = (counts.get(text) || 0) + 1;
      counts.set(text, n);
      const entry = { id: "gem:" + text + (n > 1 ? ` #${n}` : ""), box: q.box, title: q.title, label: text, controls: [el] };
      byBox.set(q.box, entry);
      out.push(entry);
    }
    return out;
  }

  /** @returns {Field} */
  function toField(q) {
    const el = q.controls[0];
    const required = !!q.title.querySelector('[class*="requiredAsterisk"]');
    const type = AH.fieldType(el);
    if (type === "radio" || (type === "checkbox" && q.controls.length > 1)) {
      return AH.field({ id: q.id, label: q.label, type, options: q.controls.map(AH.optionLabel), required });
    }
    const options = el.tagName === "SELECT" ? [...el.querySelectorAll("option")].filter((o) => AH.attr(o, "value") !== "").map((o) => AH.clean(o.textContent)) : undefined;
    return AH.field({ id: q.id, label: q.label, type, options, maxLength: AH.maxLengthOf(el), required });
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
  const gem = {
    // A single-page app: the board's job list opens a posting without a reload.
    origin: "https://jobs.gem.com",

    matches: (url) => /^https:\/\/jobs\.gem\.com\/[^/?#]+\/[^/?#]+/.test(url),

    readJob(doc) {
      const p = posting(doc) || {};
      const org = p.hiringOrganization || {};
      const html = p.description || "";
      return {
        company: org.name || "",
        role: p.title || AH.meta(doc, "og:title") || AH.clean(doc.title),
        jd: html ? AH.readableText(AH.parseHtml(doc, `<!DOCTYPE html><html><body>${html}</body></html>`).body) : "",
        url: AH.pageUrl(doc),
      };
    },

    readFields: (doc) => questions(doc).map(toField),

    locate(doc, id) {
      const q = questions(doc).find((x) => x.id === id);
      if (!q) return null;
      const type = AH.inputType(q.controls[0]);
      const grouped = type === "radio" || (type === "checkbox" && q.controls.length > 1);
      return grouped ? q.box : q.controls[0];
    },
  };

  AH.adapters.gem = gem;
})();
