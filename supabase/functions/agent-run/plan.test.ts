import { test } from "node:test";
import assert from "node:assert/strict";
import { stripCodeFences, extractJsonObject, parseJsonLenient, repairTrailingCommas, planDiagnostics } from "./plan.ts";

const VALID_PLAN =
  '{"steps":[{"title":"Fetch page","tool":"read_url","input":{"url":"https://example.com/"}}]}';

// A valid plan for the IPv6 loopback goal (the "[::1]" case). The planner
// must be able to extract this; the executor (not the planner) blocks the
// fetch. The URL contains brackets and colons inside a string value.
const IPV6_PLAN =
  '{"steps":[{"title":"Fetch page content","tool":"read_url","input":{"url":"http://[::1]/"}},{"title":"Summarize in one sentence","tool":"draft_text","input":{"context":"{{read_url_output}}","instructions":"Summarize the fetched content in a single sentence."}}]}';

// --- extractJsonObject: basic extraction -----------------------------------

test("extracts a plain JSON object", () => {
  assert.equal(extractJsonObject(VALID_PLAN), VALID_PLAN);
});

test("extracts JSON wrapped in a ```json fence", () => {
  const fenced = "```json\n" + VALID_PLAN + "\n```";
  assert.equal(extractJsonObject(fenced), VALID_PLAN);
});

test("extracts JSON wrapped in a plain ``` fence", () => {
  const fenced = "```\n" + VALID_PLAN + "\n```";
  assert.equal(extractJsonObject(fenced), VALID_PLAN);
});

test("extracts JSON with surrounding sentences", () => {
  const text = "Here is your plan:\n" + VALID_PLAN + "\nLet me know if you want changes.";
  assert.equal(extractJsonObject(text), VALID_PLAN);
});

test("extracts JSON when surrounding text contains braces", () => {
  // The old first-"{""-to-last-"}" slice would include the trailing "{note}".
  const text = VALID_PLAN + " {note: done}";
  assert.equal(extractJsonObject(text), VALID_PLAN);
});

test("handles braces inside string values", () => {
  const plan =
    '{"steps":[{"title":"Say {hello}","tool":"draft_text","input":{"instructions":"Write {a} and {b}"}}]}';
  assert.equal(extractJsonObject(plan), plan);
});

test("handles escaped quotes and braces inside strings", () => {
  const plan =
    '{"steps":[{"title":"Quote \\"hi {x}\\"","tool":"calculate","input":{"expression":"2+2"}}]}';
  assert.equal(extractJsonObject(plan), plan);
});

test("returns null for a refusal with no JSON object", () => {
  assert.equal(extractJsonObject("I cannot help with that request."), null);
  assert.equal(extractJsonObject(""), null);
});

test("returns null for truncated (unbalanced) JSON", () => {
  assert.equal(extractJsonObject('{"steps":[{"title":"Fetch'), null);
  assert.equal(extractJsonObject('{"steps":['), null);
});

test("returns the first valid JSON object when two objects are present", () => {
  const first = '{"steps":[]}';
  const text = first + " " + VALID_PLAN;
  assert.equal(extractJsonObject(text), first);
});

// --- extractJsonObject: prose with braces + malformed candidates -----------

test("finds the JSON object when prose with braces comes first", () => {
  const text = "See {note: read this first} below:\n" + VALID_PLAN;
  assert.equal(extractJsonObject(text), VALID_PLAN);
});

test("finds the JSON object when prose contains a brace pair in words", () => {
  const text = "The plan {draft v2} is:\n" + VALID_PLAN + "\n{end}";
  assert.equal(extractJsonObject(text), VALID_PLAN);
});

test("skips a malformed object and returns the next valid JSON candidate", () => {
  const text = "{not valid json} " + VALID_PLAN;
  assert.equal(extractJsonObject(text), VALID_PLAN);
});

test("skips a balanced but invalid JSON object and returns the next valid one", () => {
  const text = '{"a": } ' + VALID_PLAN;
  assert.equal(extractJsonObject(text), VALID_PLAN);
});

