import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFallbackQueries,
  buildInsufficientWarning,
  claimStatusForReply,
  countRejectionReasons,
  downgradeVerifiedText,
  extractRelevantPassage,
  extractInstitutionClaims,
  findUnsupportedCitations,
  MODEL_VISIBLE_SOURCES,
  mergeSearchResults,
  modelVisibleSources,
  passageSupportsClaim,
  shouldRetrySearch,
  sourceDisplayLabel,
  truncateText,
  validateCitations,
} from "./research-evidence.ts";

const qualified = [
  { url: "https://en.banglapedia.org/a", content: "১৯৭১ সালের ২৫ মার্চ অপারেশন সার্চলাইট শুরু হয়। মুক্তিযুদ্ধের প্রধান ঘটনাগুলো নিয়ে এই নিবন্ধে বিস্তারিত আলোচনা আছে।" },
  { url: "https://museum.cu.ac.bd/b", content: "The museum archive documents the Liberation War of 1971 with dates, photographs, and official records." },
];

test("VERIFIED verdicts are downgraded to UNVERIFIED, never kept", () => {
  const one = downgradeVerifiedText("This claim is VERIFIED by two sources.");
  assert.equal(one.replaced, 1);
  assert.equal(one.text, "This claim is UNVERIFIED by two sources.");
  // Whole-word check: "UNVERIFIED" contains "VERIFIED" as a substring, so
  // a plain includes() would be true even after a correct replacement.
  assert.equal(/\bVERIFIED\b/.test(one.text), false);

  const two = downgradeVerifiedText("VERIFIED and verified, both marked.");
  assert.equal(two.replaced, 2);

  const none = downgradeVerifiedText("Nothing is proven here.");
  assert.equal(none.replaced, 0);
  assert.equal(none.text, "Nothing is proven here.");
});

test("claim status is UNVERIFIED unless the reply itself states a conflict", () => {
  assert.equal(claimStatusForReply("The report cites two sources."), "UNVERIFIED");
  assert.equal(claimStatusForReply("VERIFIED by both sources."), "UNVERIFIED");
  assert.equal(claimStatusForReply("দুটি সূত্রে পরস্পরবিরোধী তথ্য আছে।"), "CONFLICTING");
  assert.equal(claimStatusForReply("The sources give conflicting dates."), "CONFLICTING");
});

test("citation numbers must point at qualified sources", () => {
  const ok = validateCitations("As stated [1] and [2].", qualified);
  assert.deepEqual(ok.validNumbers, [1, 2]);
  assert.deepEqual(ok.invalidNumbers, []);
  assert.equal(ok.valid, true);

  const bad = validateCitations("As stated [1] and [3].", qualified);
  assert.deepEqual(bad.invalidNumbers, [3]);
  assert.equal(bad.valid, false);

  const zero = validateCitations("As stated [0].", qualified);
  assert.deepEqual(zero.invalidNumbers, [0]);
  assert.equal(zero.valid, false);
});

test("URLs not in the qualified list are fabricated citations", () => {
  const ok = validateCitations("See https://en.banglapedia.org/a for details.", qualified);
  assert.deepEqual(ok.unknownUrls, []);
  assert.equal(ok.valid, true);

  // Trailing prose punctuation is stripped before the check.
  const punct = validateCitations("See https://en.banglapedia.org/a.", qualified);
  assert.deepEqual(punct.unknownUrls, []);
  assert.equal(punct.valid, true);

  const bad = validateCitations("See https://evil.example/x and https://en.banglapedia.org/a.", qualified);
  assert.deepEqual(bad.unknownUrls, ["https://evil.example/x"]);
  assert.equal(bad.valid, false);
});

test("passage check is a negative control only: it can fail a citation, never prove VERIFIED", () => {
  // Consistent passage: shares checkable tokens with the claim.
  assert.equal(
    passageSupportsClaim("১৯৭১ সালের ২৫ মার্চ অপারেশন সার্চলাইট শুরু হয়", qualified[0].content ?? ""),
    true,
  );
  // Unrelated passage: no shared token at all -> unsupported citation.
  assert.equal(
    passageSupportsClaim("Cricket World Cup final match report", qualified[0].content ?? ""),
    false,
  );
  // No checkable tokens -> abstain (do not flag).
  assert.equal(passageSupportsClaim("It is so.", qualified[0].content ?? ""), true);
});

