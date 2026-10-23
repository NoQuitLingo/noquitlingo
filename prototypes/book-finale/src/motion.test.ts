import test from "node:test";
import assert from "node:assert/strict";
import { closeDuration, foldForPull, PULL_THRESHOLD } from "./motion.ts";

test("pull stays continuous past readiness instead of freezing halfway", () => {
  assert.equal(foldForPull(-20), 0);
  assert.equal(foldForPull(0), 0);
  assert.ok(Math.abs(foldForPull(96) - 0.54885) < 0.001);
  assert.ok(foldForPull(PULL_THRESHOLD + 1) > foldForPull(PULL_THRESHOLD));
  assert.ok(foldForPull(192) > foldForPull(96));
  assert.ok(foldForPull(384) > foldForPull(192));
  assert.ok(foldForPull(800) < 0.9);
});
test("release settles from the current visual position with bounded duration", () => {
  assert.equal(closeDuration(0), 440);
  assert.equal(closeDuration(0.5), 220);
  assert.equal(closeDuration(0.8), 180);
  assert.equal(closeDuration(1), 180);
});
