// Batch 1 AFD observability tests (2027-01-02, Preview isolated copy only).
// Mock/unit evidence only — no live Tavily, no real Judge. Covers success
// and insufficient-evidence diagnostics, AFD retrieval vs qualification,
// missing/empty results, merge/duplicate, adult filter, domain restriction,
// and response-size/privacy caps.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assessResearchSources, isBlockedAdultHost } from "./chat-policy.ts";
import {
  buildResearchObservability,
  buildSearchDiagnostics,
  mergeSearchResults,
  translateSearchTerms,
} from "./research-evidence.ts";

const Q = "বাংলাদেশের জাতীয় মাছ কোনটি? নির্ভরযোগ্য সরকারি উৎসসহ উত্তর দাও।";
const AFD_URL = "https://afd.gov.bd/Operation-JATKA-and-Fishery-Protection";
const AFD_EXCERPT =
  "Hilsha is our national fish. The Armed Forces Division coordinates Operation JATKA and fishery protection across coastal and riverine areas every breeding season to protect juvenile hilsa stocks.";
const TEACHERS = {
  url: "https://www.teachers.gov.bd/hilsa",
  title: "National fish",
  content:
    "Bangladesh national fish government information: the hilsa is the national fish of Bangladesh and government fisheries pages describe its protection in rivers.",
};

test("success-path observability: rejected reasons + diagnostics present alongside qualified sources", () => {
  const rejected = [{ url: "https://example.com/x", reason: "untrusted_host" }];
  const obs = buildResearchObservability([Q], rejected);
  assert.equal(obs.rejected_sources.length, 1);
  const diag = buildSearchDiagnostics(
    [{ query: Q, ok: true, resultUrls: [TEACHERS.url], rawResultCount: 2 }],
    rejected,
    [TEACHERS.url],
  );
  assert.equal(diag.query_execution[0].status, "executed");
  assert.equal(diag.query_execution[0].result_count, 1);
  assert.equal(diag.query_execution[0].raw_result_count, 2);
  assert.deepEqual(diag.query_execution[0].domains, { "teachers.gov.bd": 1 });
  assert.equal(diag.rejected_source_count, 1);
});

test("insufficient-evidence diagnostics: failed query recorded, no qualified AFD", () => {
  const diag = buildSearchDiagnostics(
    [{ query: "Hilsha national fish site:afd.gov.bd", ok: false, resultUrls: [], rawResultCount: 0 }],
    [],
    [],
  );
  assert.equal(diag.query_execution[0].status, "failed");
  assert.equal(diag.afd_tracking.query_executed, false);
  assert.equal(diag.afd_tracking.result_returned, false);
  assert.equal(diag.afd_tracking.qualified, false);
});

test("AFD retrieval tracking: executed AFD query + returned AFD domain detected", () => {
  const diag = buildSearchDiagnostics(
    [{ query: "Hilsha national fish site:afd.gov.bd", ok: true, resultUrls: [AFD_URL], rawResultCount: 1 }],
    [],
    [AFD_URL],
  );
  assert.equal(diag.afd_tracking.query_executed, true);
  assert.equal(diag.afd_tracking.result_returned, true);
  assert.equal(diag.afd_tracking.qualified, true);
  assert.deepEqual(diag.query_execution[0].domains, { "afd.gov.bd": 1 });
});

test("AFD qualification: entity+phrase excerpt qualifies after Phase 6; entity-less AFD page still gate-rejected and distinguishable", () => {
  const qualified = assessResearchSources([{ url: AFD_URL, title: "Operation JATKA", content: AFD_EXCERPT }], Q, translateSearchTerms(Q));
  assert.equal(qualified.qualifiedSources.length, 1);
  const afd = { url: AFD_URL, title: "Armed Forces Division", content: "The Armed Forces Division is an inter-services department of the ministry responsible for coordinating the army, navy and air force headquarters, joint exercises, disaster response and ceremonial duties throughout the year." };
  const a = assessResearchSources([afd, TEACHERS], Q, translateSearchTerms(Q));
  const afdRejection = a.rejectedReasons.find((r) => r.url === AFD_URL);
  assert.ok(afdRejection, "entity-less AFD excerpt is still rejected by gate");
  assert.equal(afdRejection.reason, "irrelevant_excerpt");
  const diag = buildSearchDiagnostics(
    [{ query: "Hilsha national fish site:afd.gov.bd", ok: true, resultUrls: [AFD_URL, TEACHERS.url], rawResultCount: 2 }],
    a.rejectedReasons,
    a.qualifiedSources.map((r) => r.url),
  );
  assert.equal(diag.afd_tracking.query_executed, true);
  assert.equal(diag.afd_tracking.result_returned, true);
  assert.equal(diag.afd_tracking.qualified, false);
  assert.deepEqual(diag.afd_tracking.rejection_reasons, ["irrelevant_excerpt"]);
});

