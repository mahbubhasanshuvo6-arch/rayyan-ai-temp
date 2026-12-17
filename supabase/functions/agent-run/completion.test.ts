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

import { completionGuard } from "./completion.ts";

test("completion guard requires the active running lease", () => {
  assert.deepEqual(completionGuard("worker-lock-1"), {
    status: "running",
    lock_token: "worker-lock-1",
  });
});

test("cancelled tasks cannot be overwritten by a late completion", () => {
  const row = { status: "cancelled", lock_token: "worker-lock-1", verified: false };
  const guard = completionGuard("worker-lock-1");
  const matches = row.status === guard.status && row.lock_token === guard.lock_token;
  if (matches) Object.assign(row, { status: "completed", verified: true });
  assert.equal(matches, false);
  assert.equal(row.status, "cancelled");
  assert.equal(row.verified, false);
});

test("a stale worker cannot complete a task after another worker claims it", () => {
  const row = { status: "running", lock_token: "worker-lock-2", verified: false };
  const guard = completionGuard("worker-lock-1");
  const matches = row.status === guard.status && row.lock_token === guard.lock_token;
  if (matches) Object.assign(row, { status: "completed", verified: true });
  assert.equal(matches, false);
  assert.equal(row.status, "running");
  assert.equal(row.verified, false);
});

test("the current worker may complete only while its lease is active", () => {
  const row = { status: "running", lock_token: "worker-lock-1", verified: false };
  const guard = completionGuard("worker-lock-1");
  const matches = row.status === guard.status && row.lock_token === guard.lock_token;
  if (matches) Object.assign(row, { status: "completed", verified: true });
  assert.equal(matches, true);
  assert.equal(row.status, "completed");
  assert.equal(row.verified, true);
});