test("relevant passage is cut around the first query token", () => {
  const filler = " unrelated filler text about cooking and travel.".repeat(40);
  const body = `Introduction paragraph.${filler} The Liberation War began on 25 March 1971 with Operation Searchlight, a key historical event. ${filler}`;
  const passage = extractRelevantPassage(body, "Liberation War 1971", 800);
  assert.ok(passage.includes("Liberation War"));
  assert.ok(passage.length <= 800);

  const short = extractRelevantPassage("Short text.", "Liberation War");
  assert.equal(short, "Short text.");

  const noHit = extractRelevantPassage(body, "quantum physics", 200);
  assert.equal(noHit, body.slice(0, 200).trim());
});

test("fallback queries are keyword-only, with a year-first variant when a year exists", () => {
  assert.deepEqual(
    buildFallbackQueries("১৯৭১ সালের মুক্তিযুদ্ধের প্রধান ঘটনাগুলো তারিখসহ বলো।"),
    ["১৯৭১ সালের মুক্তিযুদ্ধের ঘটনাগুলো"],
  );
  assert.deepEqual(
    buildFallbackQueries("When was the Liberation War of 1971?"),
    ["liberation war 1971", "1971 liberation war"],
  );
  assert.deepEqual(buildFallbackQueries(""), []);
  assert.deepEqual(buildFallbackQueries("হ্যালো"), []);
});

test("insufficient-evidence warning states counts, reasons, and the UNVERIFIED rule", () => {
  const warning = buildInsufficientWarning({
    query: "১৯৭১ সালের মুক্তিযুদ্ধ",
    attempts: 2,
    foundCount: 5,
    qualifiedCount: 1,
    rejectionCounts: { untrusted_host: 3, thin_excerpt: 1 },
  });
  assert.ok(warning.includes("VERIFIED হিসেবে দিচ্ছি না"));
  assert.ok(warning.includes("UNVERIFIED থাকবে"));
  assert.ok(warning.includes("5টি উৎস"));
  assert.ok(warning.includes("1টি যোগ্য"));
  assert.ok(warning.includes("অনির্ভরযোগ্য host"));
  assert.ok(warning.includes("অপর্যাপ্ত excerpt"));
});

test("Tier A and Tier B labels are always shown differently", () => {
  const a = sourceDisplayLabel("A", "primary", "2024-03-15");
  const b = sourceDisplayLabel("B", "secondary", null);
  assert.equal(a, "Tier A (যাচাইকৃত প্রাতিষ্ঠানিক) · প্রাথমিক উৎস · 2024-03-15");
  assert.ok(b.includes("Tier B"));
  assert.ok(b.includes("তারিখ অজানা"));
  assert.notEqual(a, b);
});

// ---------- Phase B regression tests ----------

test("fallback search merges batches and drops duplicate URLs", () => {
  const first = [
    { url: "https://en.banglapedia.org/a", content: "one" },
    { url: "https://museum.cu.ac.bd/b", content: "two" },
  ];
  const fresh = [
    { url: "https://museum.cu.ac.bd/b", content: "two again" },
    { url: "https://www.britannica.com/c", content: "three" },
    { url: "  https://en.banglapedia.org/a  ", content: "one again" },
  ];
  const merged = mergeSearchResults(first, fresh);
  assert.deepEqual(merged.map((r) => r.url), [
    "https://en.banglapedia.org/a",
    "https://museum.cu.ac.bd/b",
    "https://www.britannica.com/c",
  ]);
  // First occurrence wins (content not overwritten by the duplicate).
  assert.equal(merged[1].content, "two");
  assert.deepEqual(mergeSearchResults([], fresh).length, 3);
  assert.deepEqual(mergeSearchResults(first, []), first);
});

