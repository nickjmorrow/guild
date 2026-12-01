import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupDaily } from "./backup.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "guild-finder-backup-"));
const fakeStore = () => {
  const written: string[] = [];
  return {
    written,
    backupTo: (path: string) => {
      written.push(path);
      writeFileSync(path, "db");
    },
  };
};

test("backupDaily writes today's copy once", () => {
  const dir = tmp();
  const store = fakeStore();
  const now = new Date("2026-10-27T15:00:00Z");
  assert.equal(backupDaily(store, dir, now), join(dir, "guild-2026-10-27.db"));
  assert.equal(backupDaily(store, dir, now), null);
  assert.equal(store.written.length, 1);
});

test("backupDaily keeps only the newest 14 copies", () => {
  const dir = tmp();
  for (let d = 1; d <= 20; d++) writeFileSync(join(dir, `guild-2026-09-${String(d).padStart(2, "0")}.db`), "old");
  writeFileSync(join(dir, "notes.txt"), "not a backup");
  backupDaily(fakeStore(), dir, new Date("2026-10-27T15:00:00Z"));
  const left = readdirSync(dir).sort();
  assert.equal(left.filter((f) => f.endsWith(".db")).length, 14);
  assert.ok(left.includes("guild-2026-10-27.db"));
  assert.ok(!left.includes("guild-2026-09-07.db"));
  assert.ok(left.includes("guild-2026-09-08.db"));
  assert.ok(left.includes("notes.txt"));
});

test("backupDaily makes the folder when it doesn't exist", () => {
  const dir = join(tmp(), "nested", "backups");
  assert.ok(backupDaily(fakeStore(), dir, new Date("2026-10-27T15:00:00Z")));
});

test("a backup that fails partway leaves no file behind, so the next check tries again", () => {
  const dir = tmp();
  const now = new Date("2026-10-27T15:00:00Z");
  const failing = {
    backupTo: (path: string) => {
      writeFileSync(path, "half");
      throw new Error("disk full");
    },
  };
  assert.throws(() => backupDaily(failing, dir, now), /disk full/);
  assert.deepEqual(readdirSync(dir), []);
  assert.ok(backupDaily(fakeStore(), dir, now));
});
