import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const indexSrc = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

test("4H: garbage/empty follow-up gets exactly one same-model retry", () => {
  assert.match(indexSrc, /research_followup_garbage_retry/);
  assert.match(indexSrc, /await sleep\(3000\);\s*\n\s*candidate = await fp\.call\(\);/);
});

test("4H: retry diagnostic logs finish_reason and lengths, never content", () => {
  assert.match(indexSrc, /finish_reason: candidate\.finishReason/);
  assert.match(indexSrc, /text_length: \(candidate\.text \?\? ""\)\.length/);
  assert.doesNotMatch(indexSrc, /research_followup_garbage_retry[\s\S]{0,400}text: candidate\.text/);
});

test("4H: fail-closed path unchanged after retry", () => {
  assert.match(indexSrc, /returned garbage or empty response/);
  assert.match(indexSrc, /research_answer_unavailable|sources-only|UNVERIFIED/);
});

test("4H: no small-model downgrade introduced in retry", () => {
  const retryBlock = indexSrc.slice(indexSrc.indexOf("research_followup_garbage_retry"), indexSrc.indexOf("research_followup_garbage_retry") + 600);
  assert.doesNotMatch(retryBlock, /gpt-oss-20b/);
});
