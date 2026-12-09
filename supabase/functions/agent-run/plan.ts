// plan.ts — Pure helpers for extracting a planner JSON object from LLM text.
// No Deno/Node-specific imports, so this module is unit-testable with node:test.
//
// The planner LLM sometimes wraps its JSON in Markdown fences, adds a short
// sentence before/after the JSON, or leaves a trailing comma. The old
// parsePlan sliced from the first "{" to the last "}", which breaks when the
// surrounding text contains braces and cannot recover from fences.
// These helpers extract the first valid JSON object and repair one common
// LLM error (trailing commas) WITHOUT weakening schema validation: the
// caller still JSON.parses the result and validates the plan shape strictly.
//
// Safety invariant: string contents are NEVER modified. Both the brace
// matcher and the trailing-comma repair are string-aware (they track
// double-quoted strings and backslash escapes), so a comma, "}" or "]"
// inside a string value is always left untouched. No regex is used to
// rewrite JSON.

/** Remove Markdown code fences (```json / ```) from LLM output. */
export function stripCodeFences(text: string): string {
  // Remove opening fences (``` or ```json, optional trailing whitespace/newline)
  // and any remaining closing fences.
  return text.replace(/```(?:json)?[ \t]*\r?\n?/gi, "").replace(/```/g, "");
}

/** True for a plain JSON object (not null, not an array). */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Return the balanced JSON object starting at `start`, or null when the
 * braces never balance (truncated output). String-aware: "{" / "}" inside
 * double-quoted string values (with backslash escapes) do not disturb the
 * depth count. Nested objects and arrays are handled.
 */
function extractBalancedObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else {
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) return text.slice(start, i + 1);
      }
    }
  }
  return null; // Unbalanced braces (truncated output).
}

/**
 * Extract the first VALID JSON object from text.
 * Returns the JSON substring, or null when no valid JSON object exists.
 *
 * Candidates are tried in order, one "{" at a time. A candidate is accepted
 * when it parses as a plain JSON object, either strictly or after the
 * trailing-comma repair (see repairTrailingCommas). When the repair is
 * applied, the REPAIRED string is returned, so the caller can parse it
 * strictly. This handles:
 * - prose with braces before the JSON ("See {note} below: {...}") — the
 *   prose braces form a balanced but non-JSON candidate and are skipped;
 * - a malformed object before the real one ("{not json} {...}") — the
 *   malformed candidate fails to parse and the next candidate is tried;
 * - a trailing comma in the top-level plan object — the outer candidate is
 *   repaired and returned, instead of being skipped (which used to let an
 *   inner step fragment win, or return null when no inner object parsed).
 * The first candidate that parses as a plain JSON object wins.
 */
export function extractJsonObject(text: string): string | null {
  const unfenced = stripCodeFences(text);
  let searchFrom = 0;
  while (true) {
    const start = unfenced.indexOf("{", searchFrom);
    if (start < 0) return null;
    const candidate = extractBalancedObject(unfenced, start);
    if (candidate !== null) {
      try {
        if (isPlainObject(JSON.parse(candidate))) return candidate;
      } catch {
        // Not valid JSON as-is — try the trailing-comma repair before
        // giving up on this candidate. Without this, a trailing-comma
        // plan is skipped here and the repair in parseJsonLenient is
        // never reached for the top-level object.
        try {
          const repaired = repairTrailingCommas(candidate);
          if (isPlainObject(JSON.parse(repaired))) return repaired;
        } catch {
          // Still not valid JSON — try the next candidate.
        }
      }
    }
    // Move past this "{" so the same brace is never retried.
    searchFrom = start + 1;
  }
}

/**
 * Remove trailing commas from JSON structure, string-aware.
 * A comma is removed ONLY when it sits outside any string and the next
 * non-whitespace character is "}" or "]". Commas, "}" and "]" inside
 * string values are copied through untouched. No regex is used.
 */
export function repairTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === ",") {
      // Look ahead past whitespace: a trailing comma is followed by } or ].
      let j = i + 1;
      while (j < text.length && (text[j] === " " || text[j] === "\t" || text[j] === "\n" || text[j] === "\r")) j++;
      if (j < text.length && (text[j] === "}" || text[j] === "]")) {
        continue; // Skip this trailing comma.
      }
      out += ch;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Parse JSON, repairing one common LLM error: a trailing comma before
 * "}" or "]". The repair is string-aware (see repairTrailingCommas), so
 * string contents are never changed. Throws SyntaxError when the text is
 * not valid JSON even after that single repair.
 */
export function parseJsonLenient(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return JSON.parse(repairTrailingCommas(text));
  }
}

/**
 * Safe diagnostic metadata for a planner LLM output.
 * Returns ONLY counts and boolean flags — never the output text itself.
 * Used when planning fails, so a future failure can be told apart
 * (refusal with no JSON vs. malformed JSON vs. truncated output)
 * without storing or logging the raw model response.
 */
export interface PlanDiagnostics {
  /** Character length of the raw output. */
  length: number;
  /** Whether the output contains any "{" (i.e. any JSON-like content). */
  hasBrace: boolean;
  /** Whether the output mentions a "steps" key. */
  hasSteps: boolean;
}

export function planDiagnostics(text: string): PlanDiagnostics {
  return {
    length: text.length,
    hasBrace: text.includes("{"),
    hasSteps: text.includes("steps"),
  };
}
