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
  assert.equal(shouldRetrySearch(true,7,undefined,1),false);
  assert.equal(shouldRetrySearch(true,3,undefined,0),false);
});
test("4Q channel/ba FP fixed", () => {
  const src=[{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC10333623",title:"PMC",content:"Shahbazpur Channel Tetulia River Meghna estuary discharge"}];
  assert.deepEqual(checkRiverClaims("শাহাবাজপুর চ্যানেল বা নদী",src).flags,[]);
});

test("mandatory AFD query is planned within actual cap 7", () => {
  const qs = buildSearchQueries("বাংলাদেশের জাতীয় মাছ কোনটি?");
  assert.ok(qs.indexOf("Hilsha national fish site:afd.gov.bd") >= 0 && qs.indexOf("Hilsha national fish site:afd.gov.bd") < 6);
  assert.equal(shouldRetrySearch(true, 6, undefined, 1), true);
  assert.equal(shouldRetrySearch(true, 7, undefined, 1), false);
});

test("actual Tavily execution simulation: cap 7 and AFD executed", () => {
  const qs = buildSearchQueries("বাংলাদেশের জাতীয় মাছ কোনটি?");
  let attempts = 1; const executed: string[] = ["initial"];
  for (let qi = 0; qi < qs.length; qi++) {
    if (!shouldRetrySearch(true, attempts, undefined, qs.length - qi)) break;
    attempts += 1; executed.push(qs[qi]);
  }
  assert.ok(executed.length <= 7);
  assert.ok(executed.includes("Hilsha national fish site:afd.gov.bd"));
});

test("AFD payload targeting in index.ts source", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.ok(src.includes('q.includes("site:afd.gov.bd") ? { include_domains: ["afd.gov.bd"] }'));
  assert.ok(src.includes('q.includes("site:gov.bd") ? { include_domains: ["gov.bd"] }'));
});