test("retry decision: also on zero results, never when sufficient or exhausted (MEDIUM-04)", () => {
  assert.equal(shouldRetrySearch(false, 1), true);
  assert.equal(shouldRetrySearch(false, 2), true);
  assert.equal(shouldRetrySearch(false, 3), false); // attempts exhausted (max 3)
  assert.equal(shouldRetrySearch(true, 1), false); // already sufficient
  assert.equal(shouldRetrySearch(false, 1, 1), false); // maxAttempts = 1
  // Zero first-search results still retries: a keyword-variant fallback is
  // the safe response to an empty first search, within the 3-search cap.
});

test("oversized responses are hard-capped by truncateText", () => {
  const huge = "x".repeat(100_000);
  assert.equal(truncateText(huge, 20000).length, 20000);
  assert.equal(truncateText("hello", 5), "hello");
  assert.equal(truncateText("hello world", 5), "hello");
  assert.equal(truncateText("", 20000), "");
  assert.equal(truncateText("hello", 0), "");
  assert.equal(truncateText("hello", -3), "");
});

test("rejection reasons are counted for the warning; unknown reasons ignored", () => {
  assert.deepEqual(
    countRejectionReasons([
      { reason: "untrusted_host" },
      { reason: "untrusted_host" },
      { reason: "thin_excerpt" },
      { reason: "not_a_reason" },
    ]),
    { untrusted_host: 2, thin_excerpt: 1 },
  );
  assert.deepEqual(countRejectionReasons([]), {});
});

test("invalid citations: empty source list, case-mismatched URL, duplicate markers", () => {
  const none = validateCitations("As stated [1].", []);
  assert.deepEqual(none.invalidNumbers, [1]);
  assert.equal(none.valid, false);

  // URLs must match exactly — a case-different URL is a different URL.
  const caseMismatch = validateCitations("See https://EN.BANGLAPEDIA.ORG/a.", qualified);
  assert.deepEqual(caseMismatch.unknownUrls, ["https://EN.BANGLAPEDIA.ORG/a"]);
  assert.equal(caseMismatch.valid, false);

  // Duplicate [1] markers are counted once.
  const dup = validateCitations("See [1] and again [1].", qualified);
  assert.deepEqual(dup.validNumbers, [1]);
  assert.deepEqual(dup.invalidNumbers, []);
});

test("conflicting evidence markers: Bangla and English variants", () => {
  assert.equal(claimStatusForReply("সূত্রগুলোর মধ্যে ভিন্ন মত আছে।"), "CONFLICTING");
  assert.equal(claimStatusForReply("এ নিয়ে দ্বিমত রয়েছে।"), "CONFLICTING");
  assert.equal(claimStatusForReply("The sources contradict each other on the date."), "CONFLICTING");
  assert.equal(claimStatusForReply("Historians disagree about the year."), "CONFLICTING");
  assert.equal(claimStatusForReply("Two sources agree on the date."), "UNVERIFIED");
  assert.equal(claimStatusForReply(""), "UNVERIFIED");
});

test("downgrade handles punctuation, multiple occurrences, and leaves UNVERIFIED alone", () => {
  const punct = downgradeVerifiedText("Claim VERIFIED. Next sentence.");
  assert.equal(punct.replaced, 1);
  assert.equal(punct.text, "Claim UNVERIFIED. Next sentence.");
  assert.equal(/\bVERIFIED\b/.test(punct.text), false);

  const already = downgradeVerifiedText("Already UNVERIFIED, nothing to do.");
  assert.equal(already.replaced, 0);
  assert.equal(already.text, "Already UNVERIFIED, nothing to do.");
});

test("missing passage: numeric tokens and stopword-only claims", () => {
  // Bangla year token present in the passage -> consistent (not proof).
  assert.equal(passageSupportsClaim("১৯৭১ সালের যুদ্ধ", qualified[0].content ?? ""), true);
  // No shared token at all -> unsupported.
  assert.equal(passageSupportsClaim("চাঁদে অবতরণের বিবরণ", qualified[0].content ?? ""), false);
  // Only stopwords -> abstain, never flag.
  assert.equal(passageSupportsClaim("কি এবং কেন", qualified[0].content ?? ""), true);
});

