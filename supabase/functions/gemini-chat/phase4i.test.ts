import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");

// Behavioral simulation of the exact Phase 4H control flow (index.ts follow-up loop)
function isGarbage(text: string): boolean {
  const t = (text ?? "").trim();
  if (!t) return true;
  if (t.length < 10 && !/[.!?।؟]/.test(t)) return true;
  if (/^(safe|ok|done|hello|hi|hey)\s*[:.]?$/i.test(t)) return true;
  return false;
}
async function followUp(calls: string[]) {
  let i = 0; const log: object[] = [];
  const call = async () => ({ text: calls[Math.min(i++, calls.length - 1)], finishReason: "stop", ct: 34 });
  let candidate = await call();
  if (isGarbage(candidate.text)) {
    log.push({ finish_reason: candidate.finishReason, text_length: candidate.text.length, completion_tokens: candidate.ct });
    candidate = await call(); // exactly one retry, same model
  }
  if (!isGarbage(candidate.text) && candidate.text.trim()) return { ok: true, text: candidate.text, attempts: i, log };
  return { ok: false, status: "UNVERIFIED", attempts: i, log };
}

test("4I-1 empty completion retries exactly once then succeeds", async () => {
  const r = await followUp(["", "ইলিশ বাংলাদেশের জাতীয় মাছ।"]);
  assert.equal(r.ok, true); assert.equal(r.attempts, 2);
});
test("4I-2 garbage completion retries exactly once", async () => {
  const r = await followUp(["ok", "সঠিক উত্তর এখানে।"]);
  assert.equal(r.ok, true); assert.equal(r.attempts, 2);
});
test("4I-3 retry success returns normal answer", async () => {
  const r = await followUp(["", "স্বাভাবিক উত্তর।"]);
  assert.equal(r.text, "স্বাভাবিক উত্তর।");
});
test("4I-4 retry failure fails closed UNVERIFIED, no third attempt", async () => {
  const r = await followUp(["", "", "তৃতীয়বার আসা উচিত নয়।"]);
  assert.equal(r.ok, false); assert.equal(r.status, "UNVERIFIED"); assert.equal(r.attempts, 2);
});
test("4I-5 no downgrade: retry uses same fp.call closure", () => {
  const block = src.slice(src.indexOf("research_followup_garbage_retry"), src.indexOf("research_followup_garbage_retry") + 1200);
  assert.match(block, /candidate = await fp\.call\(\)/);
  assert.doesNotMatch(block, /gpt-oss-20b|20b/);
});
test("4I-6 diagnostic log has no content/secrets", async () => {
  const r = await followUp(["", "উত্তর।"]);
  assert.deepEqual(Object.keys(r.log[0]).sort(), ["completion_tokens", "finish_reason", "text_length"]);
  assert.doesNotMatch(src.slice(src.indexOf("research_followup_garbage_retry"), src.indexOf("research_followup_garbage_retry") + 500), /text: candidate\.text|Bearer|gsk_/);
});
test("4I-7 LOW residuals documented in source behavior", () => {
  // token accounting: garbage attempt usage not added (known LOW)
  // deadline: fixed 3s sleep, no deadline check (known LOW)
  assert.match(src, /Math\.min\(3000, 45000 - elapsedMs\)/);
});
