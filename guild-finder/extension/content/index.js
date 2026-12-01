// Picks the adapter for this frame's URL and answers the side panel.
// Frames no adapter matches register nothing, so the frame holding the
// application (top page or Greenhouse embed iframe) is the one that answers.
//
// Messages:
// Replies are async (readJob may fetch), so the listener returns true.
//   { type: "read" }                        -> { job, fields }
//   (fill, insert and attach also carry the job's url; a different live page replies { error })
//   { type: "fill", values: FillValue[] }   -> { filled: id[], left: id[] }
//     (null values are skipped; "left" are ones setValue couldn't write)
//   { type: "insert", fieldId, text }       -> { ok }
//   { type: "experience", jobs: WorkEntry[] } -> { added, filled }   (adapters with fillExperience: Workday)
//   { type: "attach", fieldId, bytes, name } -> { ok }
//     bytes: base64 string (chrome.runtime messages are JSON, so an
//     ArrayBuffer doesn't survive the trip), number[], or Uint8Array;
//     anything else, or zero bytes, replies { error }.
(() => {
  const AH = globalThis.ApplyHelper;
  const adapters = Object.values(AH.adapters);
  const here = () => (globalThis.location && globalThis.location.href) || "";
  // The adapter is picked for the URL at the time of each message, so a
  // single-page app (Wellfound) that moves from its home page to a job
  // without a reload is still answered. An adapter that sets `origin` claims
  // its whole site for that reason; the others match only their own pages.
  const current = () => adapters.find((a) => a.matches(here()));
  const siteAdapter = () => adapters.some((a) => a.origin && globalThis.location && globalThis.location.origin === a.origin);
  if (!(current() || siteAdapter()) || !globalThis.chrome || !chrome.runtime || !chrome.runtime.onMessage) return;
  const KNOWN = new Set(["read", "fill", "insert", "attach", "mark", "experience"]);
  const doc = globalThis.document;
  const edited = AH.watchUserEdits(doc);
  const pageUrlNow = () => AH.pageUrl(doc) || here();

  /** Origin + path + Wellfound's job_listing_slug: what says "same job" for a single-page app. */
  function pageKey(u) {
    try {
      const url = new URL(u);
      return url.origin + url.pathname + "?" + (url.searchParams.get("job_listing_slug") || "");
    } catch {
      return String(u || "");
    }
  }

  function toBytes(b) {
    let out;
    if (typeof b === "string") {
      const bin = globalThis.atob(b);
      out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    } else if (b instanceof Uint8Array) out = b;
    else if (b instanceof ArrayBuffer || Array.isArray(b)) out = new Uint8Array(b);
    else throw new Error("attach: bytes must be base64, number[], Uint8Array or ArrayBuffer");
    if (!out.length) throw new Error("attach: bytes are empty");
    return out;
  }

  /** A page still loading can clear what was just written (Greenhouse's React finishing its load after
   *  the fill; seen live 2026-10-27, and only seconds later inside a company site's iframe on 2026-10-28),
   *  so look again over the next 15s and write whatever went blank, unless the user has since edited that
   *  field himself. */
  const REFILL_AFTER_MS = [1000, 3000, 6000, 10000, 15000];
  function refillIfReset(adapter, values) {
    if (!globalThis.setTimeout) return;
    for (const ms of REFILL_AFTER_MS) {
      setTimeout(() => {
        for (const v of values) {
          if (chooses(adapter, adapter.locate(doc, v.id))) choose(adapter, v.id, v.value, true);
          else {
            const el = adapter.locate(doc, v.id);
            if (wiped(el)) AH.whileFilling(() => AH.setValue(el, v.value));
          }
        }
      }, ms);
    }
  }

  const wiped = (el) => !!el && !AH.wasEdited(edited, el) && AH.currentValue(el) === "";

  /** The same reset wipes an attached file. Greenhouse removes its file input once a file is in, so the
   *  input being back and empty means the file is gone; Lever and Ashby keep the input with the file on it. */
  function reattachIfReset(adapter, fieldId, bytes, name) {
    if (!globalThis.setTimeout) return;
    for (const ms of REFILL_AFTER_MS) {
      setTimeout(() => {
        const input = adapter.locate(doc, fieldId);
        if (!input || AH.wasEdited(edited, input) || hasFile(adapter, input)) return;
        AH.whileFilling(() => AH.attachFile(input, bytes, name));
      }, ms);
    }
  }

  /** A dropdown that opens its options on the page, which the adapter's chooser fills. */
  const chooses = (adapter, el) => !!(adapter.choose && el && (adapter.isChoice ? adapter.isChoice(el) : AH.isCombobox(el)));

  /** Whether a file input already holds a file. SmartRecruiters empties its input once the upload starts, so its
   *  adapter says. */
  const hasFile = (adapter, input) => (adapter.hasFile ? adapter.hasFile(input) : !!(input && input.files && input.files.length));

  // Dropdowns are chosen one at a time (each opens its own menu), the control looked up when its turn
  // comes since the page may have redrawn it. onlyIfWiped: a refill, which skips what's still filled.
  let choosing = Promise.resolve();
  function choose(adapter, id, value, onlyIfWiped) {
    const run = choosing.then(async () => {
      const el = adapter.locate(doc, id);
      if (!chooses(adapter, el) || AH.wasEdited(edited, el)) return false;
      if (onlyIfWiped && !wiped(el)) return true;
      return adapter.choose(el, value);
    });
    choosing = run.catch(() => false);
    return choosing;
  }

  async function handle(msg) {
    const adapter = current();
    if (!adapter) throw new Error("No adapter for this page");
    if (msg.type !== "read" && msg.url && pageKey(msg.url) !== pageKey(AH.pageUrl(doc) || here())) {
      throw new Error("Page changed, press Reload");
    }
    switch (msg && msg.type) {
      case "read":
        return { job: await adapter.readJob(doc), fields: adapter.readFields(doc) };
      case "fill": {
        const filled = [];
        const left = [];
        const dropdowns = [];
        // Plain fields first, all at once; then the dropdowns, which take a moment each.
        for (const v of msg.values || []) {
          if (v.value == null) continue;
          const el = adapter.locate(doc, v.id);
          if (AH.wasEdited(edited, el)) continue; // the user's own answer wins
          if (chooses(adapter, el)) dropdowns.push(v);
          else (AH.whileFilling(() => AH.setValue(el, v.value)) ? filled : left).push(v.id);
        }
        refillIfReset(
          adapter,
          (msg.values || []).filter((v) => filled.includes(v.id)),
        );
        const chosen = [];
        for (const v of dropdowns) ((await choose(adapter, v.id, v.value)) ? chosen : left).push(v.id);
        refillIfReset(
          adapter,
          dropdowns.filter((v) => chosen.includes(v.id)),
        );
        return { filled: [...filled, ...chosen], left };
      }
      case "insert":
        return { ok: AH.setValue(adapter.locate(doc, msg.fieldId), msg.text) };
      case "attach": {
        const bytes = toBytes(msg.bytes);
        const input = adapter.locate(doc, msg.fieldId);
        // A file the user chose himself stays.
        if (AH.wasEdited(edited, input) || hasFile(adapter, input)) return { ok: false };
        const ok = AH.whileFilling(() => AH.attachFile(input, bytes, msg.name));
        if (ok) reattachIfReset(adapter, msg.fieldId, bytes, msg.name);
        return { ok };
      }
      case "experience":
        if (!adapter.fillExperience) return { added: 0, filled: 0 };
        return adapter.fillExperience(doc, msg.jobs || [], (el) => AH.wasEdited(edited, el));
      case "mark":
        AH.mark(doc, adapter, msg.checks, msg.missing);
        return { ok: true };
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !KNOWN.has(msg.type)) return false;
    // A frame that isn't on a job page stays silent, so it can't answer before the frame that is.
    if (!current()) return false;
    handle(msg).then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
    return true;
  });

  // ---- auto-fill on open ----------------------------------------------------
  // Each form field is announced once to the background worker, which plans the values and sends back
  // fill / attach / mark. Fields that show up later (a single-page app, the next step) are announced as they appear.
  const QUIET_MS = 500;
  const announced = new Map();
  let announcedFor = pageKey(pageUrlNow());
  let submitted = false;
  // Company and role, read when the form first shows, so the submit can report them at once (the page may be
  // leaving) and Guild can record an application it didn't have.
  let pageJob = null;

  function readPageJob(adapter) {
    Promise.resolve()
      .then(() => adapter.readJob(doc))
      .then(
        (job) => {
          if (job && job.company && job.role) pageJob = { company: job.company, role: job.role };
        },
        () => {},
      );
  }

  function toBackground(msg) {
    try {
      const sent = chrome.runtime.sendMessage(msg);
      if (sent && sent.catch) sent.catch(() => {});
    } catch {
      // The extension was reloaded; this page's script is orphaned and stays quiet.
    }
  }

  // A work history section (Workday's My Experience) is announced once each time it appears, so the background
  // can send the jobs to put in it.
  let experienceShown = false;
  function announceExperience(adapter) {
    const shown = !!(adapter.hasExperience && adapter.hasExperience(doc));
    if (shown && !experienceShown) toBackground({ type: "experience-ready", url: pageUrlNow() });
    experienceShown = shown;
  }

  function announce() {
    // A single-page app moved to another job: its fields are new, even where the ids repeat.
    const key = pageKey(pageUrlNow());
    if (key !== announcedFor) {
      announcedFor = key;
      announced.clear();
      submitted = false;
      pageJob = null;
    }
    const adapter = current();
    if (!adapter) return false;
    watchShadowRoots(adapter);
    announceExperience(adapter);
    const fresh = adapter.readFields(doc).filter((f) => !announced.has(f.id));
    if (!fresh.length) return false;
    if (!announced.size) readPageJob(adapter);
    for (const f of fresh) announced.set(f.id, f);
    toBackground({ type: "page-ready", job: { url: pageUrlNow() }, fields: fresh });
    return true;
  }

  // A page that draws its fields inside a shadow root (SmartRecruiters' screening step) names it, so its changes are
  // watched too: the document's observer doesn't see them.
  let observer = null;
  const watchedRoots = new WeakSet();
  function watchShadowRoots(adapter) {
    if (!observer || !adapter.shadowRoots) return;
    for (const root of adapter.shadowRoots(doc)) {
      if (watchedRoots.has(root)) continue;
      watchedRoots.add(root);
      observer.observe(root, { childList: true, subtree: true });
    }
  }

  if (chrome.runtime.sendMessage) {
    if (globalThis.MutationObserver && doc.body && globalThis.setTimeout) {
      // Watch for as long as the page is open: a dialog or a later step can show its form at any time.
      // The document itself, not body: Greenhouse's React replaces the whole <html> as it finishes loading.
      let pending = null;
      observer = new MutationObserver(() => {
        if (pending) return;
        pending = setTimeout(() => {
          pending = null;
          announce();
        }, QUIET_MS);
      });
      observer.observe(doc, { childList: true, subtree: true });
    }
    announce();
  }

  // On submit, send back what the user typed so the Guild app can offer it as an answer to keep.
  function captureSubmit() {
    const adapter = current();
    if (!adapter || submitted) return;
    submitted = true;
    const entries = [];
    for (const f of announced.values()) {
      const control = adapter.locate(doc, f.id);
      if (!AH.wasEdited(edited, control)) continue;
      const value = AH.currentValue(control);
      if (value) entries.push({ label: f.label, options: f.options || [], value });
    }
    toBackground({ type: "submitted", url: pageUrlNow(), entries, job: pageJob });
  }
  doc.addEventListener("submit", captureSubmit, true);
  doc.addEventListener(
    "click",
    (e) => {
      // The first node in the path: a button inside a shadow root (SmartRecruiters' spl-button) reaches here as its host.
      const target = (e.composedPath && e.composedPath()[0]) || e.target;
      // JazzHR's Submit Application is a link whose script submits the form without a submit event.
      const button = target && target.closest ? target.closest('button, input[type="submit"], a') : null;
      if (button && /submit|send application/i.test(button.textContent || button.value || "")) captureSubmit();
    },
    true,
  );
})();