test("insufficient warning without rejection reasons omits that line", () => {
  const warning = buildInsufficientWarning({
    query: "test",
    attempts: 1,
    foundCount: 0,
    qualifiedCount: 0,
    rejectionCounts: {},
  });
  assert.ok(warning.includes("0টি উৎস"));
  assert.ok(!warning.includes("বাতিলের কারণ"));
});

test("citation validation accepts only the sources the model was shown (MEDIUM-02)", () => {
  const five = [1, 2, 3, 4, 5].map((n) => ({
    url: `https://example.edu/s${n}`,
    content: `Source ${n} text about the Liberation War of 1971 with enough content to qualify as an excerpt for testing purposes.`,
  }));
  assert.equal(MODEL_VISIBLE_SOURCES, 3);
  const visible = modelVisibleSources(five);
  assert.equal(visible.length, 3);
  assert.deepEqual(visible.map((s) => s.url), [
    "https://example.edu/s1",
    "https://example.edu/s2",
    "https://example.edu/s3",
  ]);
  // [3] is shown to the model: valid. [4] exists in the full list but was
  // never shown: invalid when validated against the visible window.
  assert.deepEqual(validateCitations("As stated [3].", visible).validNumbers, [3]);
  const bad = validateCitations("As stated [4].", visible);
  assert.deepEqual(bad.invalidNumbers, [4]);
  assert.equal(bad.valid, false);
});

test("unsupported citations are flagged by the negative control only (MEDIUM-03)", () => {
  const shown = [
    { url: "https://en.banglapedia.org/a", content: "১৯৭১ সালের ২৫ মার্চ অপারেশন সার্চলাইট শুরু হয়। মুক্তিযুদ্ধের প্রধান ঘটনাগুলো নিয়ে এই নিবন্ধে বিস্তারিত আলোচনা আছে।" },
    { url: "https://museum.cu.ac.bd/b", content: "The museum archive documents the Liberation War of 1971 with dates, photographs, and official records." },
  ];
  // Supported: the sentence shares checkable tokens with the shown passage.
  assert.deepEqual(
    findUnsupportedCitations("১৯৭১ সালের ২৫ মার্চ অপারেশন সার্চলাইট শুরু হয় [1]।", shown),
    [],
  );
  // Unsupported: every checkable token is absent from the shown passage.
  assert.deepEqual(
    findUnsupportedCitations("Cricket World Cup final match report [1]।", shown),
    [1],
  );
  // Thin sentence with no checkable tokens abstains — not flagged.
  assert.deepEqual(findUnsupportedCitations("It is so [1].", shown), []);
  // A number validateCitations already rejects is not re-checked here.
  assert.deepEqual(findUnsupportedCitations("As stated [3].", shown), []);
  // Mixed reply: only the unsupported citation is returned.
  assert.deepEqual(
    findUnsupportedCitations("১৯৭১ সালের ২৫ মার্চ অপারেশন সার্চলাইট শুরু হয় [1]। Cricket World Cup final match report [2]।", shown),
    [2],
  );
});


test("institution attribution cleanup strips Bangla connector prefixes without damaging real names", () => {
  const cases = [
    "তাই— কৃষি মন্ত্রণালয় জানিয়েছে যে নতুন নির্দেশনা প্রকাশিত হয়েছে।",
    "বর্ণিত, কৃষি মন্ত্রণালয় জানিয়েছে যে নতুন নির্দেশনা প্রকাশিত হয়েছে।",
    "তাই: Bangladesh Fisheries Research Institute (BFRI) reported the result.",
  ];
  for (const reply of cases) {
    const claims = extractInstitutionClaims(reply);
    assert.ok(claims.length > 0, `expected an institution claim for: ${reply}`);
    assert.ok(claims.every((claim) => !/^(তাই|বর্ণিত)[\s,，、:：—–-]*/i.test(claim.institution)));
  }

  const genuine = extractInstitutionClaims(
    "কৃষি ও প্রাণিসম্পদ মন্ত্রণালয় জানিয়েছে যে প্রতিবেদন প্রকাশিত হয়েছে।",
  );
  assert.ok(genuine.some((claim) => claim.institution.includes("কৃষি ও প্রাণিসম্পদ মন্ত্রণালয়")));
});
