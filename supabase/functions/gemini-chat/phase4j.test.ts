import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkRiverClaims, stripUnsupportedCitations } from "./research-evidence.ts";

const idx = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const src = [{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010", title:"Hilsa", content:"six hilsa sanctuaries in Padma Meghna Tetulia Andharmanik rivers"}];

test("F2 নিম্নলিখিত/টেটুলিয়া আর FP নয়", () => {
  const flags = checkRiverClaims("সংরক্ষণ এলাকাগুলি নিম্নলিখিত নদীতে অবস্থিত: পদ্মা, মেঘনা, টেটুলিয়া এবং আন্ধারমানিক নদীতে।", src).flags;
  assert.deepEqual(flags, []);
});
test("F2 অজানা নদী এখনো flagged", () => {
  const flags = checkRiverClaims("কাবুল নদীতে ইলিশ আছে।", src).flags;
  assert.ok(flags.length >= 1);
});
test("F3 fullwidth marker strip, supported অক্ষত", () => {
  assert.equal(stripUnsupportedCitations("দাবি【2】 শেষ【1】।", [2]), "দাবি শেষ【1】।");
  assert.equal(stripUnsupportedCitations("দাবি[2] শেষ[1]।", [2]), "দাবি শেষ[1]।");
});
test("F1 garbage usage জমা + deadline-aware wait", () => {
  assert.match(idx, /garbageUsage\.pt \+= candidate\.pt/);
  assert.match(idx, /Math\.max\(0, Math\.min\(3000, 45000 - elapsedMs\)\)/);
  assert.doesNotMatch(idx, /await sleep\(3000\)/);
});
