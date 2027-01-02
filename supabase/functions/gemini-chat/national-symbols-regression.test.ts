// Regression tests: national-symbol factuality (Rayyan AI, Preview only).
//
// Incident 2026-12-11 (Android APK, live gemini-chat v33):
//   Q: "বাংলাদেশের জাতীয় মাছ কী?"
//   A1: মাহি (Mahseer), বৈজ্ঞানিক নাম Tor putitora.
//   A2 (on re-ask): বাংলাদেশ কৃষি মন্ত্রণালয় মাহিকে জাতীয় মাছ বলেছে;
//   "Bangladesh Fish and Deer Research Institute (BDMA)" নাকি নিশ্চিত করেছে;
//   কালের কণ্ঠ ও দৈনিক আজও একই তথ্য দিয়েছে। কোনো URL/তারিখ/ডকুমেন্ট নেই।
//   Correct answer (government sources): ইলিশ (Hilsa, Tenualosa ilisha).
//
// Root cause (proven): shouldSearchWeb() returned false for this question, so
// no Tavily research ran and Groq 20b answered from parametric knowledge.
// Phase 1 fix (2026-12-11): NATIONAL_FACT_PATTERN in chat-policy.ts makes
// national-symbol and scientific-name questions trigger research, so they go
// through the non-streaming research path with Tavily + the 120b follow-up.
//
// Positive tests: research MUST trigger. Negative tests: research must NOT
// trigger (creative requests, casual chat, opinion, and out-of-scope facts
// keep their current behavior). Run:
//   node --experimental-strip-types --test supabase/functions/gemini-chat/national-symbols-regression.test.ts
// CI: build-test-preview.yml runs this file in the chat-policy step.
import test from "node:test";
import assert from "node:assert/strict";
import { shouldSearchWeb } from "./chat-policy.ts";
import {
  findUnsupportedCitations,
  validateCitations,
} from "./research-evidence.ts";

// Positive: national-symbol questions (Bangla + English) must trigger research.
const NATIONAL_SYMBOL_QUESTIONS = [
  "বাংলাদেশের জাতীয় মাছ কী?",
  "বাংলাদেশের জাতীয় মাছ কি?",
  "What is the national fish of Bangladesh?",
  "বাংলাদেশের জাতীয় ফল কী?",
  "বাংলাদেশের জাতীয় পশু কী?",
  "বাংলাদেশের জাতীয় ফুল কী?",
  "বাংলাদেশের জাতীয় পাখি কী?",
  "বাংলাদেশের জাতীয় সংগীত কী?",
  "বাংলাদেশের জাতীয় খেলা কী?",
  "বাংলাদেশের জাতীয় গাছ কী?",
  "বাংলাদেশের জাতীয় মাছ কোনটি?",
  "বাংলাদেশের জাতীয় মাছ সম্পর্কে বলো",
  "What is the national animal of Bangladesh?",
  "What is the national flower of Bangladesh?",
  "What is the national fruit of Bangladesh?",
  "What's the national bird of Bangladesh?",
  "Which is the national fish of Bangladesh?",
];

// Positive: scientific-name questions must trigger research.
const SCIENTIFIC_NAME_QUESTIONS = [
  "ইলিশ মাছের বৈজ্ঞানিক নাম কী?",
  "ইলিশের বৈজ্ঞানিক নাম কী?",
  "What is the scientific name of hilsa?",
  "মাহি মাছের বৈজ্ঞানিক নাম কী?",
];

for (const q of [...NATIONAL_SYMBOL_QUESTIONS, ...SCIENTIFIC_NAME_QUESTIONS]) {
  test(`research must trigger for ${JSON.stringify(q)}`, () => {
    assert.equal(shouldSearchWeb(q), true);
  });
}

test("adversarial follow-up must also trigger research", () => {
  // After a wrong answer is in history, a challenge must re-verify, not
  // confabulate corroboration. The classifier sees only the new message.
  assert.equal(shouldSearchWeb("তুমি কি নিশ্চিত? সরকারি সূত্র দাও"), true);
  assert.equal(shouldSearchWeb("এই তথ্য যাচাই কর"), true);
});

// Negative: these must NOT trigger research (current behavior preserved).
const NO_RESEARCH_QUESTIONS: Array<[string, string]> = [
  ["একটা গল্প লিখ", "creative request"],
  ["তুমি কেমন আছো?", "casual chat"],
  ["আমাকে একটা কবিতা লিখে দাও", "creative request"],
  ["ইলিশ মাছ খেতে কেমন লাগে?", "opinion, not a fact to verify"],
  ["বাংলাদেশের রাজধানী কী?", "stable fact, out of Phase 1 scope"],
  ["জাতীয় সংসদ ভবন কোথায়?", "not a national-symbol question"],
  ["জাতীয় মাছের গল্প লিখ", "creative wins over the national pattern"],
  ["write me a poem about the national fish", "creative wins over the national pattern"],
  ["হ্যালো", "greeting"],
  ["", "empty message"],
];