test("missing-source: AFD query executed, AFD never returned", () => {
  const diag = buildSearchDiagnostics(
    [{ query: "Hilsha national fish site:afd.gov.bd", ok: true, resultUrls: [TEACHERS.url], rawResultCount: 1 }],
    [],
    [TEACHERS.url],
  );
  assert.equal(diag.afd_tracking.query_executed, true);
  assert.equal(diag.afd_tracking.result_returned, false);
  assert.equal(diag.afd_tracking.qualified, false);
  assert.deepEqual(diag.afd_tracking.rejection_reasons, []);
});

test("empty Tavily response: zero counts, empty domains", () => {
  const diag = buildSearchDiagnostics([{ query: Q, ok: true, resultUrls: [], rawResultCount: 0 }], [], []);
  assert.equal(diag.query_execution[0].result_count, 0);
  assert.deepEqual(diag.query_execution[0].domains, {});
  assert.equal(diag.rejected_source_count, 0);
});

test("multiple-query merge + duplicate-source: merge dedupes, diagnostics count per query", () => {
  const merged = mergeSearchResults([{ url: TEACHERS.url }], [{ url: TEACHERS.url }, { url: AFD_URL }]);
  assert.equal(merged.length, 2);
  const diag = buildSearchDiagnostics(
    [
      { query: Q, ok: true, resultUrls: [TEACHERS.url], rawResultCount: 1 },
      { query: "Hilsha national fish site:afd.gov.bd", ok: true, resultUrls: [TEACHERS.url, AFD_URL], rawResultCount: 2 },
    ],
    [{ url: TEACHERS.url, reason: "duplicate_source" }],
    [TEACHERS.url],
  );
  assert.equal(diag.query_execution.length, 2);
  assert.equal(diag.query_execution[1].domains["afd.gov.bd"], 1);
  assert.equal(diag.rejected_source_count, 1);
});

test("adult-filter regression: adult hosts stay blocked and never enter diagnostics domains via filtered urls", () => {
  assert.equal(isBlockedAdultHost("www.pornhub.com"), true);
  assert.equal(isBlockedAdultHost("afd.gov.bd"), false);
  // index.ts feeds only adult-filtered URLs into diagnostics; simulate that contract.
  const filtered = [TEACHERS.url];
  const diag = buildSearchDiagnostics([{ query: Q, ok: true, resultUrls: filtered, rawResultCount: 3 }], [], []);
  assert.equal(JSON.stringify(diag).includes("pornhub"), false);
  assert.equal(diag.query_execution[0].raw_result_count, 3);
});

test("domain restriction: only site:afd.gov.bd query counts as AFD query; lookalike hosts are not AFD", () => {
  const diag = buildSearchDiagnostics(
    [{ query: "national fish afd", ok: true, resultUrls: ["https://afd.gov.bd.evil.example/x", "https://notafd.gov.bd/x"], rawResultCount: 2 }],
    [{ url: "https://afd.gov.bd.evil.example/x", reason: "untrusted_host" }],
    ["https://afd.gov.bd.evil.example/x"],
  );
  assert.equal(diag.afd_tracking.query_executed, false);
  assert.equal(diag.afd_tracking.result_returned, false);
  assert.equal(diag.afd_tracking.qualified, false);
  assert.deepEqual(diag.afd_tracking.rejection_reasons, []);
});

test("response-size/privacy: caps, hostname-only, secret redaction, no raw content", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart";
  const many = Array.from({ length: 12 }, (_, i) => ({
    query: `q${i} ${jwt} ${"x".repeat(400)}`,
    ok: true,
    resultUrls: Array.from({ length: 20 }, (_, j) => `https://host${j}.gov.bd/path?token=${jwt}`),
    rawResultCount: 20,
  }));
  const diag = buildSearchDiagnostics(many, [{ url: `${AFD_URL}?token=${jwt}`, reason: "irrelevant_excerpt" }], []);
  assert.equal(diag.query_execution.length, 7);
  assert.ok(Object.keys(diag.query_execution[0].domains).length <= 8);
  assert.ok(diag.query_execution[0].query.length <= 300);
  const serialised = JSON.stringify(diag);
  assert.equal(serialised.includes(jwt), false);
  assert.equal(serialised.includes("/path"), false);
  assert.equal(serialised.includes("token="), false);
  assert.ok(serialised.length < 6000, `diagnostics bounded, got ${serialised.length}`);
});

test("index wiring: success, fallback and insufficient responses all carry diagnostics (source assertion)", () => {
  const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.equal((src.match(/search_diagnostics: buildSearchDiagnostics/g) ?? []).length, 3);
  assert.ok((src.match(/rejected_sources:/g) ?? []).length >= 3);
  assert.ok(src.includes("queryExecutions.push"));
});
