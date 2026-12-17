import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyTaskSteps, type VerificationStep } from "./verification.ts";

const step = (overrides: Partial<VerificationStep> = {}): VerificationStep => ({
  tool: "calculate",
  input: { expression: "2 + 2" },
  output: { value: 4, summary: "2 + 2 = 4" },
  status: "succeeded",
  ...overrides,
});

test("independently verifies a correct calculation and summary", () => {
  assert.deepEqual(verifyTaskSteps([step()]), {
    verified: true, status: "verified", reason: "all_steps_independently_verified",
  });
});

test("supports precedence, parentheses, unary signs, powers, and modulo", () => {
  const cases = [
    step({ input: { expression: "3 * (2 + 4)" }, output: { value: 18, summary: "3 * (2 + 4) = 18" } }),
    step({ input: { expression: "-2^2" }, output: { value: 4, summary: "-2^2 = 4" } }),
    step({ input: { expression: "10 % 4" }, output: { value: 2, summary: "10 % 4 = 2" } }),
  ];
  for (const item of cases) assert.equal(verifyTaskSteps([item]).verified, true);
});

test("rejects a numerically incorrect tool output", () => {
  const result = verifyTaskSteps([step({ output: { value: 5, summary: "2 + 2 = 5" } })]);
  assert.equal(result.verified, false);
  assert.equal(result.reason, "calculate_value_mismatch");
});

test("rejects a correct number with a forged summary", () => {
  const result = verifyTaskSteps([step({ output: { value: 4, summary: "2 + 2 = 5" } })]);
  assert.equal(result.verified, false);
  assert.equal(result.reason, "calculate_summary_mismatch");
});

test("does not claim verification for unsupported tools", () => {
  const result = verifyTaskSteps([step({ tool: "web_search" })]);
  assert.equal(result.verified, false);
  assert.equal(result.status, "unsupported");
});

test("fails closed when any step did not succeed", () => {
  const result = verifyTaskSteps([step({ status: "failed" })]);
  assert.equal(result.verified, false);
  assert.equal(result.reason, "step_not_succeeded");
});

test("rejects an empty task", () => {
  assert.equal(verifyTaskSteps([]).verified, false);
  assert.equal(verifyTaskSteps([]).reason, "no_steps_to_verify");
});

test("rejects malformed calculator input", () => {
  const result = verifyTaskSteps([step({ input: { expression: 42 } })]);
  assert.equal(result.verified, false);
  assert.equal(result.reason, "calculate_input_invalid");
});

test("rejects missing or non-finite calculator output", () => {
  for (const output of [null, {}, { value: Number.POSITIVE_INFINITY, summary: "x" }]) {
    const result = verifyTaskSteps([step({ output })]);
    assert.equal(result.verified, false);
    assert.equal(result.reason, "calculate_output_invalid");
  }
});

test("rejects unsupported or non-finite expressions", () => {
  for (const expression of ["2/0", "2 + nope", "1e9", "()"]) {
    const result = verifyTaskSteps([step({
      input: { expression },
      output: { value: 4, summary: expression + " = 4" },
    })]);
    assert.equal(result.verified, false);
    assert.equal(result.reason, "calculate_expression_not_verifiable");
  }
});

test("every step must be independently verifiable", () => {
  const result = verifyTaskSteps([step(), step({ tool: "draft_text" })]);
  assert.equal(result.verified, false);
  assert.equal(result.status, "unsupported");
});
