import { test } from "node:test";
import assert from "node:assert/strict";
import { enforceRisk, enforceRiskWithQuota } from "./risk.ts";

const base = {
  tool: "save_memory",
  requiresApproval: true,
  approval: { status: "approved", input_hash: "h1" },
  currentInputHash: "h1",
  quotaAllowed: true,
};

test("4T-D valid approval executes", () => assert.equal(enforceRisk(base), "execute"));
test("4T-D missing approval awaits approval", () => assert.equal(enforceRisk({ ...base, approval: null }), "awaiting_approval"));
test("4T-D input_hash mismatch blocks", () => assert.equal(enforceRisk({ ...base, currentInputHash: "h2" }), "blocked"));
test("4T-D pending approval awaits approval", () => assert.equal(enforceRisk({ ...base, approval: { status: "pending", input_hash: "h1" } }), "awaiting_approval"));
test("4T-D quota exhausted blocks", () => assert.equal(enforceRisk({ ...base, quotaAllowed: false }), "blocked"));
test("4T-D critical with approval blocks", () => assert.equal(enforceRisk({ ...base, tool: "evil" }), "blocked"));
test("4T-D unknown tool fails closed", () => assert.equal(enforceRisk({ ...base, tool: "" }), "blocked"));
test("4T-D classification exception fails closed", () => assert.equal(enforceRisk({ ...base, classify: () => { throw new Error("x"); } }), "blocked"));

test("4T-G approved real hash consumes quota once and executes", async () => {
  let calls = 0;
  const result = await enforceRiskWithQuota({ ...base, consumeQuota: async () => { calls++; return true; } });
  assert.equal(result, "execute");
  assert.equal(calls, 1);
});
test("4T-G missing approval does not consume quota", async () => {
  let calls = 0;
  const result = await enforceRiskWithQuota({ ...base, approval: null, consumeQuota: async () => { calls++; return true; } });
  assert.equal(result, "awaiting_approval");
  assert.equal(calls, 0);
});
test("4T-G pending approval does not consume quota", async () => {
  let calls = 0;
  const result = await enforceRiskWithQuota({ ...base, approval: { status: "pending", input_hash: "h1" }, consumeQuota: async () => { calls++; return true; } });
  assert.equal(result, "awaiting_approval");
  assert.equal(calls, 0);
});
test("4T-G changed input hash does not consume quota", async () => {
  let calls = 0;
  const result = await enforceRiskWithQuota({ ...base, currentInputHash: "changed", consumeQuota: async () => { calls++; return true; } });
  assert.equal(result, "blocked");
  assert.equal(calls, 0);
});
test("4T-G exhausted real quota blocks after approval", async () => {
  let calls = 0;
  const result = await enforceRiskWithQuota({ ...base, consumeQuota: async () => { calls++; return false; } });
  assert.equal(result, "blocked");
  assert.equal(calls, 1);
});
test("4T-G critical tool never consumes quota", async () => {
  let calls = 0;
  const result = await enforceRiskWithQuota({ ...base, tool: "unknown_tool", consumeQuota: async () => { calls++; return true; } });
  assert.equal(result, "blocked");
  assert.equal(calls, 0);
});
test("4T-G low-risk tool consumes quota without approval", async () => {
  let calls = 0;
  const result = await enforceRiskWithQuota({
    tool: "calculate", requiresApproval: false, approval: null, currentInputHash: "",
    consumeQuota: async () => { calls++; return true; },
  });
  assert.equal(result, "execute");
  assert.equal(calls, 1);
});
test("4T-G quota RPC errors propagate fail-closed", async () => {
  await assert.rejects(
    enforceRiskWithQuota({ ...base, consumeQuota: async () => { throw new Error("quota RPC failed"); } }),
    /quota RPC failed/,
  );
});
