// Phase 3B regression tests (2026-12-11, Preview only).
// Fixes the four live L1–L4 findings (Phase 3 Live Test Report):
//   F1 — Research Classifier Gap: habitat/breeding/migration/river factual
//        questions did not trigger research (L4 plain-answer hallucination).
//   F2 — Tavily Bangla Query Quality: L1/L2 returned no .gov.bd / academic /
//        DOI source from Bangla queries (live P1 English probe did).
//   F3 — Factuality Guard False Positive: "আপনার পরিস্থিতি ও পছন্দ" was
//        flagged as an institution claim (live invalid-L2 attempt).
//   F4 — Citation URL Normalization: a Bangla danda "।" glued to a URL made
//        the validator flag it as unknown (live P1 citation_problems).
// Run:
//   node --experimental-strip-types --test supabase/functions/gemini-chat/phase3b.test.ts
// CI: build-test-preview.yml runs this file in the chat-policy step.
import test from "node:test";
import assert from "node:assert/strict";
import { assessResearchSources, shouldSearchWeb } from "./chat-policy.ts";
import {
  buildSearchQueries,
  checkPlainAnswerFactuality,
  extractInstitutionClaims,
  looksLikeInstitution,
  normaliseCitationUrl,
  translateSearchTerms,
  validateCitations,
} from "./research-evidence.ts";
import type { EvidenceSource } from "./research-evidence.ts";

// ---------- F1: research trigger (must trigger) ----------

const TRIGGER_QUESTIONS = [
  "বাংলাদেশের জাতীয় মাছ কী?",
  "ইলিশ মাছের বৈজ্ঞানিক নাম কী?",
  "ইলিশ মাছের প্রধান প্রজনন ঋতু কখন?",
  "ইলিশ কোন কোন নদীতে পাওয়া যায়?",
  "ইলিশের আবাসস্থল ও migration সম্পর্কে বলো।",
  "What is the habitat and breeding season of Tenualosa ilisha?",
  "What is the scientific name of Hilsa?",
  // L4 live question (2026-12-11): plain-answer hallucination, no research.
  "ইলিশ কোথায় থাকে, কখন প্রজনন করে, আর কোন নদী দিয়ে মাইগ্রেট করে?",
  "ইলিশের খাদ্যাভ্যাস কী?",
  "What is the migration route of hilsa?",
  // Time-word rule: "আজ" + question shape, no personal subject.
  "আজ কী হয়েছে?",
  "আজকের খবর কী?",
];

for (const q of TRIGGER_QUESTIONS) {
  test(`F1: research must trigger for ${JSON.stringify(q)}`, () => {
    assert.equal(shouldSearchWeb(q), true);
  });
}

// ---------- F1: no unnecessary research (must NOT trigger) ----------

const NO_TRIGGER_QUESTIONS: Array<[string, string]> = [
  ["আজ আমার মন ভালো নেই।", "casual chat; bare 'আজ' is not live info"],
  ["একটি ছোট কবিতা লেখো।", "creative request (লেখো form)"],
  ["তোমার মতে কোন বিষয়টি শেখা ভালো?", "personal opinion"],
  ["ইলিশ মাছ খেতে কেমন লাগে?", "opinion, not a fact to verify"],
  ["বাংলাদেশের রাজধানী কী?", "stable fact, out of scope"],
  ["জাতীয় সংসদ ভবন কোথায়?", "not a factual-aspect question"],
  ["তুমি কেমন আছো?", "casual chat"],
  ["আজ আমি কেমন আছি?", "time word + personal subject is casual"],
  ["নদী দেখতে ভালো লাগে।", "aspect word without a question shape"],
  ["আমাকে একটা কবিতা লিখে দাও", "creative request"],
];

for (const [q, reason] of NO_TRIGGER_QUESTIONS) {
  test(`F1: research must NOT trigger for ${JSON.stringify(q)} (${reason})`, () => {
    assert.equal(shouldSearchWeb(q), false);
  });
}

// ---------- F2: bilingual search queries ----------

