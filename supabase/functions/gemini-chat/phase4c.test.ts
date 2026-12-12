// Phase 4C tests (2026-12-12): bilingual evidence matching + wiring-level
// behaviour with MOCK judges only — no API call anywhere in this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  selectEvidence,
  shouldVerifySemantically,
  verifyClaims,
  type SemanticJudge,
} from "./semantic-verifier.ts";

const EN_SOURCE = [{
  url: "https://www.nature.com/articles/s41598-025-87600-9",
  title: "hilsa",
  content: "Hilsa (Tenualosa ilisha) migrates through the Meghna, Padma and Jamuna rivers. Peak spawning occurs in October and November.",
}];
const BN_SOURCE = [{
  url: "https://teachers.gov.bd/national",
  title: "জাতীয় প্রতীক",
  content: "বাংলাদেশের জাতীয় মাছ ইলিশ। ইলিশের বৈজ্ঞানিক নাম Tenualosa ilisha। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।",
}];

test("Phase4C bilingual: Bangla claim finds English evidence", () => {
  const ev = selectEvidence("ইলিশের প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।", EN_SOURCE);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].sourceIndex, 1);
});

test("Phase4C bilingual: English claim finds Bangla evidence", () => {
  const ev = selectEvidence("The national fish of Bangladesh is hilsa.", BN_SOURCE);
  assert.equal(ev.length, 1);
});

test("Phase4C bilingual: unrelated claim finds no evidence either language", () => {
  assert.equal(selectEvidence("ঢাকার আবহাওয়া আজ খুব গরম এবং আর্দ্র।", EN_SOURCE).length, 0);
  assert.equal(selectEvidence("The stock market rose sharply today.", BN_SOURCE).length, 0);
});

test("Phase4C wiring: ordinary chat gating makes no judge call", async () => {
  let calls = 0;
  const judge: SemanticJudge = async () => { calls += 1; return "[]"; };
  const gated = shouldVerifySemantically({ route: "simple", webSearchPerformed: false, qualifiedSourceCount: 0 });
  assert.equal(gated, false);
  if (gated) await verifyClaims("হ্যালো, কেমন আছো?", [], judge);
  assert.equal(calls, 0);
});

test("Phase4C wiring: single batched judge call for many claims", async () => {
  let calls = 0;
  const judge: SemanticJudge = async (prompt) => {
    calls += 1;
    const n = (prompt.match(/CLAIM \d+:/g) ?? []).length;
    return JSON.stringify(Array.from({ length: n }, (_, i) => ({
      claim_index: i, status: "UNVERIFIED",
    })));
  };
  const reply = "ইলিশের প্রজনন মৌসুম অক্টোবর। ইলিশ মেঘনা নদী দিয়ে মাইগ্রেট করে। জাতীয় মাছ ইলিশ।";
  const r = await verifyClaims(reply, [...EN_SOURCE, ...BN_SOURCE], judge);
  assert.equal(calls, 1, "exactly one batched judge call");
  assert.ok(r.claims.length >= 2);
});

test("Phase4C wiring: judge failure keeps answer claims UNVERIFIED", async () => {
  const judge: SemanticJudge = async () => { throw new Error("503 provider error"); };
  const r = await verifyClaims("ইলিশের প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।", BN_SOURCE, judge);
  assert.equal(r.verificationStatus, "unavailable");
  assert.ok(r.claims.every((c) => c.status === "UNVERIFIED"));
  assert.equal(r.overall, "UNVERIFIED");
});