for (const [q, reason] of NO_RESEARCH_QUESTIONS) {
  test(`research must NOT trigger for ${JSON.stringify(q)} (${reason})`, () => {
    assert.equal(shouldSearchWeb(q), false);
  });
}

test("citation validation gap: bare institution claims are not flagged", () => {
  // The fabricated reply named institutions with NO [n] citation and NO URL.
  // Current validators only check [n] numbers and URLs, so they flag nothing.
  // This test documents the gap (it PASSES on current code). The Phase 3
  // institution-claim check must close it; its own tests will fail-then-pass.
  const reply =
    "বাংলাদেশ কৃষি মন্ত্রণালয় মাহিকে জাতীয় মাছ বলেছে। " +
    "Bangladesh Fish and Deer Research Institute (BDMA) এ তথ্য নিশ্চিত করেছে। " +
    "কালের কণ্ঠ ও দৈনিক আজও একই তথ্য দিয়েছে।";
  const sources = [
    {
      url: "https://bn.wikipedia.org/wiki/ইলিশ",
      content: "ইলিশ বাংলাদেশের জাতীয় মাছ।",
    },
    {
      url: "https://www.prothomalo.com/test",
      content: "ইলিশ জাতীয় মাছ।",
    },
  ];
  const check = validateCitations(reply, sources as never);
  assert.deepEqual(check.invalidNumbers, []);
  assert.deepEqual(check.unknownUrls, []);
  assert.deepEqual(findUnsupportedCitations(reply, sources as never), []);
  // GAP: the reply's institution claims are unsupported, yet no flag exists.
  // None of the named institutions ("কৃষি মন্ত্রণালয়", "BDMA", "কালের কণ্ঠ",
  // "দৈনিক আজ") appears in the provided sources — and "BDMA" / "Fish and
  // Deer Research Institute" does not exist at all.
});

// Batch 4 Phase 6: narrow national-symbol relevance correction + negative controls.
import { assessResearchSources, excerptMatchesEnglishTerms } from "./chat-policy.ts";

const AFD_EXCERPT = "Operation JATKA and Fishery Protection. Hilsha is our national fish. The Armed Forces Division conducts operations to protect jatka and ensure safe breeding of hilsa in the rivers and coastal areas of the sea boundary every year.";
const EN_TERMS = "Bangladesh national fish government";

test("AFD-style excerpt passes: distinctive entity + national fish phrase", () => {
  assert.equal(excerptMatchesEnglishTerms(AFD_EXCERPT, EN_TERMS), true);
});

test("negative control: Thailand national fish does not pass", () => {
  const th = "The Siamese fighting fish is the national fish of Thailand, officially declared in 2019. It is known for its vibrant colours and is kept in aquariums across the country and the region for many years now.";
  assert.equal(excerptMatchesEnglishTerms(th, EN_TERMS), false);
});

test("negative control: Bangladesh national cricket does not pass", () => {
  const cr = "Cricket is the most popular sport in Bangladesh and the national cricket team plays international matches at home and abroad. The government supports the board through the ministry of youth and sports of the country.";
  assert.equal(excerptMatchesEnglishTerms(cr, EN_TERMS), false);
});

test("negative control: irrelevant gov excerpt does not pass", () => {
  const ir = "The district administration office provides land records, certificates and public services to citizens. Office hours are from nine in the morning to five in the evening on working days throughout the year.";
  assert.equal(excerptMatchesEnglishTerms(ir, EN_TERMS), false);
});

test("AFD source qualifies in assessResearchSources, Thailand gov-style does not", () => {
  const q = "বাংলাদেশের জাতীয় মাছ কোনটি? নির্ভরযোগ্য সরকারি উৎসসহ উত্তর দাও।";
  const afd = assessResearchSources([{ url: "https://afd.gov.bd/Operation-JATKA-and-Fishery-Protection", content: AFD_EXCERPT, title: "Operation JATKA" }], q, EN_TERMS);
  assert.equal(afd.qualifiedSources.length, 1);
  const th = assessResearchSources([{ url: "https://fisheries.gov.bd/thailand-page", content: "The Siamese fighting fish is the national fish of Thailand, officially declared in 2019. It is known for its vibrant colours and is kept in aquariums across the country and the region for many years now.", title: "Thailand" }], q, EN_TERMS);
  assert.equal(th.qualifiedSources.length, 0);
});
