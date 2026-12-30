import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRiverClaims } from "./research-evidence.ts";
// Coldspire step-1 tests ride along here because CI lists test files
// explicitly; importing registers them without a workflow change.
import "./coldspire.test.ts";
import "./bundle.test.ts";
const src=[{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC10333623",title:"PMC",content:"Shahbazpur Channel Tetulia River Meghna estuary"}];
test("4R FP stopwords বাংলাদেশের/বরং/স্বতন্ত্র/চ্যানেল/বা/এবং", () => {
  assert.deepEqual(checkRiverClaims("বাংলাদেশের শাহবাজপুর চ্যানেল, বরং স্বতন্ত্র নদী বা শাখা এবং তেতুলিয়া নদী",src).flags,[]);
});
test("4R real unknown river still flagged", () => {
  assert.ok(checkRiverClaims("কাবুল নদী",src).flags.length>=1);
});

test("phase4s: সরাসরি not flagged, কাবুল still flagged", () => {
  const r = checkRiverClaims("এটি সরাসরি বাংলাদেশের বরং স্বতন্ত্র শাখা নদীতে পড়ে।", []);
  assert.deepEqual(r.flags.map((f) => f.river), []);
  const k = checkRiverClaims("কাবুল নদী বড়।", []);
  assert.equal(k.flags.length > 0, true);
});
test("phase4t: ধরণ/মূলত/থাকায় not flagged, কাবুল flagged", () => {
  const r = checkRiverClaims("এই ধরণ মূলত থাকায় সরাসরি বাংলাদেশের বরং স্বতন্ত্র নদীতে পড়ে।", []);
  assert.deepEqual(r.flags.map((f) => f.river), []);
  assert.equal(checkRiverClaims("কাবুল নদী বড়।", []).flags.length > 0, true);
});
test("phase4u: একই/আলাদা/সরকারী not flagged, কাবুল flagged", () => {
  const r = checkRiverClaims("একই আলাদা সরকারী ধরণ মূলত থাকায় নদীতে পড়ে।", []);
  assert.deepEqual(r.flags.map((f) => f.river), []);
  assert.equal(checkRiverClaims("কাবুল নদী বড়।", []).flags.length > 0, true);
});
test("phase4v: স্থানীয় batch not flagged, কাবুল flagged", () => {
  const r = checkRiverClaims("স্থানীয় আঞ্চলিক জাতীয় আন্তর্জাতিক দেশীয় দীর্ঘতম প্রভৃতি নামক ধরনের অনেক কিছু সকল নদীতে পড়ে।", []);
  assert.deepEqual(r.flags.map((f) => f.river), []);
  assert.equal(checkRiverClaims("কাবুল নদী বড়।", []).flags.length > 0, true);
});
test("phase4w: each of 12 stopwords individually", () => {
  for (const w of ["স্থানীয়","আঞ্চলিক","জাতীয়","আন্তর্জাতিক","দেশীয়","দীর্ঘতম","প্রভৃতি","নামক","ধরনের","অনেক","কিছু","সকল"]) {
    assert.deepEqual(checkRiverClaims(w + " নদীতে পড়ে।", []).flags.map((f) => f.river), [], w);
  }
});
test("phase4y-fp: বৃহত্তম/বৈশিষ্ট্যের/যা not flagged, কাবুল flagged", () => {
  assert.deepEqual(checkRiverClaims("বৃহত্তম বৈশিষ্ট্যের যা নদীতে পড়ে।", []).flags.map((f) => f.river), []);
  assert.equal(checkRiverClaims("কাবুল নদী বড়।", []).flags.length > 0, true);
});
test("v60 batch: ডিসেম্বর not flagged, দাহুক with source ok, কাবুল flagged", () => {
  assert.deepEqual(checkRiverClaims("ডিসেম্বর মাসে নদীতে পানি কমে।", []).flags.map((f) => f.river), []);
  assert.deepEqual(checkRiverClaims("দাহুক নদী বড়।", [{ url: "https://x.org", title: "Dahuk", content: "Dahuk river flows" }]).flags.map((f) => f.river), []);
  assert.equal(checkRiverClaims("কাবুল নদী বড়।", []).flags.length > 0, true);
});
test("mobile FP: US hatchery excerpt without Bangladesh rejected", async () => {
  const { excerptMatchesEnglishTerms } = await import("./chat-policy.ts");
  assert.equal(excerptMatchesEnglishTerms("Meet your national fish hatchery system", "Bangladesh national fish"), false);
  assert.equal(excerptMatchesEnglishTerms("Hilsa is the national fish of Bangladesh", "Bangladesh national fish"), true);
});
test("gov.bd fallback query for national fact", async () => {
  const { buildSearchQueries } = await import("./research-evidence.ts");
  const qs = buildSearchQueries("বাংলাদেশের জাতীয় মাছ কী?");
  assert.equal(qs.some((q) => q.includes("site:gov.bd")), true);
});
