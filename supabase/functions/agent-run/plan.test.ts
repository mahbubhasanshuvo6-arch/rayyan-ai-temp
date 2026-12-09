import { test } from "node:test";
import assert from "node:assert/strict";
import { stripCodeFences, extractJsonObject, parseJsonLenient, repairTrailingCommas } from "./plan.ts";

const VALID_PLAN =
  '{"steps":[{"title":"Fetch page","tool":"read_url","input":{"url":"https://example.com/"}}]}';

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
  // The old first-"{"-to-last-"}" slice would include the trailing "{note}".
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
