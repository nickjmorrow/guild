import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ensureToken, loadConfig } from "./config.ts";

test("ensureToken writes a token when missing or a 'replace...' placeholder, and keeps a real one", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-config-"));
  try {
    const path = join(dir, "config.local.json");
    assert.equal(ensureToken(path), true);
    const first = JSON.parse(readFileSync(path, "utf8"));
    assert.match(first.token, /^[0-9a-f]{48}$/);
    assert.equal(statSync(path).mode & 0o777, 0o600);

    writeFileSync(path, JSON.stringify({ token: "replace-with-a-long-random-string", extensionId: "abc" }));
    assert.equal(ensureToken(path), true);
    const fresh = JSON.parse(readFileSync(path, "utf8"));
    assert.match(fresh.token, /^[0-9a-f]{48}$/);
    assert.equal(fresh.extensionId, "abc");

    assert.equal(ensureToken(path), false);
    assert.equal(JSON.parse(readFileSync(path, "utf8")).token, fresh.token);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("backups go to Sync's guild-finder-backups folder unless config says otherwise", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-config-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ ledgerPath: "~/l.md", resumeDir: "~/r", outDir: "~/o", guildNotesPath: "~/n" }));
  assert.equal(loadConfig(dir).backupDir, join(homedir(), "Sync", "records", "guild-finder-backups"));
  writeFileSync(join(dir, "config.local.json"), JSON.stringify({ backupDir: "~/elsewhere" }));
  assert.equal(loadConfig(dir).backupDir, join(homedir(), "elsewhere"));
});

test("the inbox feed is off until config.local.json gives its address and key", () => {
  const dir = mkdtempSync(join(tmpdir(), "guild-finder-config-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ ledgerPath: "~/l.md", resumeDir: "~/r", outDir: "~/o", guildNotesPath: "~/n" }));
  assert.deepEqual([loadConfig(dir).inboxUrl, loadConfig(dir).inboxKey], ["", ""]);
  writeFileSync(join(dir, "config.local.json"), JSON.stringify({ inboxUrl: "https://script.google.com/macros/s/x/exec", inboxKey: "k" }));
  assert.deepEqual([loadConfig(dir).inboxUrl, loadConfig(dir).inboxKey], ["https://script.google.com/macros/s/x/exec", "k"]);
});
