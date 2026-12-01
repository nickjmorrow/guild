import { test } from "node:test";
import assert from "node:assert/strict";
import { isSubmitControl } from "./submit-guard.ts";

test("refuses submit and send-application controls anywhere", () => {
  assert.equal(isSubmitControl("Submit Application", false), true);
  assert.equal(isSubmitControl("Submit", true), true);
  assert.equal(isSubmitControl("Send application", false), true);
});

test("Apply is allowed unless it submits a form", () => {
  assert.equal(isSubmitControl("Apply", false), false);
  assert.equal(isSubmitControl("Apply Manually", false), false);
  assert.equal(isSubmitControl("Apply", true), true);
});

test("ordinary controls pass", () => {
  assert.equal(isSubmitControl("Decline", false), false);
  assert.equal(isSubmitControl("Next", true), false);
});
