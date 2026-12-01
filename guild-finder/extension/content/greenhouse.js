// Greenhouse job boards: boards.greenhouse.io, job-boards.greenhouse.io and
// its /embed/job_app page, which company careers sites put in an iframe.
// A company careers page that renders Greenhouse's form fields natively in its own page (#application-form,
// plain selects) counts too when its URL carries gh_jid=...; the content script only runs on the pages the
// manifest lists, and config.local.json's extraJobSiteMatches adds such pages (scripts/build-extension.js).
// Its react-select dropdowns are text inputs with aria-haspopup; they read as
// "select" with the options from the page data (none for ones that search as you
// type), and choose picks the option.
(() => {
  const AH = globalThis.ApplyHelper;

  function label(el, group) {
    const doc = el.ownerDocument;
    const box = el.closest("[role=group][aria-labelledby], fieldset");
    if ((AH.inputType(el) === "file" || group.length > 1) && box) {
      const legend = box.tagName === "FIELDSET" && box.querySelector("legend");
      const t = legend ? AH.clean(legend.textContent) : AH.textOfIds(doc, AH.attr(box, "aria-labelledby"));
      if (t) return t;
    }
    const l = AH.labelFor(doc, el.id);
    return (l && AH.clean(l.textContent)) || AH.clean(AH.attr(el, "aria-label")) || AH.clean(AH.attr(el, "placeholder")) || namedLabel(el);
  }

  /** A careers site's native form gives its controls a name but no id, so the label's for= (the name) can't find them by id:
   *  take the wrapper's label that points at the name, without its trailing required asterisk. */
  function namedLabel(el) {
    const name = AH.attr(el, "name");
    const wrap = name && el.closest(".field-wrapper");
    const l = wrap && [...wrap.querySelectorAll("label[for]")].find((x) => x.getAttribute("for") === name);
    return l ? AH.clean(l.textContent).replace(/\s*\*$/, "") : "";
  }

  // Greenhouse's job-boards pages ship every question with its options in an inline
  // "window.__remixContext = {...};" script. A content script can't see page globals but can parse
  // that script's text, so a dropdown's options are known before anyone opens it. React drops the
  // script when it redraws the whole page after loading, so what was read is kept.
  const parsed = new WeakMap();

  /** Field id → option labels, from the page data ({} on pages without it). */
  function pageOptions(doc) {
    const script = [...doc.querySelectorAll("script:not([src])")].find((s) => s.textContent.includes("window.__remixContext"));
    if (!script) return parsed.get(doc) || {};
    if (!parsed.has(script)) parsed.set(script, optionsIn(script.textContent));
    parsed.set(doc, parsed.get(script));
    return parsed.get(script);
  }

  function optionsIn(text) {
    const out = {};
    let data;
    try {
      data = JSON.parse(
        text
          .slice(text.indexOf("=") + 1)
          .trim()
          .replace(/;$/, ""),
      );
    } catch {
      return out;
    }
    const loaders = Object.values((data && data.state && data.state.loaderData) || {});
    const post = loaders.map((d) => d && d.jobPost).find(Boolean);
    if (!post) return out;
    const eeoc = (post.eeoc_sections || []).flatMap((s) => s.questions || []);
    for (const q of [...(post.questions || []), ...eeoc]) {
      for (const f of q.fields || []) {
        if (f.name && f.values && f.values.length) out[f.name] = f.values.map((v) => AH.clean(v.label));
      }
    }
    for (const q of (post.demographic_questions && post.demographic_questions.questions) || []) {
      if (q.answer_options && q.answer_options.length) out[String(q.id)] = q.answer_options.map((o) => AH.clean(o.name));
    }
    return out;
  }

  function required(el) {
    if (el.hasAttribute("required") || AH.attr(el, "aria-required") === "true") return true;
    const box = el.closest("[role=group], fieldset");
    return !!box && AH.attr(box, "aria-required") === "true";
  }

  const GREENHOUSE = /^https:\/\/(job-)?boards\.greenhouse\.io\//;
  const NATIVE_FORM = /^https:\/\/[^/]+\/[^?#]*\?(?:[^#]*&)?gh_jid=\d+/;

  /** @type {Adapter} */
  const greenhouse = {
    matches: (url) => GREENHOUSE.test(url) || NATIVE_FORM.test(url),

    readJob(doc) {
      const title = AH.clean(doc.title);
      const at = title.lastIndexOf(" at ");
      // A native form's title has no " at <company>"; it reads "Join Our Team | <company>".
      const own = NATIVE_FORM.test(AH.pageUrl(doc)) && title.includes("|") ? AH.clean(title.slice(title.lastIndexOf("|") + 1)) : "";
      const h1 = AH.firstMatch(doc, [".job__title h1", "h1"]);
      const desc = AH.firstMatch(doc, [".job__description", "#content", ".job-post-content"]);
      const fromPath = (AH.pageUrl(doc).match(/greenhouse\.io\/(?:embed\/job_app\?for=)?([^/?&]+)/) || [])[1] || "";
      return {
        company: own || (at >= 0 && title.slice(at + 4)) || AH.meta(doc, "og:site_name") || fromPath,
        role: (h1 && AH.clean(h1.textContent)) || AH.meta(doc, "og:title"),
        jd: desc ? AH.readableText(desc) : AH.meta(doc, "og:description"),
        url: AH.pageUrl(doc),
      };
    },

    readFields(doc) {
      const root = AH.firstMatch(doc, ["#application-form", "form#application_form", "form"]) || doc.body;
      const options = pageOptions(doc);
      return AH.collectFields(root, { label, required }).map((f) =>
        f.type === "select" && !(f.options && f.options.length) && options[f.id] ? { ...f, options: options[f.id] } : f,
      );
    },

    locate: (doc, id) => AH.locateControl(doc, id),

    choose: (el, value) => AH.chooseOption(el, value),
  };

  AH.adapters.greenhouse = greenhouse;
})();
