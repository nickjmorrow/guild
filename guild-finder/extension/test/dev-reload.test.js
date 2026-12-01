import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { reloadIfChanged, reinjectContentScripts } from "../dev-reload.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete globalThis.chrome;
});

/** Fake chrome with a session store; returns a log of reloads. */
function stubChrome(session = {}) {
  const log = { reloads: 0, session };
  globalThis.chrome = {
    storage: {
      local: { get: async () => ({ token: "t" }) },
      session: { get: async (k) => (k in session ? { [k]: session[k] } : {}), set: async (o) => Object.assign(session, o) },
    },
    runtime: {
      reload: () => {
        log.reloads += 1;
      },
    },
  };
  return log;
}

const helperVersion = (version) => {
  globalThis.fetch = async () => new Response(JSON.stringify({ version }), { status: 200 });
};

test("first check after a load remembers the version and doesn't reload", async () => {
  const log = stubChrome();
  helperVersion("v1");
  await reloadIfChanged();
  assert.equal(log.session.loadedVersion, "v1");
  assert.equal(log.reloads, 0);
});

test("same version on disk: no reload", async () => {
  const log = stubChrome({ loadedVersion: "v1" });
  helperVersion("v1");
  await reloadIfChanged();
  assert.equal(log.reloads, 0);
});

test("files changed on disk: reloads the extension", async () => {
  const log = stubChrome({ loadedVersion: "v1" });
  helperVersion("v2");
  await reloadIfChanged();
  assert.equal(log.reloads, 1);
});

test("helper off: does nothing and doesn't throw", async () => {
  const log = stubChrome({ loadedVersion: "v1" });
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  await reloadIfChanged();
  assert.equal(log.reloads, 0);
});

test("reinjectContentScripts injects each manifest entry's files into its open tabs, all frames", async () => {
  const injected = [];
  globalThis.chrome = {
    runtime: { getManifest: () => ({ content_scripts: [{ matches: ["https://jobs.lever.co/*"], js: ["content/common.js", "content/index.js"], all_frames: true }] }) },
    tabs: { query: async ({ url }) => (url.includes("https://jobs.lever.co/*") ? [{ id: 7 }, { id: 9 }] : []) },
    scripting: {
      executeScript: async (opts) => {
        injected.push(opts);
        if (opts.target.tabId === 9) throw new Error("Cannot access contents of the page");
      },
    },
  };
  await reinjectContentScripts();
  assert.deepEqual(injected, [
    { target: { tabId: 7, allFrames: true }, files: ["content/common.js", "content/index.js"] },
    { target: { tabId: 9, allFrames: true }, files: ["content/common.js", "content/index.js"] },
  ]);
});
