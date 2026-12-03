import { test } from "node:test";
import assert from "node:assert/strict";
import { taskOutcome } from "./completion.ts";

test("zero steps fails instead of completing", () => {
  assert.equal(taskOutcome([]), "fail");
});

test("only failed steps fail instead of completing", () => {
  assert.equal(taskOutcome(["failed"]), "fail");
  assert.equal(taskOutcome(["failed", "failed"]), "fail");
});

test("all steps must succeed before task completes", () => {
  assert.equal(taskOutcome(["succeeded"]), "complete");
  assert.equal(taskOutcome(["succeeded", "succeeded", "succeeded"]), "complete");
});

test("partially completed steps fail instead of completing", () => {
  assert.equal(taskOutcome(["succeeded", "failed"]), "fail");
  assert.equal(taskOutcome(["failed", "succeeded"]), "fail");
});

test("pending, running, and unknown step statuses never complete", () => {
  assert.equal(taskOutcome(["succeeded", "pending"]), "fail");
  assert.equal(taskOutcome(["succeeded", "running"]), "fail");
  assert.equal(taskOutcome(["succeeded", "unknown"]), "fail");
});
