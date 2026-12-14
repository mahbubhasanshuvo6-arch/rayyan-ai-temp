import { test } from "node:test";
import assert from "node:assert/strict";
import { assessResearchSources } from "./chat-policy.ts";
import { buildSearchQueries, checkRiverClaims, extractRiverMentions, translateSearchTerms } from "./research-evidence.ts";
const question = "বাংলাদেশের নদী তেতুলিয়া, টেটুলিয়া ও আন্ধার মানিক সম্পর্কে তথ্য দাও। শাহাবাজপুর ও মানিক কি নদীর নাম? “যখন” শব্দটি কি নদীর নাম হিসেবে গণ্য হবে? প্রতিটি দাবির উৎসসহ যাচাই করো।";
test("Phase 4O: Bangla river names survive English query translation", () => {
  const terms = translateSearchTerms(question).toLowerCase().split(/\s+/);
  for (const term of ["bangladesh", "river", "tetulia", "andhar", "manik", "shahbazpur"]) assert.ok(terms.includes(term), "missing "+term);
  assert.ok(!terms.includes("jokhon"));
});
test("Phase 4O: fallback searches target BWDB and River Research Institute", () => {
  const queries=buildSearchQueries(question);
  assert.equal(queries.length,2);
  assert.match(queries[0],/bangladesh water development board|bwdb/i);
  assert.match(queries[1],/river research institute/i);
  for(const n of ["tetulia","andhar","manik","shahbazpur"]) assert.ok(queries.every(q=>q.toLowerCase().includes(n)),"query omitted "+n);
});
test("Phase 4O: separate BWDB and MoWR records qualify as independent relevant sources", () => {
  const sources=[
    {url:"https://en.bwdb.gov.bd/rivers-information",title:"Rivers Information",content:"The Bangladesh Water Development Board river inventory lists Andhar Manik as a perennial river in the South-West zone. This entry is part of the official river information register."},
    {url:"https://waterresources.mowr.gov.bd/knowledgebase/download/3582/",title:"River Research Institute Technical Journal",content:"The River Research Institute describes the Tetulia River as originating from the Lower Meghna north of Bhola district and continuing towards the Bay of Bengal through the coastal region."},
  ];
  const a=assessResearchSources(sources,question,translateSearchTerms(question));
  assert.equal(a.qualifiedSources.length,2); assert.equal(a.independentSourceCount,2); assert.equal(a.sufficient,true);
});
test("Phase 4O: Andhar Manik is a compound and does not verify standalone Manik", () => {
  const source=[{url:"https://en.bwdb.gov.bd/rivers-information",title:"Rivers Information",content:"Andhar Manik is listed as a perennial river in the Bangladesh Water Development Board inventory."}];
  assert.deepEqual(extractRiverMentions("আন্ধার মানিক নদী"),["আন্ধার মানিক"]);
  assert.deepEqual(checkRiverClaims("আন্ধার মানিক নদী",source).flags,[]);
  assert.deepEqual(checkRiverClaims("মানিক নদী",source).flags.map(x=>x.river),["মানিক"]);
  assert.deepEqual(checkRiverClaims("Manik River",source).flags.map(x=>x.river),["Manik"]);
});
test("Phase 4O: Tetulia spellings match complete supported source name", () => {
  const source=[{url:"https://waterresources.mowr.gov.bd/knowledgebase/download/3582/",title:"Tetulia River",content:"The Tetulia River is a Lower Meghna distributary described by the River Research Institute."}];
  assert.deepEqual(checkRiverClaims("তেতুলিয়া নদী ও টেটুলিয়া নদী",source).flags,[]);
});
test("Phase 4O: question and meta words are not extracted as river names", () => {
  assert.deepEqual(extractRiverMentions("এই উৎসে নদীর উল্লেখ নেই। “যখন” শব্দটি কি নদীর নাম হিসেবে গণ্য হবে?"),[]);
});

test("Phase 4O: Shahbazpur Channel is not accepted as a Shahbazpur River claim", () => {
  const source=[{
    url:"https://nodi.bwdb.gov.bd/RiverInfo/RiverDetailsFull?Rivers=818",
    title:"Lower Meghna River Information",
    content:"The lower Meghna has a middle flow known as Shahbazpur Channel and a western flow known as Tentulia Channel.",
  }];
  assert.deepEqual(checkRiverClaims("শাহাবাজপুর নদী",source).flags.map(x=>x.river),["শাহাবাজপুর"]);
  assert.deepEqual(checkRiverClaims("Shahbazpur is a river",source).flags.map(x=>x.river),["শাহাবাজপুর"]);
  assert.deepEqual(checkRiverClaims("শাহাবাজপুর নদী নয়; এটি একটি চ্যানেল।",source).flags,[]);
});

test("Phase 4O: both Bangla spellings distinguish Shahbazpur Channel from river", () => {
  const source=[{
    url:"https://nodi.bwdb.gov.bd/RiverInfo/RiverDetailsFull?Rivers=818",
    title:"Lower Meghna River Information",
    content:"The lower Meghna has a middle flow known as Shahbazpur Channel and a western flow known as Tentulia Channel.",
  }];
  assert.deepEqual(checkRiverClaims("শাহবাজপুর নদী",source).flags.map(x=>x.river),["শাহাবাজপুর"]);
  assert.deepEqual(checkRiverClaims("শাহবাজপুর নদী নয়; এটি একটি চ্যানেল।",source).flags,[]);
});
test("Phase 4O: an unsupported Shahbazpur River assertion remains unverified without a channel source", () => {
  assert.deepEqual(checkRiverClaims("Shahbazpur is a river",[]).flags.map(x=>x.river),["শাহাবাজপুর"]);
});
test("Phase 4O correction: Tetulia Upazila source does not verify Tetulia River", () => {
  const src=[{url:"https://example.com/iccesd.pdf",title:"ICCESD",content:"Dahuk River in Tetulia Upazila, Panchagarh district flood study"}];
  assert.deepEqual(checkRiverClaims("তেতুলিয়া নদী",src).flags.map(x=>x.river),["তেতুলিয়া"]);
});
test("Phase 4O correction: channel claim with channel source is not flagged; absence is not nonexistence", () => {
  const pmc=[{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC10333623/",title:"PMC",content:"The Shahbazpur Channel is a distributary channel of the Lower Meghna"}];
  assert.deepEqual(checkRiverClaims("শাহাবাজপুর একটি চ্যানেল।",pmc).flags,[]);
  const f=checkRiverClaims("মানিক নদী",[]).flags;
  assert.equal(f.length,1); assert.match(f[0].detail,/যাচাই করা হয়নি/);
});
