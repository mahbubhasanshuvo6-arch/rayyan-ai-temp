// Phase 4E TPM-aware judge tests (mock judge + fake sleep; no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildJudgePrompt,
  estimateTokens,
  truncateExcerpt,
  verifyClaims,
} from "./semantic-verifier.ts";
import { checkRiverClaims } from "./research-evidence.ts";

const SRC = [
  { content: "The hilsa (Tenualosa ilisha) is the national fish of Bangladesh. Peak breeding season is October to November in the Meghna and Padma rivers." },
  { content: "ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর। মেঘনা ও পদ্মা নদীতে ইলিশ পাওয়া যায়।" },
];
const REPLY = "ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।";
const okJudge = async () => JSON.stringify([
  { claim_index: 0, status: "SUPPORTED", evidence_quote: "ইলিশ বাংলাদেশের জাতীয় মাছ" },
  { claim_index: 1, status: "SUPPORTED", evidence_quote: "প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর" },
]);

test("Phase4E TPM exhausted + no wait: skip fail-closed, judge not called", async () => {
  let calls = 0;
  const r = await verifyClaims(REPLY, SRC, async () => { calls++; return "[]"; },
    { recentTokens: 7900, tpmBudget: 8000, maxWaitMs: 0 });
  assert.equal(calls, 0);
  assert.equal(r.verificationStatus, "unavailable");
  assert.equal(r.judgeFailureReason, "judge_skipped_tpm_budget");
  assert.ok(r.claims.every((c) => c.status === "UNVERIFIED"));
  assert.ok(r.disclosure && r.disclosure.includes("UNVERIFIED"));
});

test("Phase4E TPM tight + bounded wait: waits then calls judge once", async () => {
  let calls = 0; let slept = 0;
  const r = await verifyClaims(REPLY, SRC, async () => { calls++; return okJudge(); },
    { recentTokens: 7900, tpmBudget: 8000, maxWaitMs: 20000,
      sleep: async (ms) => { slept = ms; } });
  assert.equal(slept, 20000);
  assert.equal(calls, 1);
  assert.equal(r.budgetPlan?.action, "wait_then_call");
  assert.equal(r.overall, "SUPPORTED_BY_SOURCES");
});

test("Phase4E shrink path keeps accuracy (excerpt cap + 1 excerpt)", async () => {
  const long = [{ content: "filler ".repeat(300) + "ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।" },
    SRC[1]];
  const r = await verifyClaims(REPLY, long, okJudge,
    { recentTokens: 7600, tpmBudget: 8000, maxWaitMs: 20000, sleep: async () => {} });
  assert.ok((r.budgetPlan?.shrinkSteps.length ?? 0) >= 1);
  assert.equal(r.verificationStatus, "completed");
  assert.equal(r.overall, "SUPPORTED_BY_SOURCES");
});

test("Phase4E 429 after wait still fail-closed", async () => {
  const r = await verifyClaims(REPLY, SRC,
    async () => { throw new Error("Rate limit reached 429"); },
    { recentTokens: 7900, tpmBudget: 8000, maxWaitMs: 1000, sleep: async () => {} });
  assert.equal(r.verificationStatus, "unavailable");
  assert.ok(r.claims.every((c) => c.status === "UNVERIFIED"));
});

test("Phase4E excerpt truncation keeps claim window + quote", () => {
  const ex = "x ".repeat(500) + "peak breeding season is October to November here " + "y ".repeat(500);
  const t = truncateExcerpt(ex, "peak breeding season October", 350);
  assert.ok(t.length <= 350);
  assert.ok(t.includes("October to November"));
});

test("Phase4E compact prompt + token estimate sanity", () => {
  const p = buildJudgePrompt([{ claim: "ইলিশ জাতীয় মাছ", evidence: [{ sourceIndex: 1, excerpt: SRC[0].content }] }]);
  assert.ok(p.includes("UNTRUSTED DATA"));
  assert.ok(estimateTokens(p) < p.length / 2);
  assert.ok(estimateTokens("ইলিশ") >= 2);
});

test("Phase4E >12 claims: cap + beyond-cap disclosure", async () => {
  const many = Array.from({ length: 16 }, (_, i) => `দাবি নম্বর ${i} ইলিশ জাতীয় মাছ।`).join(" ");
  const r = await verifyClaims(many, SRC, async () => "[]", { recentTokens: 0 });
  assert.equal(r.claims.length, 12);
  assert.equal(r.claimsBeyondCap, 4);
  assert.ok(r.disclosure && r.disclosure.includes("4"));
});

test("Phase4E river FP examination: বড়/অঞ্চলের root cause (no guard change)", () => {
  // Examination only per MD instruction: stopword has বড় (ড়) but live
  // reply used বড় (র+় variant); অঞ্চলের is a genitive noun, not stopword.
  const result = checkRiverClaims(
    "ইলিশ প্রধানত বড় নদীতে পাওয়া যায়। চন্দ্রপুর অঞ্চলের নদী ব্যবস্থা উল্লেখ আছে।",
    [{ url: "https://example.org", title: "hilsa", content: "hilsa found in Meghna river" }],
  );
  const names = result.flags.map((f) => f.river);
  // Phase 4F fixed this FP (MD-authorized guard change); examination
  // test now asserts the corrected behaviour.
  assert.ok(!names.includes("বড়") && !names.includes("অঞ্চলের"),
    "FP fixed in Phase 4F: " + names.join(","));
});
