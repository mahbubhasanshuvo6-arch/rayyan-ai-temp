import test from "node:test";
import assert from "node:assert/strict";
import {
  assessResearchSources,
  fallbackOutputTokens,
  parseRateLimitRetrySeconds,
  isBlockedAdultHost,
  shouldSearchWeb,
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
