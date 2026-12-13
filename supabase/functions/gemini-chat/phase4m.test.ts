import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRiverClaims, stripUnsupportedCitations } from "./research-evidence.ts";
const src = [{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010", title:"Hilsa", content:"sanctuaries Padma Meghna Tetulia Andharmanik"}];
test("তেতুলিয়া/অবস্থায়/যখন/অন্য FP নয়, কাবুল flagged", () => {
  assert.deepEqual(checkRiverClaims("তেতুলিয়া নদীতে অবস্থায় যখন অন্য নদী ও অন্যান্য নদীতে টেটুলিয়া।", src).flags, []);
  assert.ok(checkRiverClaims("কাবুল নদীতে।", src).flags.length >= 1);
});
test("F3 regression", () => {
  assert.equal(stripUnsupportedCitations("ক【2】খ【1】।", [2]), "কখ【1】।");
});
test("Bangla cross-variant + অবস্থা/যখনই", () => {
  const bn = [{url:"https://example.com", title:"t", content:"টেটুলিয়া নদীতে স্যানকচুয়ারি"}];
  assert.deepEqual(checkRiverClaims("তেতুলিয়া নদীতে অবস্থা যখনই।", bn).flags, []);
});
