import { test } from "node:test";
import assert from "node:assert/strict";
import { payTop, salaryTarget } from "./salary.ts";

test("payTop reads the highest annual figure in any posted range", () => {
  assert.equal(payTop("The base salary range is $175,000 - $200,000 per year."), 200000);
  assert.equal(payTop("Zone A: $150K–$190K. Zone B: $160K to $230K."), 230000);
  assert.equal(payTop("Competitive pay and equity."), null);
  assert.equal(payTop("Stipend $20 - $40 per hour"), null);
});

test("salaryTarget asks for the top of the band, never more than the cap ($150,000 by default), and the cap when no band is posted", () => {
  assert.equal(salaryTarget("Range: $120,000 - $140,000"), "$140,000");
  assert.equal(salaryTarget("Range: $180,000 - $260,000"), "$150,000");
  assert.equal(salaryTarget("No range posted."), "$150,000");
  assert.equal(salaryTarget(""), "$150,000");
});

test("salaryTarget takes the configured cap", () => {
  assert.equal(salaryTarget("Range: $180,000 - $260,000", 200_000), "$200,000");
});
