import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkRiverClaims, stripUnsupportedCitations } from "./research-evidence.ts";
const idx = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
const src = [{url:"https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010", title:"Hilsa", content:"six hilsa sanctuaries in Padma Meghna Tetulia Andharmanik rivers"}];
test("F2 থাকা/চারটি/উল্লেখিত FP নয়, আগের fix অক্ষত", () => {
  assert.deepEqual(checkRiverClaims("স্যানকচুয়ারি থাকা নদীসমূহের মধ্যে উল্লেখিত চারটি নদী হলো পদ্মা, মেঘনা, টেটুলিয়া ও আন্ধারমানিক। নিম্নলিখিত নদীতে।", src).flags, []);
});
test("F2 unknown river এখনো flagged", () => {
  assert.ok(checkRiverClaims("কাবুল নদীতে ইলিশ আছে।", src).flags.length >= 1);
});
test("F3 fullwidth URL strip, supported অক্ষত", () => {
  assert.equal(stripUnsupportedCitations("দাবি【https://bad.example】 শেষ【https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010】।", [], ["https://bad.example"]),
    "দাবি শেষ【https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010】।");
  assert.equal(stripUnsupportedCitations("দাবি【2】[2] শেষ【1】[1]।", [2]), "দাবি শেষ【1】[1]।");
});
test("F1 fail-closed usage log, double-count নয়", () => {
  assert.match(idx, /research_followup_failclosed_usage/);
  assert.match(idx, /garbage_prompt_tokens: garbageUsage\.pt/);
});
test("F3 live format 【n†url】 strip + supported অক্ষত", async () => {
  const { validateCitations } = await import("./research-evidence.ts");
  const text = "দাবি【1†https://pmc.ncbi.nlm.nih.gov/articles/PMC6927010】 আর【2†https://bad.example/x】।";
  const check = validateCitations(text, src, 2);
  assert.ok(!check.unknownUrls.some((u) => u.includes("pmc.ncbi")));
  const out = stripUnsupportedCitations(text, [], check.unknownUrls);
  assert.ok(out.includes("pmc.ncbi")); assert.ok(!out.includes("bad.example"));
});
test("F1 fail-closed logUsage-এ garbage usage যোগ", () => {
  assert.match(idx, /result\.pt \+ garbageUsage\.pt/);
});
test("F1 double-count নয় + F3 caller gate", () => {
  assert.match(idx, /garbageUsage\.pt = candidate\.pt/);
  assert.match(idx, /unsupportedCitations\.length > 0 \|\| citationCheck\.unknownUrls\.length > 0/);
});