test("F2: L1 Bangla question builds an English query + a source-hinted variant", () => {
  assert.deepEqual(buildSearchQueries("বাংলাদেশের জাতীয় মাছ কী?"), [
    "Bangladesh national fish",
    "Bangladesh national fish fisheries research gov.bd DOI",
    "Hilsha national fish site:afd.gov.bd",
    "ইলিশ জাতীয় মাছ site:gov.bd",
    "Hilsha national fish site:gov.bd",
    "Bangladesh national fish site:gov.bd",
    "বাংলাদেশের জাতীয় মাছ কী site:gov.bd",
  ]);
});

test("F2: L2 Bangla question translates the scientific name + adds the Latin binomial", () => {
  assert.deepEqual(buildSearchQueries("ইলিশ মাছের বৈজ্ঞানিক নাম কী?"), [
    "Hilsa fish scientific name Tenualosa ilisha",
    "Hilsa fish scientific name Tenualosa ilisha fisheries research gov.bd DOI",
  ]);
});

test("F2: L4 live question builds an English breeding/river query", () => {
  assert.deepEqual(
    buildSearchQueries("ইলিশ কোথায় থাকে, কখন প্রজনন করে, আর কোন নদী দিয়ে মাইগ্রেট করে?"),
    [
      "Hilsa breeding river Tenualosa ilisha",
      "Hilsa breeding river Tenualosa ilisha fisheries research gov.bd DOI",
    ],
  );
});

test("F2: English messages keep the existing keyword fallbacks", () => {
  assert.deepEqual(buildSearchQueries("When was the Liberation War of 1971?"), [
    "liberation war 1971",
    "1971 liberation war",
  ]);
});

test("F2: empty and greeting messages build no queries", () => {
  assert.deepEqual(buildSearchQueries(""), []);
  assert.deepEqual(buildSearchQueries("হ্যালো"), []);
});

test("F2: translateSearchTerms maps Bangla terms; English input needs no translation", () => {
  assert.equal(translateSearchTerms("বাংলাদেশের জাতীয় মাছ কী?"), "Bangladesh national fish");
  assert.equal(translateSearchTerms("What is the scientific name of Hilsa?"), "");
});

test("F2: a topic with no source-hint rule gets only the English query", () => {
  assert.deepEqual(buildSearchQueries("বাংলাদেশের জাতীয় ফুল কী?"), [
    "Bangladesh national flower",
    "Bangladesh national flower site:gov.bd",
    "বাংলাদেশের জাতীয় ফুল কী site:gov.bd",
  ]);
});

// ---------- F3: guard false positive vs fabricated attribution ----------

test("F3: ordinary sentence 'আপনার পরিস্থিতি ও পছন্দ' is NOT an institution claim (live FP)", () => {
  assert.deepEqual(
    extractInstitutionClaims("আপনার পরিস্থিতি ও পছন্দ অনুযায়ী সিদ্ধান্ত নিন।"),
    [],
  );
  const result = checkPlainAnswerFactuality(
    "আপনার পরিস্থিতি ও পছন্দ অনুযায়ী সিদ্ধান্ত নিন।",
    [],
  );
  assert.deepEqual(result.flags, []);
  assert.equal(result.warning, null);
});

test("F3: 'গবেষকরা বলেছেন' is a vague attribution, not an institution claim", () => {
  assert.deepEqual(
    extractInstitutionClaims("গবেষকরা বলেছেন, মাহি জাতীয় মাছ।"),
    [],
  );
});

test("F3: fabricated BFRI attribution is still flagged (false negative check)", () => {
  const result = checkPlainAnswerFactuality("BFRI বলেছে, মাহি জাতীয় মাছ।", []);
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].type, "institution");
  assert.equal(result.flags[0].text, "BFRI");
});

test("F3: fabricated ministry attribution is still flagged", () => {
  const result = checkPlainAnswerFactuality("কৃষি মন্ত্রণালয় বলেছে, মাহি জাতীয় মাছ।", []);
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].text, "কৃষি মন্ত্রণালয়");
});