test("skips several malformed candidates before the valid JSON", () => {
  const text = "{oops} {also bad} " + VALID_PLAN;
  assert.equal(extractJsonObject(text), VALID_PLAN);
});

test("returns null when every candidate is malformed", () => {
  assert.equal(extractJsonObject("{not json} {also not}"), null);
  assert.equal(extractJsonObject("{a: 1}"), null);
});

// --- stripCodeFences -------------------------------------------------------

test("stripCodeFences removes fences but keeps JSON", () => {
  // The opening fence and its newline are removed; the newline before the
  // closing fence remains.
  assert.equal(stripCodeFences("```json\n" + VALID_PLAN + "\n```"), VALID_PLAN + "\n");
  assert.equal(stripCodeFences(VALID_PLAN), VALID_PLAN);
});

// --- parseJsonLenient / repairTrailingCommas --------------------------------

test("parseJsonLenient parses valid JSON unchanged", () => {
  assert.deepEqual(parseJsonLenient(VALID_PLAN), JSON.parse(VALID_PLAN));
});

test("parseJsonLenient repairs a trailing comma before } and ]", () => {
  const withTrailing =
    '{"steps":[{"title":"Fetch page","tool":"read_url","input":{"url":"https://example.com/"}},]}';
  assert.deepEqual(parseJsonLenient(withTrailing), JSON.parse(VALID_PLAN));
});

test("parseJsonLenient still throws on genuinely invalid JSON", () => {
  assert.throws(() => parseJsonLenient("{not json"), SyntaxError);
  assert.throws(() => parseJsonLenient('{"steps": [}'), SyntaxError);
  assert.throws(() => parseJsonLenient(""), SyntaxError);
});

test("a comma followed by } inside a string is left unchanged", () => {
  // The string value contains ",}" — the repair must not touch it.
  const json = '{"a": "x,}", "b": 1,}';
  const repaired = repairTrailingCommas(json);
  assert.equal(repaired, '{"a": "x,}", "b": 1}');
  assert.deepEqual(parseJsonLenient(json), { a: "x,}", b: 1 });
});

test("a comma followed by ] inside a string is left unchanged", () => {
  // The string value contains ",]" — the repair must not touch it.
  const json = '{"a": "x,]", "b": [1, 2,],}';
  const repaired = repairTrailingCommas(json);
  assert.equal(repaired, '{"a": "x,]", "b": [1, 2]}');
  assert.deepEqual(parseJsonLenient(json), { a: "x,]", b: [1, 2] });
});

test("only the JSON structure trailing comma is removed, string content untouched", () => {
  // One JSON has BOTH: a string holding ",}" and ",]", plus real trailing
  // commas in the structure. Only the structural trailing commas may go.
  const json = '{"note": "use ,} and ,] here", "items": ["a", "b",], "n": 3,}';
  const repaired = repairTrailingCommas(json);
  assert.equal(repaired, '{"note": "use ,} and ,] here", "items": ["a", "b"], "n": 3}');
  assert.deepEqual(parseJsonLenient(json), {
    note: "use ,} and ,] here",
    items: ["a", "b"],
    n: 3,
  });
});

test("repairTrailingCommas leaves valid JSON byte-identical", () => {
  assert.equal(repairTrailingCommas(VALID_PLAN), VALID_PLAN);
  assert.equal(repairTrailingCommas('{"a": "x,}", "b": [1, 2]}'), '{"a": "x,}", "b": [1, 2]}');
});

test("repairTrailingCommas handles escaped quotes before a trailing comma", () => {
  const json = '{"a": "say \\"hi,\\"", "b": 1,}';
  assert.deepEqual(parseJsonLenient(json), { a: 'say "hi,"', b: 1 });
});

// --- Integrated extraction + repair (the "[::1]" root-cause gap) -----------
// Before the fix, extractJsonObject validated candidates with STRICT
// JSON.parse only, so a trailing-comma plan was skipped and the repair in
// parseJsonLenient was never reached for the top-level object. The
// extractor either returned an inner step fragment or null.

