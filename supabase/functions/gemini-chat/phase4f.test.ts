// Phase 4F precision tests (mock judge; no network).
import { test } from "node:test";
import assert from "node:assert/strict";
import { truncateExcerpt, verifyClaims } from "./semantic-verifier.ts";
import { checkRiverClaims } from "./research-evidence.ts";

const SRC = [
  { content: "The hilsa (Tenualosa ilisha) is the national fish of Bangladesh. Peak breeding season is October to November in the Meghna and Padma rivers." },
  { content: "ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর। মেঘনা ও পদ্মা নদীতে ইলিশ পাওয়া যায়।" },
];
const REPLY = "ইলিশ বাংলাদেশের জাতীয় মাছ। প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর।";

test("Phase4F river FP: live v40 common words no longer flagged", () => {
  const r = checkRiverClaims(
    "প্রজনন-নার্সারি হিসেবে পরিচিত নদীগুলোর মধ্যে আন্ধারমানিক নদী উল্লেখ আছে। ব্রহ্মপুত্র, গঙ্গা সহ বহু নদীতে ইলিশ দেখা যায়, যদিও নাম উল্লিখিত নয়। অন্যান্য বৃহৎ নদীতে পাওয়া যায়।",
    [{ url: "https://pmc.ncbi.nlm.nih.gov/x", title: "hilsa", content: "The Andharmanik River sanctuary protects hilsa in Bangladesh." }],
  );
  assert.deepEqual(r.flags.map((f) => f.river), []);
});

test("Phase4F river: বড় variant and অঞ্চলের not flagged", () => {
  const r = checkRiverClaims(
    "ইলিশ প্রধানত বড় নদীতে পাওয়া যায়। চন্দ্রপুর অঞ্চলের নদী ব্যবস্থা উল্লেখ আছে।",
    [{ url: "https://example.org", title: "hilsa", content: "hilsa found in Meghna river" }],
  );
  const names = r.flags.map((f) => f.river);
  assert.ok(!names.includes("বড়") && !names.includes("অঞ্চলের"), names.join(","));
});

test("Phase4F river: dubious names still flag (recall kept)", () => {
  const r = checkRiverClaims(
    "ইলিশ সাপদা নদী ও চন্দ্রনদীতে পাওয়া যায়।",
    [{ url: "https://example.org", title: "hilsa", content: "hilsa found in Meghna and Padma rivers" }],
  );
  assert.ok(r.flags.length >= 1);
});

test("Phase4F sentence-window truncation keeps supporting sentence", () => {
  const ex = "Unrelated filler sentence about weather patterns here. " +
    "The hilsa is the national fish of Bangladesh. " +
    "More unrelated filler about shipping routes and ports. ".repeat(20);
  const t = truncateExcerpt(ex, "hilsa national fish Bangladesh", 350);
  assert.ok(t.includes("national fish of Bangladesh"));
  assert.ok(t.length <= 350);
});

test("Phase4F shrink UNSUPPORTED downgraded to UNVERIFIED", async () => {
  const judge = async () => JSON.stringify([
    { claim_index: 0, status: "UNSUPPORTED", evidence_quote: "" },
    { claim_index: 1, status: "UNSUPPORTED", evidence_quote: "" },
  ]);
  const r = await verifyClaims(REPLY, SRC, judge,
    { recentTokens: 7600, tpmBudget: 8000, maxWaitMs: 1000, sleep: async () => {} });
  assert.ok((r.budgetPlan?.shrinkSteps.length ?? 0) >= 1);
  assert.ok(r.claims.every((c) => c.status === "UNVERIFIED"));
  assert.equal(r.overall, "UNVERIFIED");
});

test("Phase4F no-shrink UNSUPPORTED stays UNSUPPORTED", async () => {
  const judge = async () => JSON.stringify([
    { claim_index: 0, status: "UNSUPPORTED", evidence_quote: "" },
    { claim_index: 1, status: "UNSUPPORTED", evidence_quote: "" },
  ]);
  const r = await verifyClaims(REPLY, SRC, judge, { recentTokens: 0 });
  assert.equal(r.budgetPlan?.shrinkSteps.length, 0);
  assert.ok(r.claims.every((c) => c.status === "UNSUPPORTED"));
});

test("Phase4F observability: pre/post shrink evidence counts", async () => {
  const judge = async () => JSON.stringify([
    { claim_index: 0, status: "SUPPORTED", evidence_quote: "ইলিশ বাংলাদেশের জাতীয় মাছ" },
    { claim_index: 1, status: "SUPPORTED", evidence_quote: "প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর" },
  ]);
  const r = await verifyClaims(REPLY, SRC, judge,
    { recentTokens: 7600, tpmBudget: 8000, maxWaitMs: 1000, sleep: async () => {} });
  for (const c of r.claims) {
    assert.ok(typeof c.evidenceSourcesPreShrink === "number");
    assert.ok(c.evidenceSources.length <= (c.evidenceSourcesPreShrink ?? 0));
  }
});

test("Phase4F fabricated quote still downgraded (fail-closed intact)", async () => {
  const judge = async () => JSON.stringify([
    { claim_index: 0, status: "SUPPORTED", evidence_quote: "this quote does not exist anywhere" },
    { claim_index: 1, status: "SUPPORTED", evidence_quote: "প্রধান প্রজনন মৌসুম অক্টোবর থেকে নভেম্বর" },
  ]);
  const r = await verifyClaims(REPLY, SRC, judge, { recentTokens: 0 });
  assert.equal(r.claims[0].status, "UNVERIFIED");
  assert.equal(r.claims[1].status, "SUPPORTED");
});
