import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { call, fetchBytes, HelperOff, HelperError, HELPER, pair } from "../panel/api.js";
import { errorText, needsToken, HELPER_OFF_TEXT } from "../panel/panel-logic.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete globalThis.chrome;
});

function stubToken(token) {
  globalThis.chrome = { storage: { local: { get: async (k) => (k === "token" && token != null ? { token } : {}) } } };
}

function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

test("call throws HelperOff when fetch rejects, and errorText gives the launchctl hint", async () => {
  stubToken("t");
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  const err = await call("/fill-plan", { fields: [] }).then(
    () => null,
    (e) => e,
  );
  assert.ok(err instanceof HelperOff);
  assert.equal(errorText(err), "Helper is off. Run: launchctl kickstart gui/$UID/com.nick.guild-finder");
  assert.equal(HELPER_OFF_TEXT, errorText(err));
});

test("call POSTs JSON to the helper with the stored token", async () => {
  stubToken("secret");
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url, init };
    return reply(200, { values: [] });
  };
  assert.deepEqual(await call("/fill-plan", { fields: [] }), { values: [] });
  assert.equal(seen.url, `${HELPER}/fill-plan`);
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["X-Apply-Token"], "secret");
  assert.equal(seen.init.headers["Content-Type"], "application/json");
  assert.equal(seen.init.body, JSON.stringify({ fields: [] }));
});

test("call with no body is a GET; a missing token sends an empty header", async () => {
  stubToken(null);
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url, init };
    return reply(200, { ok: true });
  };
  assert.deepEqual(await call("/health"), { ok: true });
  assert.equal(seen.init.method, "GET");
  assert.equal(seen.init.body, undefined);
  assert.equal(seen.init.headers["X-Apply-Token"], "");
});

test("401, 503 and the 400 profile error map to their own messages", async () => {
  stubToken("t");
  const cases = [
    [401, "Missing or wrong token"],
    [503, "No Claude API key in Keychain (service apply-helper)"],
    [400, "Copy profile.example/profile.json to profile/profile.json and fill it in"],
  ];
  const errs = [];
  for (const [status, error] of cases) {
    globalThis.fetch = async () => reply(status, { error });
    const e = await call("/fill-plan", { fields: [] }).then(
      () => null,
      (x) => x,
    );
    assert.ok(e instanceof HelperError, String(status));
    assert.equal(e.status, status);
    errs.push(e);
  }
  const [e401, e503, e400] = errs;
  assert.match(errorText(e401), /token/i);
  assert.match(errorText(e401), /Settings/);
  assert.equal(needsToken(e401), true);
  assert.match(errorText(e503), /Claude API key/);
  assert.match(errorText(e503), /Keychain/);
  assert.match(errorText(e503), /security add-generic-password -s apply-helper -a anthropic -w/);
  assert.equal(needsToken(e503), false);
  assert.match(errorText(e400), /profile\.example\/profile\.json/);
  assert.match(errorText(e400), /^No profile/);
  assert.equal(needsToken(e400), false);
  assert.equal(new Set(errs.map(errorText)).size, 3);
});

test("other errors show the status and the helper's message; a non-JSON body still reads", async () => {
  stubToken("t");
  globalThis.fetch = async () => reply(400, { error: 'Missing "role"' });
  const e = await call("/tailor", {}).then(
    () => null,
    (x) => x,
  );
  assert.equal(errorText(e), 'Helper error 400: Missing "role"');
  globalThis.fetch = async () => new Response("<html>oops</html>", { status: 500 });
  const e2 = await call("/tailor", {}).then(
    () => null,
    (x) => x,
  );
  assert.ok(e2 instanceof HelperError);
  assert.equal(errorText(e2), "Helper error 500: <html>oops</html>");
  assert.equal(errorText(new Error("Could not establish connection")), "Could not establish connection");
});

test("fetchBytes returns the body as bytes with the token, and maps errors like call", async () => {
  stubToken("t");
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url, init };
    return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
  };
  const bytes = await fetchBytes("/tailor/pdf/abc");
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [37, 80, 68, 70]);
  assert.equal(seen.url, `${HELPER}/tailor/pdf/abc`);
  assert.equal(seen.init.method, "POST"); // POST so Chrome sends Origin
  assert.equal(seen.init.headers["X-Apply-Token"], "t");
  globalThis.fetch = async () => reply(404, { error: "No built PDF for that planId" });
  const e = await fetchBytes("/tailor/pdf/abc").then(
    () => null,
    (x) => x,
  );
  assert.equal(e.status, 404);
  globalThis.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  assert.ok(
    (await fetchBytes("/x").then(
      () => null,
      (x) => x,
    )) instanceof HelperOff,
  );
});

test("a 403 says to set extensionId and restart; a missing JD asks the user to paste it", async () => {
  stubToken("t");
  globalThis.fetch = async () => reply(403, { error: "Origin not allowed" });
  const e403 = await call("/fill-plan", { fields: [] }).then(
    () => null,
    (x) => x,
  );
  assert.equal(errorText(e403), "Helper rejected this extension. Put its ID in config.local.json (extensionId), then run: launchctl kickstart -k gui/$UID/com.nick.guild-finder");
  assert.equal(needsToken(e403), false);
  globalThis.fetch = async () => reply(400, { error: 'Missing "jd"' });
  const eJd = await call("/tailor", {}).then(
    () => null,
    (x) => x,
  );
  assert.equal(errorText(eJd), "No job description found on this page; paste it here");
});

function memoryStore(initial) {
  const data = initial ? { token: initial } : {};
  globalThis.chrome = { storage: { local: { get: async () => ({ ...data }), set: async (o) => Object.assign(data, o) } } };
  return data;
}

test("with no saved token, call pairs first, saves the token and uses it", async () => {
  const data = memoryStore();
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, token: init && init.headers && init.headers["X-Apply-Token"] });
    return url.endsWith("/pair") ? reply(200, { token: "paired" }) : reply(200, { values: [] });
  };
  await call("/fill-plan", { fields: [] });
  assert.equal(data.token, "paired");
  assert.equal(seen[0].url, `${HELPER}/pair`);
  assert.equal(seen[1].token, "paired");
});

test("a 401 with a stale token re-pairs once and retries", async () => {
  const data = memoryStore("old");
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    if (url.endsWith("/pair")) return reply(200, { token: "fresh" });
    calls++;
    return init.headers["X-Apply-Token"] === "fresh" ? reply(200, { ok: 1 }) : reply(401, { error: "Missing or wrong token" });
  };
  assert.deepEqual(await call("/fill-plan", { fields: [] }), { ok: 1 });
  assert.equal(data.token, "fresh");
  assert.equal(calls, 2);
});

test("a refused pairing leaves the 401 for the Settings fallback", async () => {
  memoryStore("old");
  globalThis.fetch = async (url) => (url.endsWith("/pair") ? reply(403, { error: "no" }) : reply(401, { error: "Missing or wrong token" }));
  const err = await call("/fill-plan", { fields: [] }).then(
    () => null,
    (e) => e,
  );
  assert.ok(err instanceof HelperError);
  assert.equal(err.status, 401);
  assert.equal(await pair(), "");
});

test("fetchBytes POSTs a JSON body when given one", async () => {
  stubToken("t");
  let seen;
  globalThis.fetch = async (url, init) => {
    seen = init;
    return new Response(new Uint8Array([1, 2]), { status: 200 });
  };
  assert.deepEqual([...(await fetchBytes("/jobs/pdf", { jobId: 7 }))], [1, 2]);
  assert.equal(seen.body, JSON.stringify({ jobId: 7 }));
});
