import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSearchQueries, checkRiverClaims, shouldRetrySearch } from "./research-evidence.ts";
const q="বাংলাদেশের নদী তেতুলিয়া, টেটুলিয়া ও আন্ধার মানিক সম্পর্কে তথ্য দাও। শাহাবাজপুর ও মানিক কি নদীর নাম?";
test("4Q four entity queries generated", () => {
  const qs=buildSearchQueries(q);
  assert.equal(qs.length,4);
  for (const e of ["Tetulia River","Shahbazpur Channel","Andharmanik River","Manik River"]) assert.ok(qs.some(x=>x.includes(e)),e);
});
test("4Q entity coverage before early stop, cap kept", () => {
  assert.equal(shouldRetrySearch(true,2,undefined,2),true);
  assert.equal(shouldRetrySearch(true,6,undefined,1),false);
  assert.equal(shouldRetrySearch(true,3,undefined,0),false);
});
test("4Q channel/ba FP fixed", () => {
  const src=[{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC10333623",title:"PMC",content:"Shahbazpur Channel Tetulia River Meghna estuary discharge"}];
  assert.deepEqual(checkRiverClaims("শাহাবাজপুর চ্যানেল বা নদী",src).flags,[]);
});
