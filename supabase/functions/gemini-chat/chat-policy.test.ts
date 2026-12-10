import test from "node:test";
import assert from "node:assert/strict";
import {
  assessResearchSources,
  excerptMatchesQuery,
  extractContentTokens,
  fallbackOutputTokens,
  parseRateLimitRetrySeconds,
  isBlockedAdultHost,
  researchTrustTier,
  shouldSearchWeb,
  sourceKind,
} from "./chat-policy.ts";

test("ordinary creative writing does not trigger web search", () => {
  assert.equal(shouldSearchWeb("একটা রহস্যময় গ্রামের গল্প লিখে দাও"), false);
  assert.equal(shouldSearchWeb("Write me a fictional story about Mars"), false);
  assert.equal(shouldSearchWeb("ঐতিহাসিক পটভূমিতে একটি গল্প লিখে দাও"), false);
});

test("explicit research and changing facts trigger web search", () => {
  assert.equal(shouldSearchWeb("ইন্টারনেটে খুঁজে আজকের আবহাওয়া বলো"), true);
  assert.equal(shouldSearchWeb("২০২৪ সালের নির্বাচনের ফলাফল কী ছিল?"), true);
  assert.equal(shouldSearchWeb("Who founded the company and in which year?"), true);
  assert.equal(shouldSearchWeb("১৯৭১ সালের মুক্তিযুদ্ধের প্রধান ঘটনাগুলো কী ছিল?"), true);
});

test("adult domains and subdomains are blocked without broad substring false positives", () => {
  assert.equal(isBlockedAdultHost("litesexstories.example"), true);
  assert.equal(isBlockedAdultHost("www.pornhub.com"), true);
  assert.equal(isBlockedAdultHost("my-xvideos.example"), true);
  assert.equal(isBlockedAdultHost("sussex.ac.uk"), false);
  assert.equal(isBlockedAdultHost("notpornhub.example"), false);
  assert.equal(isBlockedAdultHost("example.com"), false);
});

test("hard fallback keeps configured output budget; simple fallback stays capped", () => {
  assert.equal(fallbackOutputTokens("hard", 2048), 2048);
  assert.equal(fallbackOutputTokens("hard", 4096), 4096);
  assert.equal(fallbackOutputTokens("simple", 2048), 512);
});


test("rate-limit retry delay accepts short windows and rejects long or malformed waits", () => {
  assert.equal(parseRateLimitRetrySeconds("Please try again in 6.6s"), 7);
  assert.equal(parseRateLimitRetrySeconds("Please try again in 0m4.1s"), 5);
  assert.equal(parseRateLimitRetrySeconds("Please try again in 4m16.6s"), 0);
  assert.equal(parseRateLimitRetrySeconds("rate limit exceeded"), 0);
});

test("historical and research questions are routed to the hard-answer budget", () => {
  assert.equal(shouldSearchWeb("১৯৭১ সালের মুক্তিযুদ্ধের প্রধান ঘটনাগুলো তারিখসহ বলো।"), true);
});


const sourceText = "This institutional source provides a substantive historical account with dates, names, context, and documentary references. ".repeat(2);

test("research evidence requires two distinct trusted publisher domains with substantive excerpts", () => {
  const assessment = assessResearchSources([
    { title: "Banglapedia", url: "https://en.banglapedia.org/article", content: sourceText },
    { title: "University archive", url: "https://museum.cu.ac.bd/archive", content: sourceText },
  ]);
  assert.equal(assessment.sufficient, true);
  assert.equal(assessment.independentSourceCount, 2);
  assert.deepEqual(assessment.independentDomains.sort(), ["banglapedia.org", "cu.ac.bd"]);
});

test("multiple URLs and subdomains from one publisher count as one source", () => {
  const assessment = assessResearchSources([
    { url: "https://www.banglapedia.org/a", content: sourceText },
    { url: "https://en.banglapedia.org/b", content: sourceText },
  ]);
  assert.equal(assessment.independentSourceCount, 1);
  assert.equal(assessment.sufficient, false);
});

test("Wikipedia mirrors, general blogs, and aggregators do not count as independent evidence", () => {
  const assessment = assessResearchSources([
    { url: "https://en.wikipedia.org/wiki/Operation_Searchlight", content: sourceText },
    { url: "https://en-academic.com/dic.nsf/enwiki/947310", content: sourceText },
    { url: "https://en.dharmapedia.net/wiki/Operation_Searchlight", content: sourceText },
    { url: "https://vocal.media/history/example", content: sourceText },
  ]);
  assert.equal(assessment.independentSourceCount, 0);
  assert.equal(assessment.sufficient, false);
});

test("untrusted protocols, malformed URLs, and thin snippets are rejected", () => {
  const assessment = assessResearchSources([
    { url: "http://archives.gov/page", content: sourceText },
    { url: "https://archives.gov/short", content: "Too short." },
    { url: "not a url", content: sourceText },
    { url: "https://archives.gov/valid", content: sourceText },
  ]);
  assert.equal(assessment.independentSourceCount, 1);
  assert.equal(assessment.qualifiedSources.length, 1);
  assert.equal(assessment.sufficient, false);
});

// ---- Phase A (Balanced mode): tiers, relevance, publisher aliases ----