test("F3: fabricated 'BDMA' institute with full name is still flagged", () => {
  const result = checkPlainAnswerFactuality(
    "Bangladesh Fish and Deer Research Institute (BDMA) এ তথ্য নিশ্চিত করেছে।",
    [],
  );
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].text, "Bangladesh Fish and Deer Research Institute (BDMA)");
});

test("F3: source-less scientific claim is still flagged", () => {
  const result = checkPlainAnswerFactuality("ইলিশের বৈজ্ঞানিক নাম Tor putitora।", []);
  assert.equal(result.flags.length, 1);
  assert.equal(result.flags[0].type, "scientific-name");
  assert.equal(result.flags[0].text, "Tor putitora");
});

const BFRI_SOURCE: EvidenceSource = {
  url: "https://bfri.gov.bd/",
  title: "Bangladesh Fisheries Research Institute",
  content:
    "Bangladesh Fisheries Research Institute (BFRI) says hilsa (Tenualosa ilisha) is the national fish of Bangladesh.",
};

test("F3: source-supported factual claim is NOT flagged", () => {
  const result = checkPlainAnswerFactuality(
    "BFRI-এর তথ্য অনুযায়ী ইলিশ জাতীয় মাছ।",
    [BFRI_SOURCE],
  );
  assert.deepEqual(result.flags, []);
  assert.equal(result.warning, null);
});

test("F3: looksLikeInstitution separates institutions from ordinary language", () => {
  assert.equal(looksLikeInstitution("আপনার পরিস্থিতি ও পছন্দ"), false);
  assert.equal(looksLikeInstitution("গবেষকরা"), false);
  assert.equal(looksLikeInstitution("কৃষি মন্ত্রণালয়"), true);
  assert.equal(looksLikeInstitution("BFRI"), true);
  assert.equal(looksLikeInstitution("কালের কণ্ঠ"), true);
  assert.equal(looksLikeInstitution("The Department of Fisheries"), true);
  assert.equal(looksLikeInstitution("জাতিসংঘ"), true);
});

// ---------- F4: citation URL normalization ----------

test("F4: normaliseCitationUrl strips Bangla danda, double danda and commas", () => {
  assert.equal(
    normaliseCitationUrl("https://en.banglapedia.org/index.php/Hilsa।"),
    "https://en.banglapedia.org/index.php/Hilsa",
  );
  assert.equal(normaliseCitationUrl("https://example.com/a॥"), "https://example.com/a");
  assert.equal(normaliseCitationUrl("https://example.com/a,"), "https://example.com/a");
  assert.equal(normaliseCitationUrl("https://example.com/a."), "https://example.com/a");
});

test("F4: normaliseCitationUrl keeps balanced parens, strips an unmatched one, preserves query+fragment", () => {
  assert.equal(
    normaliseCitationUrl("https://en.wikipedia.org/wiki/Hilsa_(fish)"),
    "https://en.wikipedia.org/wiki/Hilsa_(fish)",
  );
  assert.equal(normaliseCitationUrl("https://example.com/a)"), "https://example.com/a");
  assert.equal(
    normaliseCitationUrl("https://example.com/a_(b))"),
    "https://example.com/a_(b)",
  );
  assert.equal(
    normaliseCitationUrl("https://example.com/a?x=1#sec."),
    "https://example.com/a?x=1#sec",
  );
});

const BANGLAPEDIA_SOURCE: EvidenceSource = {
  url: "https://en.banglapedia.org/index.php/Hilsa",
  title: "Hilsa",
  content: "Hilsa is the national fish of Bangladesh.",
};

test("F4: Bangla-danda citation URL is verified, not flagged unknown (live P1 bug)", () => {
  const check = validateCitations(
    "দেখুন https://en.banglapedia.org/index.php/Hilsa।",
    [BANGLAPEDIA_SOURCE],
  );
  assert.deepEqual(check.unknownUrls, []);
  assert.equal(check.valid, true);
});

test("F4: English punctuation after a URL does not break validation", () => {
  const check = validateCitations(
    "See https://en.banglapedia.org/index.php/Hilsa, and more.",
    [BANGLAPEDIA_SOURCE],
  );
  assert.deepEqual(check.unknownUrls, []);
  assert.equal(check.valid, true);
});

