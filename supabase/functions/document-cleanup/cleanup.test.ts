import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_BATCH_SIZE,
  MAX_BATCH_SIZE,
  STALE_MINUTES,
  isSafeUserStoragePath,
  normalizeBatchSize,
  staleBeforeIso,
  workerSecretMatches,
} from "./cleanup.ts";

test("worker secret accepts current and rotation secret only", () => {
  assert.equal(workerSecretMatches("current-secret", "current-secret"), true);
  assert.equal(workerSecretMatches("previous-secret", "current-secret", "previous-secret"), true);
  assert.equal(workerSecretMatches("wrong-secret", "current-secret", "previous-secret"), false);
  assert.equal(workerSecretMatches("", "current-secret"), false);
  assert.equal(workerSecretMatches("current-secret", ""), false);
});

test("batch size has a safe default and is bounded", () => {
  assert.equal(normalizeBatchSize(undefined), DEFAULT_BATCH_SIZE);
  assert.equal(normalizeBatchSize("25"), DEFAULT_BATCH_SIZE);
  assert.equal(normalizeBatchSize(0), 1);
  assert.equal(normalizeBatchSize(3.9), 3);
  assert.equal(normalizeBatchSize(1000), MAX_BATCH_SIZE);
});

test("cleanup staleness cannot be configured below the safety window", () => {
  const now = Date.parse("2026-12-08T00:00:00.000Z");
  assert.equal(STALE_MINUTES, 15);
  assert.equal(staleBeforeIso(now), "2026-12-07T23:45:00.000Z");
  assert.equal(staleBeforeIso(now, 1), "2026-12-07T23:45:00.000Z");
  assert.equal(staleBeforeIso(now, 20), "2026-12-07T23:40:00.000Z");
});

test("storage paths must be scoped to the owner", () => {
  assert.equal(isSafeUserStoragePath("user-1/tmp/file.txt", "user-1"), true);
  assert.equal(isSafeUserStoragePath("user-1/file.txt", "user-1"), true);
  assert.equal(isSafeUserStoragePath("user-2/tmp/file.txt", "user-1"), false);
  assert.equal(isSafeUserStoragePath("/user-1/file.txt", "user-1"), false);
  assert.equal(isSafeUserStoragePath("user-1/../other.txt", "user-1"), false);
  assert.equal(isSafeUserStoragePath("user-1//file.txt", "user-1"), false);
  assert.equal(isSafeUserStoragePath("user-1\\file.txt", "user-1"), false);
});
