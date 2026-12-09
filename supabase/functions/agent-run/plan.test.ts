import { test } from "node:test";
import assert from "node:assert/strict";
import { stripCodeFences, extractJsonObject, parseJsonLenient } from "./plan.ts";

const VALID_PLAN =
  '{"steps":[{"title":"Fetch page","tool":"read_url","input":{"url":"https://example.com/"}}]}';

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

test("returns the first balanced object when two objects are present", () => {
  const first = '{"steps":[]}';
  const text = first + " " + VALID_PLAN;
  assert.equal(extractJsonObject(text), first);
});

test("stripCodeFences removes fences but keeps JSON", () => {
  // The opening fence and its newline are removed; the newline before the
  // closing fence remains.
  assert.equal(stripCodeFences("```json\n" + VALID_PLAN + "\n```"), VALID_PLAN + "\n");
  assert.equal(stripCodeFences(VALID_PLAN), VALID_PLAN);
});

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
