// plan.ts — Pure helpers for extracting a planner JSON object from LLM text.
// No Deno/Node-specific imports, so this module is unit-testable with node:test.
//
// The planner LLM sometimes wraps its JSON in Markdown fences, adds a short
// sentence before/after the JSON, or leaves a trailing comma. The old
// parsePlan sliced from the first "{" to the last "}", which breaks when the
// surrounding text contains braces and cannot recover from fences.
// These helpers extract the first balanced JSON object and repair one common
// LLM error (trailing commas) WITHOUT weakening schema validation: the
// caller still JSON.parses the result and validates the plan shape strictly.

/** Remove Markdown code fences (```json / ```) from LLM output. */
export function stripCodeFences(text: string): string {
  // Remove opening fences (``` or ```json, optional trailing whitespace/newline)
  // and any remaining closing fences.
  return text.replace(/```(?:json)?[ \t]*\r?\n?/gi, "").replace(/```/g, "");
}

/**
 * Extract the first balanced JSON object from text.
 * Returns the JSON substring, or null when no balanced object exists.
 * Brace matching is string-aware, so "{" / "}" inside string values do not
 * disturb the depth count. Nested objects and arrays are handled.
 */
export function extractJsonObject(text: string): string | null {
  const unfenced = stripCodeFences(text);
  const start = unfenced.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < unfenced.length; i++) {
    const ch = unfenced[i];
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
        if (depth === 0) return unfenced.slice(start, i + 1);
      }
    }
  }
  return null; // Unbalanced braces (truncated output).
}

/**
 * Parse JSON, repairing one common LLM error: a trailing comma before
 * "}" or "]". Throws SyntaxError when the text is not valid JSON even
 * after that single repair. The repair never changes values, keys, or
 * structure; it only removes a stray comma.
 */
export function parseJsonLenient(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const repaired = text.replace(/,\s*([}\]])/g, "$1");
    return JSON.parse(repaired);
  }
}