test("Tier A vetted domains and Tier B suffix-matched hosts are tagged differently", () => {
  assert.equal(researchTrustTier("en.banglapedia.org"), "A");
  assert.equal(researchTrustTier("archives.gov"), "A");
  assert.equal(researchTrustTier("www.nasa.gov"), "B");
  assert.equal(researchTrustTier("history.harvard.edu"), "B");
  assert.equal(researchTrustTier("en.wikipedia.org"), null);
  assert.equal(researchTrustTier("example.com"), null);

  const assessment = assessResearchSources([
    { url: "https://en.banglapedia.org/a", content: sourceText },
    { url: "https://www.nasa.gov/a", content: sourceText },
    { url: "https://history.harvard.edu/a", content: sourceText },
  ]);
  assert.equal(assessment.independentSourceCount, 3);
  assert.equal(assessment.sufficient, true);
  assert.deepEqual(
    assessment.qualifiedMeta.map((m) => `${m.domain}:${m.tier}`).sort(),
    ["banglapedia.org:A", "harvard.edu:B", "nasa.gov:B"],
  );
});

test("source kind is a heuristic label, never ground truth", () => {
  assert.equal(sourceKind("www.nasa.gov"), "primary");
  assert.equal(sourceKind("history.harvard.edu"), "primary");
  assert.equal(sourceKind("en.banglapedia.org"), "reference");
  assert.equal(sourceKind("www.britannica.com"), "reference");
  assert.equal(sourceKind("www.bbc.com"), "secondary");
});

test("same organization across two domains counts as one publisher", () => {
  const assessment = assessResearchSources([
    { url: "https://www.bbc.com/news/a", content: sourceText },
    { url: "https://www.bbc.co.uk/news/b", content: sourceText },
  ]);
  assert.equal(assessment.independentSourceCount, 1);
  assert.equal(assessment.sufficient, false);
  assert.deepEqual(assessment.independentPublishers, ["bbc"]);
});

test("different ministries under gov.bd count as independent publishers", () => {
  const assessment = assessResearchSources([
    { url: "https://mofa.gov.bd/page", content: sourceText },
    { url: "https://moedu.gov.bd/page", content: sourceText },
  ]);
  assert.equal(assessment.independentSourceCount, 2);
  assert.equal(assessment.sufficient, true);
  assert.deepEqual(assessment.independentPublishers.sort(), ["moedu.gov.bd", "mofa.gov.bd"]);
});

const banglaHistoryExcerpt =
  "১৯৭১ সালের ২৫ মার্চ অপারেশন সার্চলাইট শুরু হয়। মুক্তিযুদ্ধের প্রধান ঘটনাগুলো নিয়ে এই নিবন্ধে বিস্তারিত আলোচনা আছে, তারিখ ও নামসহ।";
const cricketExcerpt =
  "Cricket World Cup final match report with scores, players, and stadium details for the championship game held last summer in London.";

test("irrelevant excerpts are rejected when a query is given, for both tiers", () => {
  const query = "১৯৭১ সালের মুক্তিযুদ্ধের প্রধান ঘটনাগুলো তারিখসহ বলো।";
  assert.equal(excerptMatchesQuery(banglaHistoryExcerpt, query), true);
  assert.equal(excerptMatchesQuery(cricketExcerpt, query), false);

  const assessment = assessResearchSources([
    { url: "https://en.banglapedia.org/a", content: banglaHistoryExcerpt },
    { url: "https://www.nasa.gov/a", content: cricketExcerpt },
  ], query);
  assert.equal(assessment.qualifiedSources.length, 1);
  assert.equal(assessment.qualifiedSources[0].url, "https://en.banglapedia.org/a");
  assert.deepEqual(
    assessment.rejectedReasons.map((r) => r.reason),
    ["irrelevant_excerpt"],
  );
  assert.equal(assessment.sufficient, false);
});

test("relevance is skipped without a query (backward compatible)", () => {
  const assessment = assessResearchSources([
    { url: "https://www.nasa.gov/a", content: cricketExcerpt },
  ]);
  assert.equal(assessment.qualifiedSources.length, 1);
  assert.equal(assessment.sufficient, false);
});

test("rejection reasons are recorded for every rejected source", () => {
  const assessment = assessResearchSources([
    { url: "http://archives.gov/page", content: sourceText },
    { url: "https://archives.gov/short", content: "Too short." },
    { url: "not a url", content: sourceText },
    { url: "https://en.wikipedia.org/wiki/X", content: sourceText },
    { url: "https://www.banglapedia.org/a", content: sourceText },
    { url: "https://en.banglapedia.org/b", content: sourceText },
  ]);
  assert.deepEqual(
    assessment.rejectedReasons.map((r) => r.reason).sort(),
    ["duplicate_publisher", "malformed_url", "non_https", "thin_excerpt", "untrusted_host"],
  );
  assert.equal(assessment.qualifiedSources.length, 1);
});

test("content tokens drop question words and keep discriminative terms", () => {
  assert.deepEqual(
    extractContentTokens("১৯৭১ সালের মুক্তিযুদ্ধের প্রধান ঘটনাগুলো তারিখসহ বলো।"),
    ["১৯৭১", "সালের", "মুক্তিযুদ্ধের", "ঘটনাগুলো"],
  );
  assert.deepEqual(
    extractContentTokens("When was the Liberation War of 1971?"),
    ["liberation", "war", "1971"],
  );
});