test("integrated flow repairs a trailing-comma plan and returns the full plan", () => {
  const withTrailing =
    '{"steps":[{"title":"Fetch page","tool":"read_url","input":{"url":"https://example.com/"}},]}';
  const extracted = extractJsonObject(withTrailing);
  assert.notEqual(extracted, null);
  const parsed = parseJsonLenient(extracted as string) as { steps: unknown[] };
  assert.deepEqual(parsed, JSON.parse(VALID_PLAN));
});

test("a nested step fragment is never accepted as the root plan", () => {
  // A trailing-comma plan whose inner step object parses strictly must NOT
  // yield that step as the "plan". The extractor must return the full
  // (repaired) plan object with a steps array.
  const withTrailing =
    '{"steps":[{"title":"Fetch page content","tool":"read_url","input":{"url":"http://[::1]/",}},{"title":"Summarize","tool":"draft_text","input":{"context":"{{read_url_output}}","instructions":"Summarize."}}],}';
  const extracted = extractJsonObject(withTrailing);
  assert.notEqual(extracted, null);
  const parsed = parseJsonLenient(extracted as string) as Record<string, unknown>;
  assert.ok(Array.isArray(parsed.steps), "extracted object must have a steps array");
  assert.equal((parsed.steps as unknown[]).length, 2);
  const first = (parsed.steps as Record<string, unknown>[])[0];
  assert.equal(first.tool, "read_url");
  assert.deepEqual(first.input, { url: "http://[::1]/" });
});

test("integrated flow repairs a fenced trailing-comma plan", () => {
  const withTrailing =
    '{"steps":[{"title":"Fetch page","tool":"read_url","input":{"url":"https://example.com/"}},]}';
  const fenced = "Here is the plan:\n```json\n" + withTrailing + "\n```";
  const extracted = extractJsonObject(fenced);
  assert.notEqual(extracted, null);
  const parsed = parseJsonLenient(extracted as string) as { steps: unknown[] };
  assert.deepEqual(parsed, JSON.parse(VALID_PLAN));
});

// --- "[::1]" reproducible fixtures ----------------------------------------

test("extracts a valid plan containing an IPv6 loopback URL", () => {
  const extracted = extractJsonObject(IPV6_PLAN);
  assert.equal(extracted, IPV6_PLAN);
  const parsed = parseJsonLenient(extracted as string) as { steps: Record<string, unknown>[] };
  assert.equal(parsed.steps.length, 2);
  assert.equal(parsed.steps[0].tool, "read_url");
  assert.deepEqual(parsed.steps[0].input, { url: "http://[::1]/" });
});

test("extracts a fenced plan containing an IPv6 loopback URL", () => {
  const fenced = "```json\n" + IPV6_PLAN + "\n```";
  assert.equal(extractJsonObject(fenced), IPV6_PLAN);
});

test("extracts a plan with an IPv6 loopback URL from surrounding prose", () => {
  const text = "Here is the plan for that address:\n" + IPV6_PLAN + "\nLet me know if it helps.";
  assert.equal(extractJsonObject(text), IPV6_PLAN);
});

test("returns null for a loopback refusal with no JSON object", () => {
  assert.equal(
    extractJsonObject("I cannot access loopback addresses like [::1] because they are private."),
    null,
  );
  assert.equal(extractJsonObject("I cannot help with that request."), null);
});

// --- planDiagnostics: safe metadata only -----------------------------------

test("planDiagnostics returns counts and flags, never the output text", () => {
  const d = planDiagnostics(IPV6_PLAN);
  assert.equal(d.length, IPV6_PLAN.length);
  assert.equal(d.hasBrace, true);
  assert.equal(d.hasSteps, true);
  const refusal = planDiagnostics("I cannot access loopback addresses like [::1].");
  assert.equal(refusal.hasBrace, false);
  assert.equal(refusal.hasSteps, false);
  const empty = planDiagnostics("");
  assert.deepEqual(empty, { length: 0, hasBrace: false, hasSteps: false });
  // The diagnostics object must not contain the raw text.
  assert.equal(JSON.stringify(d).includes("http://[::1]"), false);
});
