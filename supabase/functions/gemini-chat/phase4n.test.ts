import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRiverClaims, extractRiverMentions } from "./research-evidence.ts";

const sources = [{
  url: "https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010",
  title: "Hilsa sanctuaries",
  content: "Padma Meghna Tetulia Andharmanik rivers",
}];

test("Phase 4N: reported common-word and place-name false positives are suppressed", () => {
  const reply = "উপরের নদী ও শাহাবাজপুর নদীর প্রসঙ্গটি এখানে এসেছে।";
  assert.deepEqual(checkRiverClaims(reply, sources).flags, []);
});

test("Phase 4N: spaced আন্ধার মানিক is checked as one known river name", () => {
  assert.deepEqual(extractRiverMentions("আন্ধার মানিক নদীতে ইলিশ পাওয়া যায়।"), ["আন্ধার মানিক"]);
  assert.deepEqual(checkRiverClaims("আন্ধার মানিক নদীতে ইলিশ পাওয়া যায়।", sources).flags, []);
  assert.deepEqual(checkRiverClaims("আন্ধার মানিকের নদীতে ইলিশ পাওয়া যায়।", sources).flags, []);
});

test("Phase 4N: standalone মানিক is not globally allowlisted", () => {
  assert.deepEqual(extractRiverMentions("মানিক নদীতে ইলিশ পাওয়া যায়।"), ["মানিক"]);
  assert.ok(checkRiverClaims("মানিক নদীতে ইলিশ পাওয়া যায়।", sources).flags.length >= 1);
});

test("Phase 4N: যখন/যখনই and অবস্থায়/অবস্থা remain non-river tokens", () => {
  const reply = "যখন নদী, যখনই নদী, অবস্থায় নদী এবং অবস্থা নদী—কোনোটিই নাম নয়।";
  assert.deepEqual(checkRiverClaims(reply, sources).flags, []);
});

test("Phase 4N: known aliases stay accepted and unknown river names still fail closed", () => {
  assert.deepEqual(checkRiverClaims("তেতুলিয়া নদী ও টেটুলিয়া নদী আছে।", sources).flags, []);
  assert.ok(checkRiverClaims("কাবুল নদীতে ইলিশ আছে।", sources).flags.length >= 1);
});

test("Phase 4N: reported place name does not become a river mention", () => {
  assert.deepEqual(extractRiverMentions("শাহাবাজপুর নদীতে ইলিশ আছে।"), []);
});
