import assert from "node:assert/strict";
import { test } from "node:test";

import { TEMPLATES, planChallenge, suggestTemplates } from "./plan";

test("all app templates are bundled", () => {
  assert.equal(TEMPLATES.length, 14);
  assert.ok(TEMPLATES.every((t) => t.id && t.name && t.suggestedDuration > 0));
});

test("goal keywords find the right template", () => {
  assert.equal(suggestTemplates("I want to go to the gym")[0].id, "gym_30");
  assert.equal(suggestTemplates("leetcode daily")[0].id, "leetcode_30");
});

test("coin math mirrors app settlement", () => {
  const p = planChallenge("read", 30, 40);
  const byLabel = Object.fromEntries(p.coinScenarios.map((s) => [s.label, s.yourCoinChange]));
  assert.equal(byLabel["You both finish every day"], 25 * 30);
  assert.equal(byLabel["You finish every day, your partner never does"], 40 * 30);
  assert.equal(byLabel["You miss every day, your partner never misses"], -40 * 30);
  assert.equal(byLabel["Neither of you ever finishes"], -25 * 30);
  assert.equal(p.checkpoints.at(-1)?.day, 30);
});

test("bad input is rejected, and no money wording leaks", () => {
  assert.throws(() => planChallenge("x", 1, 25), RangeError);
  assert.throws(() => planChallenge("x", 30, 0), RangeError);
  const blob = JSON.stringify([planChallenge("gym", 7, 25, "gym"), TEMPLATES]);
  assert.doesNotMatch(blob, /₹|rupee|UPI|real money|cash/i);
});
