import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFallbackQueries,
  buildInsufficientWarning,
  claimStatusForReply,
  downgradeVerifiedText,
  extractRelevantPassage,
  passageSupportsClaim,
  sourceDisplayLabel,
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
