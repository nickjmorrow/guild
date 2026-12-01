import { test } from "node:test";
import assert from "node:assert/strict";
import { buildManifest } from "../../scripts/build-extension.ts";

const base = { host_permissions: ["https://a.example.test/*"], content_scripts: [{ matches: ["https://a.example.test/*"], js: ["x.js"] }] };

test("buildManifest adds extra match patterns to host permissions and content script matches, once each", () => {
  const m = buildManifest(base, ["https://careers.example.test/jobs/*", "https://a.example.test/*"]);
  assert.deepEqual(m.host_permissions, ["https://a.example.test/*", "https://careers.example.test/jobs/*"]);
  assert.deepEqual(m.content_scripts[0].matches, m.host_permissions);
  assert.deepEqual(base.host_permissions, ["https://a.example.test/*"], "the base is not modified");
});

test("buildManifest with no extras returns the base and rejects non-https patterns", () => {
  assert.deepEqual(buildManifest(base), base);
  assert.throws(() => buildManifest(base, ["http://x.test/*"]), /extraJobSiteMatches/);
});
