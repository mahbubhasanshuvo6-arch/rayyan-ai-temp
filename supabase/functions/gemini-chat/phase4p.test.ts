import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSearchQueries } from "./research-evidence.ts";
import { researchTrustTier } from "./chat-policy.ts";
const q="বাংলাদেশের নদী তেতুলিয়া, টেটুলিয়া ও আন্ধার মানিক সম্পর্কে তথ্য দাও। শাহাবাজপুর ও মানিক কি নদীর নাম?";
test("4P per-entity queries capped at 4, entity-specific", () => {
  const qs=buildSearchQueries(q);
  assert.ok(qs.length<=4 && qs.length>=3);
  assert.ok(qs.some(x=>/Tetulia River/.test(x)));
  assert.ok(qs.some(x=>/Shahbazpur Channel/.test(x)));
  assert.ok(qs.some(x=>/Andharmanik River/.test(x)));
  assert.ok(qs.some(x=>/Manik River/.test(x)));
  assert.equal(new Set(qs).size,qs.length);
  assert.ok(!qs.some(x=>/River Research Institute Bangladesh Ministry/.test(x)));
});
test("4P journal host Tier B, suffix alone not trusted", () => {
  assert.equal(researchTrustTier("ribarstvo.agr.hr"),"B");
  assert.equal(researchTrustTier("random-blog.com"),null);
  assert.equal(researchTrustTier("pmc.ncbi.nlm.nih.gov"),"A");
});
