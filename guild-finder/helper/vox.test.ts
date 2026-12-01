import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readVoice } from "./vox.ts";

function profileWithSample() {
  const d = mkdtempSync(join(tmpdir(), "guild-finder-vox-"));
  mkdirSync(join(d, "voice"));
  writeFileSync(join(d, "voice", "a.md"), "FILE SAMPLE");
  writeFileSync(join(d, "cli.py"), "");
  return d;
}

test("uses the kit's guide, habits and samples for the question", () => {
  const d = profileWithSample();
  const calls: string[][] = [];
  const run = (_file: string, args: string[]) => {
    calls.push(args);
    return JSON.stringify({ guide: "## application\nMission first.", habits: ["No em dashes."], samples: [{ date: "2026-10-21", text: "KIT SAMPLE" }] });
  };
  const v = readVoice(d, "Why Acme?", run, join(d, "cli.py"));
  assert.deepEqual(calls[0], ["context", "--audience", "application", "--topic", "Why Acme?", "--json"]);
  assert.match(v.guide, /Mission first\.[\s\S]*- No em dashes\./);
  assert.deepEqual(v.samples, ["KIT SAMPLE"]);
  rmSync(d, { recursive: true, force: true });
});

test("falls back to profile/voice when the kit fails", () => {
  const d = profileWithSample();
  const v = readVoice(
    d,
    "Why Acme?",
    () => {
      throw new Error("boom");
    },
    join(d, "cli.py"),
  );
  assert.deepEqual(v, { guide: "", samples: ["FILE SAMPLE"] });
  rmSync(d, { recursive: true, force: true });
});

test("falls back to profile/voice when the kit isn't installed", () => {
  const d = profileWithSample();
  const v = readVoice(
    d,
    "Why Acme?",
    () => {
      throw new Error("should not run");
    },
    join(d, "missing.py"),
  );
  assert.deepEqual(v, { guide: "", samples: ["FILE SAMPLE"] });
  rmSync(d, { recursive: true, force: true });
});

test("against the real kit, when it's on this machine", { skip: !process.env.VOX_LIVE }, () => {
  const v = readVoice(tmpdir(), "Tell us about a project you're proud of");
  assert.match(v.guide, /## application/);
  assert.ok(v.samples.length > 0);
});
