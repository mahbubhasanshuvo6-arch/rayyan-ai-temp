// Phase 3C F2-fix regression tests (2026-12-12, Preview only).
// Fixes the live L1/L2/L4 failure proven on gemini-chat v36:
//   F2 gate gap — Phase 3B made fallback search queries English, but the
//   relevance gate still compared excerpts against the raw Bangla question
//   only, so English institutional excerpts (live L4: nature.com, Tier A)
//   were rejected as irrelevant_excerpt for pure-Bangla questions.
//   Observability — the insufficient-evidence response carried only
//   rejection counts, not the queries sent or per-source reasons.
// Run:
//   node --experimental-strip-types --test supabase/functions/gemini-chat/phase3c-f2fix.test.ts
// CI: build-test-preview.yml chat-policy step (proposed lines 78-79 change).
import test from "node:test";
import assert from "node:assert/strict";
import {
  assessResearchSources,
  excerptMatchesBilingualQuery,
  excerptMatchesEnglishTerms,
} from "./chat-policy.ts";
import {
  buildResearchObservability,
  translateSearchTerms,
} from "./research-evidence.ts";

const L1 = "বাংলাদেশের জাতীয় মাছ কী?";
const L2 = "ইলিশ মাছের বৈজ্ঞানিক নাম কী?";
const L4 = "ইলিশ কোথায় থাকে, কখন প্রজনন করে, আর কোন নদী দিয়ে মাইগ্রেট করে?";

// Live L4 lead (2026-12-12): nature.com Scientific Reports, Tier A primary,
// returned by Tavily but rejected as irrelevant_excerpt on v36. URL is the
// real live URL; the excerpt is a representative fixture (the live excerpt
// text was not recorded in evidence — that gap is what observability fixes).
const NATURE_L4 = {
  url: "https://www.nature.com/articles/s41598-025-87600-9",
  title: "Hilsa migration and breeding study",
  content:
    "The hilsa (Tenualosa ilisha) migrates from marine waters into rivers " +
    "for breeding, with peak spawning during the monsoon months in the " +
    "Meghna estuary and lower Padma river system of Bangladesh.",
};

// Second independent source for L4 sufficiency: BAU journal (real fixture
// data from Phase 3A; English excerpt with distinctive terms).
const BAU_JOURNAL = {
  url: "https://fsb.bau.edu.bd/bjf/index.php/home/article/view/187",
  title: "Study of the spawning season of Hilsa, Tenualosa ilisha in Bangladesh",
  content:
    "An experiment was carried out on the reproductive biology of riverine " +
    "populations of Tenualosa ilisha in Bangladesh to identify peak breeding " +
    "season. Major spawning takes place in October-November in the Meghna " +
    "River and Tentulia River, indicating the peak spawning season for hilsa.",
};

// English fisheries.gov.bd-style excerpt for L1 (representative fixture;
// the live page body is Bangla/JS-rendered — this covers qualifier logic).
const FISHERIES_EN = {
  url: "https://fisheries.gov.bd/pages/static-pages/6922df07933eb65569e1f55c",
  title: "Department of Fisheries",
  content:
    "Hilsa is the national fish of Bangladesh and an inseparable part of " +
    "the economy and food culture of the country. The Department of " +
    "Fisheries works for hilsa production, conservation and fisher welfare.",
};

// ---------- Bilingual relevance gate: relevant English excerpt PASS ----------

test("F2fix: Bangla L4 question + relevant English excerpt passes relevance", () => {
  assert.equal(
    excerptMatchesBilingualQuery(NATURE_L4.content, L4, translateSearchTerms(L4)),
    true,
  );
});

test("F2fix: Bangla L1 question + relevant English excerpt passes (all-generic terms, full phrase)", () => {
  assert.equal(
    excerptMatchesBilingualQuery(FISHERIES_EN.content, L1, translateSearchTerms(L1)),
    true,
  );
});

test("F2fix: L4 nature.com scenario qualifies with a second independent source (sufficient)", () => {
  const a = assessResearchSources(
    [NATURE_L4, BAU_JOURNAL],
    L4,
    translateSearchTerms(L4),
  );
  assert.equal(a.qualifiedSources.length, 2);
  assert.equal(a.independentSourceCount, 2);
  assert.equal(a.sufficient, true);
  assert.deepEqual(a.rejectedReasons, []);
});

test("F2fix: without English terms the old behaviour is unchanged (nature excerpt still rejected)", () => {
  const a = assessResearchSources([NATURE_L4], L4);
  assert.equal(a.qualifiedSources.length, 0);
  assert.deepEqual(a.rejectedReasons, [
    { url: NATURE_L4.url, reason: "irrelevant_excerpt" },
  ]);
});

// ---------- Generic-word guard: irrelevant English excerpt FAIL ----------

test("F2fix: generic word alone ('fish') does not pass", () => {
  assert.equal(
    excerptMatchesEnglishTerms(
      "Fresh fish prices rose sharply in markets this week according to traders and local officials.",
      translateSearchTerms(L1),
    ),
    false,
  );
});

test("F2fix: partial generic match ('Bangladesh national cricket') does not pass", () => {
  assert.equal(
    excerptMatchesBilingualQuery(
      "The Bangladesh national cricket team won the match against a strong opponent in Dhaka yesterday evening.",
      L1,
      translateSearchTerms(L1),
    ),
    false,
  );
});

test("F2fix: 'national fish' of another country (missing Bangladesh) does not pass", () => {
  assert.equal(
    excerptMatchesBilingualQuery(
      "The national fish of Thailand is the Siamese fighting fish, a popular aquarium species kept around the world.",
      L1,
      translateSearchTerms(L1),
    ),
    false,
  );
});

