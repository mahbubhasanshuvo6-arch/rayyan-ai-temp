import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRiverClaims, stripUnsupportedCitations } from "./research-evidence.ts";
const src = [{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010", title:"Hilsa", content:"sanctuaries Padma Meghna Tetulia Andharmanik"}];
test("অন্য/অন্যান্য FP নয়, আগের fix অক্ষত, কাবুল flagged", () => {
  assert.deepEqual(checkRiverClaims("অন্য নদী ও অন্যান্য নদীতে থাকা চারটি উল্লেখিত নিম্নলিখিত টেটুলিয়া নদী।", src).flags, []);
  assert.ok(checkRiverClaims("কাবুল নদীতে।", src).flags.length >= 1);
});
test("F3 fullwidth numeric+URL", () => {
  assert.equal(stripUnsupportedCitations("ক【2】খ【2†https://bad.example】গ【1】।", [2], ["https://bad.example"]), "কখগ【1】।");
});
