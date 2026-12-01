// Y Combinator's Work at a Startup: workatastartup.com/application/* is the profile wizard every applicant fills in
// once (About me, Location, Role, ...), with one page per step, and the same site shows the per-job apply form after.
// It's a single-page app, so the adapter claims the whole origin (like Wellfound) and answers whichever step is showing.
// Questions are <label for>, or a <legend> on the fieldset around a radio group; a required one ends in " *".
(() => {
  const AH = globalThis.ApplyHelper;

  /** The element holding a control's question: its label[for], or the legend of the fieldset around a radio group. */
  function questionEl(el) {
    const own = AH.labelFor(el.ownerDocument, el.id);
    if (own && AH.inputType(el) !== "radio" && AH.inputType(el) !== "checkbox") return own;
    for (let box = el.closest("fieldset"); box; box = box.parentElement && box.parentElement.closest("fieldset")) {
      const legend = [...box.children].find((c) => c.tagName === "LEGEND");
      if (legend) return legend;
    }
    return null;
  }

  const label = (el) => {
    const q = questionEl(el);
    const text = q ? AH.clean(q.textContent) : AH.clean(AH.attr(el, "aria-label")) || AH.clean(AH.attr(el, "placeholder"));
    return text.replace(/\s*\((recommended|optional)\)\s*$/i, "");
  };
  // AH.clean drops a trailing asterisk, so read it off the raw text.
  const required = (el, group) => group.some((g) => /\*\s*$/.test((questionEl(g) || { textContent: "" }).textContent));

  /** @type {Adapter} */
  const workatastartup = {
    origin: "https://www.workatastartup.com",

    matches: (url) => /^https:\/\/www\.workatastartup\.com\/(application|jobs|companies)(\/|\?|#|$)/.test(url),

    readJob(doc) {
      const h1 = doc.querySelector("main h1, h1");
      return {
        company: "Work at a Startup",
        role: (h1 && AH.clean(h1.textContent)) || "Profile",
        jd: "",
        url: AH.pageUrl(doc),
      };
    },

    readFields(doc) {
      const root = doc.querySelector("main form") || doc.querySelector("main") || doc.body;
      return AH.collectFields(root, { label, required });
    },

    locate: (doc, id) => AH.locateControl(doc, id),
  };

  AH.adapters.workatastartup = workatastartup;
})();