test("F2fix: L2 generic trap ('scientific name of the fish') without hilsa does not pass", () => {
  assert.equal(
    excerptMatchesBilingualQuery(
      "The scientific name of the fish species was published in a journal article about taxonomy and classification.",
      L2,
      translateSearchTerms(L2),
    ),
    false,
  );
});

test("F2fix: irrelevant English excerpt on a trusted host is rejected as irrelevant_excerpt", () => {
  const cricket = {
    url: "https://www.bangladesh.gov.bd/cricket-news",
    title: "Cricket",
    content:
      "The Bangladesh national cricket team won the match against a strong " +
      "opponent in Dhaka yesterday evening, sparking celebrations among fans.",
  };
  const a = assessResearchSources([cricket], L1, translateSearchTerms(L1));
  assert.equal(a.qualifiedSources.length, 0);
  assert.deepEqual(a.rejectedReasons, [
    { url: cricket.url, reason: "irrelevant_excerpt" },
  ]);
});

test("F2fix: 'fish' inside 'fisheries' does not count as a fish match (whole-token)", () => {
  // Matched terms would be bangladesh + national only if "fisheries" does
  // not count as "fish" — partial generic match must fail.
  assert.equal(
    excerptMatchesEnglishTerms(
      "The national fisheries policy of Bangladesh was updated by the ministry earlier this year for coastal districts.",
      translateSearchTerms(L1),
    ),
    false,
  );
});

// ---------- Bangla path unchanged ----------

test("F2fix: Bangla excerpt still passes as before", () => {
  const bangla =
    "বাংলাদেশের জাতীয় মাছ ইলিশ। ইলিশ আমাদের অর্থনীতি ও খাদ্য সংস্কৃতির অবিচ্ছেদ্য অংশ। " +
    "মৎস্য অধিদপ্তর ইলিশের উৎপাদন বৃদ্ধি ও সংরক্ষণে কাজ করছে।";
  assert.equal(excerptMatchesBilingualQuery(bangla, L1, translateSearchTerms(L1)), true);
  assert.equal(excerptMatchesBilingualQuery(bangla, L1), true);
});

test("F2fix: distinctive English term alone (hilsa) passes", () => {
  assert.equal(
    excerptMatchesEnglishTerms(
      "Hilsa stocks have recovered strongly in recent years according to the latest survey of coastal waters.",
      translateSearchTerms(L4),
    ),
    true,
  );
});

// ---------- Security rules unchanged ----------

test("F2fix: relevant English excerpt on an untrusted host is still untrusted_host", () => {
  const blog = {
    url: "https://some-fish-blog.example.com/hilsa",
    title: "Hilsa",
    content: NATURE_L4.content,
  };
  const a = assessResearchSources([blog], L4, translateSearchTerms(L4));
  assert.equal(a.qualifiedSources.length, 0);
  assert.deepEqual(a.rejectedReasons, [
    { url: blog.url, reason: "untrusted_host" },
  ]);
});

test("F2fix: relevant English excerpt over HTTP without an HTTPS twin is still non_https", () => {
  const httpNature = { ...NATURE_L4, url: "http://www.nature.com/articles/s41598-025-87600-9" };
  const a = assessResearchSources([httpNature], L4, translateSearchTerms(L4));
  assert.equal(a.qualifiedSources.length, 0);
  assert.deepEqual(a.rejectedReasons, [
    { url: httpNature.url, reason: "non_https" },
  ]);
});

// ---------- Observability ----------

test("F2fix observability: queries and per-source rejection reasons are recorded", () => {
  const obs = buildResearchObservability(
    [L4, "Hilsa breeding river Tenualosa ilisha", "Hilsa breeding river Tenualosa ilisha fisheries research gov.bd DOI"],
    [
      { url: "https://www.facebook.com/btv.gov.bd/videos/1", reason: "untrusted_host" },
      { url: "https://www.nature.com/articles/s41598-025-87600-9", reason: "irrelevant_excerpt" },
    ],
  );
  assert.deepEqual(obs.search_queries, [
    L4,
    "Hilsa breeding river Tenualosa ilisha",
    "Hilsa breeding river Tenualosa ilisha fisheries research gov.bd DOI",
  ]);
  assert.deepEqual(obs.rejected_sources, [
    { url: "https://www.facebook.com/btv.gov.bd/videos/1", reason: "untrusted_host" },
    { url: "https://www.nature.com/articles/s41598-025-87600-9", reason: "irrelevant_excerpt" },
  ]);
});

test("F2fix observability: secret-shaped values are redacted, unknown reasons dropped", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart";
  const obs = buildResearchObservability(
    [`query with ${jwt} and Bearer abcdef123456 and sk-1234567890abcdef`],
    [
      { url: `https://example.gov.bd/page?token=${jwt}`, reason: "untrusted_host" },
      { url: "https://example.gov.bd/other", reason: "not_a_real_reason" },
    ],
  );
  const serialised = JSON.stringify(obs);
  assert.equal(serialised.includes(jwt), false);
  assert.equal(serialised.includes("abcdef123456"), false);
  assert.equal(serialised.includes("sk-1234567890abcdef"), false);
  assert.equal(obs.rejected_sources.length, 1);
  assert.equal(obs.rejected_sources[0].reason, "untrusted_host");
});

test("F2fix observability: empty input yields empty evidence fields", () => {
  assert.deepEqual(buildResearchObservability([], []), {
    search_queries: [],
    rejected_sources: [],
  });
});
