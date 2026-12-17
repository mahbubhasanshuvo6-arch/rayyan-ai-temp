export type VerificationStep = {
  tool: unknown;
  input: unknown;
  output: unknown;
  status: unknown;
};

export type VerificationResult = {
  verified: boolean;
  status: "verified" | "failed" | "unsupported";
  reason: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A separate shunting-yard evaluator is used by the verifier rather than the
// calculator's execution parser. It supports the same bounded arithmetic grammar.
function independentlyEvaluate(expression: string): number | null {
  const tokens = expression.match(/\d+(?:\.\d+)?|[()+\-*/^%]/g) ?? [];
  if (!tokens.length || tokens.join("").length !== expression.replace(/\s+/g, "").length) return null;

  const output: (number | string)[] = [];
  const operators: string[] = [];
  const precedence: Record<string, number> = {
    "+": 1, "-": 1,
    "*": 2, "/": 2, "%": 2,
    "^": 3,
    "u+": 4, "u-": 4,
  };
  let expectsOperand = true;

  for (const token of tokens) {
    if (/^\d/.test(token)) {
      if (!expectsOperand) return null;
      const number = Number(token);
      if (!Number.isFinite(number)) return null;
      output.push(number);
      expectsOperand = false;
      continue;
    }

    if (token === "(") {
      if (!expectsOperand) return null;
      operators.push(token);
      continue;
    }

    if (token === ")") {
      if (expectsOperand) return null;
      while (operators.length && operators[operators.length - 1] !== "(") {
        output.push(operators.pop()!);
      }
      if (operators.pop() !== "(") return null;
      expectsOperand = false;
      continue;
    }

    if (expectsOperand) {
      if (token !== "+" && token !== "-") return null;
      operators.push(token === "+" ? "u+" : "u-");
      continue;
    }

    const rightAssociative = token === "^";
    while (operators.length) {
      const top = operators[operators.length - 1];
      if (top === "(") break;
      const topPrecedence = precedence[top];
      const currentPrecedence = precedence[token];
      if (topPrecedence < currentPrecedence || (rightAssociative && topPrecedence === currentPrecedence)) break;
      output.push(operators.pop()!);
    }
    operators.push(token);
    expectsOperand = true;
  }

  if (expectsOperand) return null;
  while (operators.length) {
    const operator = operators.pop()!;
    if (operator === "(") return null;
    output.push(operator);
  }

  const values: number[] = [];
  for (const item of output) {
    if (typeof item === "number") {
      values.push(item);
      continue;
    }
    if (item === "u+" || item === "u-") {
      if (values.length < 1) return null;
      const operand = values.pop()!;
      values.push(item === "u-" ? -operand : operand);
      continue;
    }
    if (values.length < 2) return null;
    const right = values.pop()!;
    const left = values.pop()!;
    let value: number;
    switch (item) {
      case "+": value = left + right; break;
      case "-": value = left - right; break;
      case "*": value = left * right; break;
      case "/": value = left / right; break;
      case "%": value = left % right; break;
      case "^": value = left ** right; break;
      default: return null;
    }
    if (!Number.isFinite(value)) return null;
    values.push(value);
  }
  return values.length === 1 && Number.isFinite(values[0]) ? values[0] : null;
}

function verifyCalculate(step: VerificationStep): VerificationResult {
  if (!isRecord(step.input) || typeof step.input.expression !== "string") {
    return { verified: false, status: "failed", reason: "calculate_input_invalid" };
  }
  if (!isRecord(step.output) || typeof step.output.value !== "number" || !Number.isFinite(step.output.value)) {
    return { verified: false, status: "failed", reason: "calculate_output_invalid" };
  }

  const expression = step.input.expression.trim();
  const expected = independentlyEvaluate(expression);
  if (expected === null) {
    return { verified: false, status: "failed", reason: "calculate_expression_not_verifiable" };
  }
  const numericMatch = step.output.value === expected || (step.output.value === 0 && expected === 0);
  if (!numericMatch) {
    return { verified: false, status: "failed", reason: "calculate_value_mismatch" };
  }
  if (step.output.summary !== expression + " = " + expected) {
    return { verified: false, status: "failed", reason: "calculate_summary_mismatch" };
  }
  return { verified: true, status: "verified", reason: "all_steps_independently_verified" };
}

export function verifyTaskSteps(steps: VerificationStep[]): VerificationResult {
  if (!Array.isArray(steps) || steps.length === 0) {
    return { verified: false, status: "failed", reason: "no_steps_to_verify" };
  }

  for (const step of steps) {
    if (step.status !== "succeeded") {
      return { verified: false, status: "failed", reason: "step_not_succeeded" };
    }
    if (step.tool !== "calculate") {
      return { verified: false, status: "unsupported", reason: "unsupported_tool:" + String(step.tool ?? "unknown") };
    }
    const result = verifyCalculate(step);
    if (!result.verified) return result;
  }

  return { verified: true, status: "verified", reason: "all_steps_independently_verified" };
}