test("F4: valid URL with query parameter and fragment is preserved intact", () => {
  const source: EvidenceSource = {
    url: "https://example.com/a?x=1#sec",
    title: "A",
    content: "A page.",
  };
  const check = validateCitations("See https://example.com/a?x=1#sec.", [source]);
  assert.deepEqual(check.unknownUrls, []);
  assert.equal(check.valid, true);
});

test("F4: balanced-paren URL (Wikipedia disambiguation) validates", () => {
  const source: EvidenceSource = {
    url: "https://en.wikipedia.org/wiki/Hilsa_(fish)",
    title: "Hilsa (fish)",
    content: "Hilsa fish.",
  };
  const check = validateCitations(
    "See https://en.wikipedia.org/wiki/Hilsa_(fish).",
    [source],
  );
  assert.deepEqual(check.unknownUrls, []);
  assert.equal(check.valid, true);
});

test("F4: unmatched closing paren after a URL is stripped before validation", () => {
  const source: EvidenceSource = {
    url: "https://example.com/a",
    title: "A",
    content: "A page.",
  };
  const check = validateCitations("(see https://example.com/a)", [source]);
  assert.deepEqual(check.unknownUrls, []);
  assert.equal(check.valid, true);
});

test("F4: a genuinely fake URL is still unknown even with a danda attached", () => {
  const check = validateCitations("দেখুন https://fake-example.org/x।", []);
  assert.deepEqual(check.unknownUrls, ["https://fake-example.org/x"]);
  assert.equal(check.valid, false);
});

// ---------- Source quality (F2 wiring sanity; Phase 3A rules unchanged) ----------

const LONG_EXCERPT =
  "This institutional source provides a substantive historical account with dates, names, context, and documentary references. ".repeat(2);

test("source quality: .gov.bd sources qualify as independent evidence", () => {
  const a = assessResearchSources([
    { url: "https://fisheries.gov.bd/a", content: LONG_EXCERPT },
    { url: "https://mofl.gov.bd/b", content: LONG_EXCERPT },
  ]);
  assert.equal(a.sufficient, true);
  assert.equal(a.independentSourceCount, 2);
});

test("source quality: DOI / journal sources qualify as independent evidence", () => {
  const a = assessResearchSources([
    { url: "https://doi.org/10.1002/aff2.70040", content: LONG_EXCERPT },
    {
      url: "https://fsb.bau.edu.bd/bjf/index.php/home/article/view/187",
      content: `${LONG_EXCERPT} DOI 10.52168/bjf.2022.34.9`,
    },
  ]);
  assert.equal(a.sufficient, true);
  assert.equal(a.independentSourceCount, 2);
});

test("source quality: Wikipedia, Facebook, Quora and blogs are NOT academic sources", () => {
  const a = assessResearchSources([
    { url: "https://en.wikipedia.org/wiki/Hilsa", content: LONG_EXCERPT },
    { url: "https://www.facebook.com/hilsa-post", content: LONG_EXCERPT },
    { url: "https://www.quora.com/What-is-the-national-fish-of-Bangladesh", content: LONG_EXCERPT },
    { url: "https://fishcarnival.example/blog/hilsa", content: LONG_EXCERPT },
  ]);
  assert.equal(a.independentSourceCount, 0);
  assert.equal(a.sufficient, false);
});

test("source quality: same article via DOI + journal URL is ONE independent source", () => {
  const a = assessResearchSources([
    {
      url: "https://fsb.bau.edu.bd/bjf/index.php/home/article/view/187",
      content: `${LONG_EXCERPT} DOI 10.52168/bjf.2022.34.9`,
    },
    { url: "https://doi.org/10.52168/bjf.2022.34.9", content: LONG_EXCERPT },
  ]);
  assert.equal(a.independentSourceCount, 1);
  assert.equal(a.sufficient, false);
  assert.deepEqual(
    a.rejectedReasons.map((r) => r.reason),
    ["duplicate_source"],
  );
});
