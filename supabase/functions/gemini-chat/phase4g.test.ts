// Phase 4G precision tests (mock judge; no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitClaims, verifyClaims } from "./semantic-verifier.ts";
import { checkRiverClaims } from "./research-evidence.ts";

test("Phase4G heading lines are not claims (live v41 fixture shape)", () => {
  const reply = "**বাংলাদেশের জাতীয় মাছ**\n- ইলিশ হল বাংলাদেশের জাতীয় মাছ।\n\n**প্রজনন মৌসুম**\n- প্রধান প্রজনন মৌসুম অক্টোবর থেকে ফেব্রুয়ারি।\n\n**প্রধান নদীসমূহ**\n- মেঘনা নদীতে ইলিশ পাওয়া যায়।";
  const { claims } = splitClaims(reply);
  assert.equal(claims.length, 3);
  assert.ok(!claims.some((c) => c === "বাংলাদেশের জাতীয় মাছ"));
});

test("Phase4G bold inside a sentence is kept as claim", () => {
  const { claims } = splitClaims("ইলিশের প্রধান প্রজনন মৌসুম **অক্টোবর থেকে ফেব্রুয়ারি** পর্যন্ত থাকে।");
  assert.equal(claims.length, 1);
});

test("Phase4G heading removal frees cap slots", () => {
  const parts = [];
  for (let i = 0; i < 6; i++) parts.push(`**শিরোনাম ${i}**\n- দাবি নম্বর ${i} ইলিশ জাতীয় মাছ।`);
  const { claims, beyondCap } = splitClaims(parts.join("\n"));
  assert.equal(claims.length, 6);
  assert.equal(beyondCap, 0);
});

test("Phase4G Andharmanik alias variants match Latin evidence", () => {
  for (const spelling of ["Andharmanik", "Andhar Manik", "Andarmanik"]) {
    const r = checkRiverClaims("আন্ধারমানিক নদীতে ইলিশ সংরক্ষণ এলাকা আছে।",
      [{ url: "https://pmc.ncbi.nlm.nih.gov/x", title: "sanctuary", content: `${spelling} river sanctuary for hilsa` }]);
    assert.deepEqual(r.flags.map((f) => f.river), [], spelling);
  }
});

test("Phase4G Andharmanik without evidence still flags (honest)", () => {
  const r = checkRiverClaims("আন্ধারমানিক নদীতে ইলিশ পাওয়া যায়।",
    [{ url: "https://example.org", title: "hilsa", content: "hilsa in Meghna river" }]);
  assert.deepEqual(r.flags.map((f) => f.river), ["আন্ধারমানিক"]);
});

test("Phase4G richer excerpt default preserves evidence", async () => {
  const filler = "Unrelated background sentence about coastal geography and trade. ".repeat(8);
  const src = [{ content: filler + "The hilsa is the national fish of Bangladesh. " + filler },
    { content: "ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।" }];
  let seenPrompt = "";
  const judge = async (p: string) => { seenPrompt = p; return JSON.stringify([
    { claim_index: 0, status: "SUPPORTED", evidence_quote: "ইলিশ বাংলাদেশের জাতীয় মাছ" },
    { claim_index: 1, status: "SUPPORTED", evidence_quote: "প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর" }]); };
  const r = await verifyClaims("ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।",
    src, judge, { recentTokens: 0 });
  assert.ok(seenPrompt.includes("national fish of Bangladesh"));
  assert.equal(r.overall, "SUPPORTED_BY_SOURCES");
});

test("Phase4G shrink ladder starts at 600 before 350", async () => {
  const judge = async () => "[]";
  const r = await verifyClaims("ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।",
    [{ content: "ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর। মেঘনা ও পদ্মা নদীতে ইলিশ পাওয়া যায়।" }],
    judge, { recentTokens: 7900, tpmBudget: 8000, maxWaitMs: 1000, sleep: async () => {} });
  const steps = r.budgetPlan?.shrinkSteps ?? [];
  if (steps.length > 1) assert.equal(steps[0], "excerpt_chars_600");
  assert.ok(r.claims.every((c) => c.status === "UNVERIFIED"));
});

test("Phase4G fabricated quote still downgraded", async () => {
  const judge = async () => JSON.stringify([
    { claim_index: 0, status: "SUPPORTED", evidence_quote: "invented quote not in evidence" }]);
  const r = await verifyClaims("ইলিশ বাংলাদেশের জাতীয় মাছ।",
    [{ content: "ইলিশ বাংলাদেশের জাতীয় মাছ।" }], judge, { recentTokens: 0 });
  assert.equal(r.claims[0].status, "UNVERIFIED");
});

import { stripUnsupportedCitations } from "./research-evidence.ts";

test("Phase4G citation: unsupported [2] marker removed", () => {
  const out = stripUnsupportedCitations("ইলিশ জাতীয় মাছ [2]। মেঘনা নদী [1]।", [2]);
  assert.ok(!out.includes("[2]"));
  assert.ok(out.includes("[1]"));
});

test("Phase4G citation: unsupported [2](url) marker removed", () => {
  const out = stripUnsupportedCitations(
    "দাবি [2](https://www.nature.com/articles/x)। অন্য দাবি [1](https://example.org/a)।", [2]);
  assert.ok(!out.includes("nature.com"));
  assert.ok(out.includes("[1](https://example.org/a)"));
});

test("Phase4G citation: supported citations untouched", () => {
  const text = "প্রথম [1] দ্বিতীয় [3](https://example.org/b) তৃতীয় 【2】।";
  assert.equal(stripUnsupportedCitations(text, []), text);
  assert.equal(stripUnsupportedCitations(text, [9]), text);
});

test("Phase4G citation: [1] and [12] never affect each other", () => {
  assert.equal(stripUnsupportedCitations("ক [1] খ [12]।", [1]), "ক  খ [12]।");
  assert.equal(stripUnsupportedCitations("ক [1] খ [12]।", [12]), "ক [1] খ ।");
});

test("Phase4G citation: Bengali disclosure survives stripping", () => {
  const disclosure = "\nসতর্কতা: [2, 3] নম্বরের citation-এর দাবি সংশ্লিষ্ট উৎসের excerpt-এ সমর্থন পায়নি — সেগুলো প্রমাণ হিসেবে গণ্য করবেন না।";
  const reply = "জাতীয় মাছ ইলিশ [3]। মৌসুম অক্টোবর [2]।" + disclosure;
  const stripped = stripUnsupportedCitations(reply, [2, 3]);
  // Caller appends disclosure after stripping; even if present before,
  // the disclosure sentence itself must remain readable.
  assert.ok(stripped.includes("সতর্কতা:"));
  assert.ok(stripped.includes("প্রমাণ হিসেবে গণ্য করবেন না"));
  assert.ok(!stripped.includes("ইলিশ [3]"));
});
