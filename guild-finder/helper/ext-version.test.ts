import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionVersion } from "./ext-version.ts";

function extDir(): string {
  const d = mkdtempSync(join(tmpdir(), "guild-finder-ext-"));
  mkdirSync(join(d, "panel"));
  mkdirSync(join(d, "test"));
  writeFileSync(join(d, "manifest.json"), "{}");
  writeFileSync(join(d, "panel", "panel.js"), "a");
  writeFileSync(join(d, "test", "panel.test.js"), "t");
  return d;
}

test("version changes when an extension file is edited", () => {
  const d = extDir();
  const before = extensionVersion(d);
  assert.equal(extensionVersion(d), before);
  writeFileSync(join(d, "panel", "panel.js"), "ab");
  assert.notEqual(extensionVersion(d), before);
  rmSync(d, { recursive: true, force: true });
});

test("version changes when a file is touched without changing size", () => {
  const d = extDir();
  const before = extensionVersion(d);
  const later = new Date(Date.now() + 5000);
  utimesSync(join(d, "panel", "panel.js"), later, later);
  assert.notEqual(extensionVersion(d), before);
  rmSync(d, { recursive: true, force: true });
});

test("version changes when a file is added", () => {
  const d = extDir();
  const before = extensionVersion(d);
  writeFileSync(join(d, "panel", "new.js"), "");
  assert.notEqual(extensionVersion(d), before);
  rmSync(d, { recursive: true, force: true });
});

test("tests and dotfiles don't change the version", () => {
  const d = extDir();
  const before = extensionVersion(d);
  writeFileSync(join(d, "test", "panel.test.js"), "changed");
  writeFileSync(join(d, ".DS_Store"), "x");
  writeFileSync(join(d, "panel", ".DS_Store"), "x");
  assert.equal(extensionVersion(d), before);
  rmSync(d, { recursive: true, force: true });
});
