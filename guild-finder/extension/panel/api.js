// Talks to the local helper. Every route except /health and /pair needs the
// helper's token; the panel gets it from /pair and saves it in
// chrome.storage.local (the Settings row is a manual fallback).
// Chrome adds the chrome-extension:// Origin itself.
export const HELPER = "http://127.0.0.1:4317";

/** The helper isn't answering at all (fetch rejected). */
export class HelperOff extends Error {
  constructor(cause) {
    super("Helper is off");
    this.name = "HelperOff";
    this.cause = cause;
  }
}

/** The helper answered with a 4xx/5xx; message is its { error } text. */
export class HelperError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HelperError";
    this.status = status;
  }
}

function store() {
  return globalThis.chrome && chrome.storage && chrome.storage.local;
}

async function token() {
  if (!store()) return "";
  const { token } = await store().get("token");
  return typeof token === "string" ? token : "";
}

/** Asks the helper for its token (it answers only this extension's ID) and saves it. "" if it won't. */
export async function pair() {
  let res;
  try {
    res = await fetch(HELPER + "/pair", { method: "POST" }); // POST: Chrome always sends Origin
  } catch (e) {
    throw new HelperOff(e);
  }
  if (!res.ok) return "";
  const { token } = await res.json().catch(() => ({}));
  if (typeof token !== "string" || !token) return "";
  if (store()) await store().set({ token });
  return token;
}

async function request(path, body, retried = false) {
  if (path !== "/health" && !(await token())) await pair();
  // POST everything but /health: Chrome can leave Origin off an extension's GETs,
  // and the helper requires it everywhere except /health.
  const init = { method: path === "/health" ? "GET" : "POST", headers: { "X-Apply-Token": await token() } };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(HELPER + path, init);
  } catch (e) {
    throw new HelperOff(e);
  }
  // A stale saved token (the helper made a new one): re-pair once and retry.
  if (res.status === 401 && !retried && (await pair())) return request(path, body, true);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = text;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.error === "string") message = parsed.error;
    } catch {}
    throw new HelperError(res.status, message || res.statusText || "no details");
  }
  return res;
}

/** JSON request: POST when body is given, GET otherwise. */
export async function call(path, body) {
  return (await request(path, body)).json();
}

/** Raw bytes (a resume PDF); body, when given, is sent as JSON. */
export async function fetchBytes(path, body) {
  return new Uint8Array(await (await request(path, body)).arrayBuffer());
}
