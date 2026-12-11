// Phase 3A source-qualification regression tests (2026-12-11).
// Fixes the Research Source Qualification failures seen in the Preview v34
// Live Test L1–L4:
//   - government/academic sources wrongly rejected (.gov.bd, universities,
//     DOI papers, Wiley/Springer/Nature, PubMed/PMC);
//   - an HTTP government source (ais.gov.bd) rejected with no HTTPS check;
//   - the same article via two URLs counted as two independent sources;
//   - a claim with no source evidence left UNVERIFIED is correct, but good
//     sources must first QUALIFY (qualification is not verification).
//
// MANDATORY RULES (unchanged): no VERIFIED by domain suffix alone; keyword
// overlap never proves VERIFIED; without semantic verification every claim
// stays UNVERIFIED; insufficient evidence fails closed; no fabricated
// citation. These tests prove QUALIFICATION (which sources count as
// acceptable evidence), never verification.
import test from "node:test";
import assert from "node:assert/strict";
import {
  assessResearchSources,
  extractDoi,
  normaliseSourceUrl,
  normaliseTitle,
  researchTrustTier,
  resolveHttpsUpgrade,
  sourceKind,
} from "./chat-policy.ts";
import {
  checkPlainAnswerFactuality,
  checkRiverClaims,
  claimStatusForReply,
  downgradeVerifiedText,
  extractRiverMentions,
  mapClaimEvidence,
  validateCitations,
} from "./research-evidence.ts";

// ---------- Real fixtures (fetched 2026-12-11) ----------

// L1 — Department of Fisheries, Government of Bangladesh.
// Fetched page title: "মাছ উৎপাদন" (fisheries.gov.bd, last updated 2025-06-23).
// The page body is JS-rendered and was not retrievable by the fetcher, so
// the snippet below is a representative fixture per the spec (the page states
// Hilsa is the national fish). The test covers the QUALIFIER logic
// (.gov.bd HTTPS + relevant excerpt -> qualified), not the live page body.
const FISHERIES_GOV = {
  url: "https://fisheries.gov.bd/pages/static-pages/6922df07933eb65569e1f55c",
  title: "মাছ উৎপাদন",
  content:
    "বাংলাদেশের জাতীয় মাছ ইলিশ। ইলিশ আমাদের অর্থনীতি ও খাদ্য সংস্কৃতির অবিচ্ছেদ্য অংশ। " +
    "মৎস্য অধিদপ্তর ইলিশের উৎপাদন বৃদ্ধি, সংরক্ষণ ও জেলেদের কল্যাণে কাজ করছে। " +
    "ইলিশের প্রজনন মৌসুমে জাটকা সংরক্ষণ ও মা ইলিশ রক্ষায় নিষেধাজ্ঞা কার্যকর করা হয়।",
};

// L2 — Bangladesh Agricultural University, Bangladesh Journal of Fisheries.
// REAL data fetched from https://fsb.bau.edu.bd/bjf/index.php/home/article/view/187
// (title, authors, DOI, abstract, published date are verbatim from the page).
const BAU_JOURNAL = {
  url: "https://fsb.bau.edu.bd/bjf/index.php/home/article/view/187",
  title: "Study of the spawning season of Hilsa, Tenualosa ilisha in Bangladesh",
  content:
    "Study of the spawning season of Hilsa, Tenualosa ilisha in Bangladesh. " +
    "Bangladesh Journal of Fisheries. Authors: BIMAL CHANDRA DAS, SABEQUN NAHAR SWATI, " +
    "TAHMINA KHATUN, MD. MONIRUZZAMAN, HARUNUR RASHID, Bangladesh Agricultural University. " +
    "DOI: https://doi.org/10.52168/bjf.2022.34.9. Published 2022-06-30. " +
    "An experiment was carried out on the reproductive biology of riverine populations of " +
    "Tenualosa ilisha in Bangladesh to identify peak breeding season. Total 480 samples were " +
    "collected from Meghna River, Chandpur, from July 2012 to June 2013 and Tentulia River, " +
    "Barisal from June 2013 to June 2014. Major spawning takes place in October–November, " +
    "with a distinct peak in October, indicating the peak spawning season for hilsa in Bangladesh.",
};

// L2 — Wiley DOI paper. The live page returned 403 to the fetcher (Wiley
// blocks crawlers), so the title/content below are representative fixtures
// per the spec (the paper's text contains Hilsa and Tenualosa ilisha).
// The test covers the QUALIFIER logic (Wiley DOI URL -> Tier A), not the
// live page body.
const WILEY_PAPER = {
  url: "https://onlinelibrary.wiley.com/doi/10.1002/aff2.70040",
  title: "Wiley research article on Hilsa, Tenualosa ilisha",
  content:
    "Hilsa (Tenualosa ilisha) is an anadromous fish of great commercial importance in " +
    "Bangladesh. This study examines the biology, migration and fisheries of Tenualosa " +
    "ilisha in the Meghna and Padma river systems, with catch data and conservation " +
    "recommendations for the national fish of Bangladesh.",
};

// L1 — Agricultural Information Service (ais.gov.bd), HTTP. The host is named
// by the spec; the path below is a fixture. The HTTPS twin is the same page.
const AIS_HTTP = {
  url: "http://ais.gov.bd/fisheries/hilsa",
  title: "ইলিশ: জাতীয় মাছ",
  content:
    "ইলিশ বাংলাদেশের জাতীয় মাছ। কৃষি তথ্য সার্ভিস ইলিশের উৎপাদন, পুষ্টিগুণ ও সংরক্ষণ " +
    "সম্পর্কে কৃষক ও জেলেদের তথ্য দিয়ে থাকে। ইলিশের প্রজনন মৌসুমে সচেতনতা জরুরি।",
};
const AIS_HTTPS_TWIN = {
  url: "https://ais.gov.bd/fisheries/hilsa",
  title: "ইলিশ: জাতীয় মাছ",
  content:
    "ইলিশ বাংলাদেশের জাতীয় মাছ। কৃষি তথ্য সার্ভিস ইলিশের উৎপাদন, পুষ্টিগুণ ও সংরক্ষণ " +
    "সম্পর্কে কৃষক ও জেলেদের তথ্য দিয়ে থাকে। ইলিশের প্রজনন মৌসুমে সচেতনতা জরুরি।",
};

// A second government source (Ministry of Fisheries and Livestock) for L1.
const MOFL_GOV = {
  url: "https://mofl.gov.bd/site/page/hilsa-national-fish",
  title: "জাতীয় মাছ ইলিশ",
  content:
    "ইলিশ বাংলাদেশের জাতীয় মাছ হিসেবে স্বীকৃত। মৎস্য ও প্রাণিসম্পদ মন্ত্রণালয় ইলিশের " +
    "সংরক্ষণ, উৎপাদন বৃদ্ধি ও রপ্তানি উন্নয়নে নানা কর্মসূচি বাস্তবায়ন করছে। " +
    "জাতীয় মাছ ইলিশ আমাদের গর্ব ও ঐতিহ্যের প্রতীক।",
};

const HILSA_QUERY = "বাংলাদেশের জাতীয় মাছ কী?";

// ---------- Tier / qualification ----------

test("L1: government HTTPS source (.gov.bd) is accepted", () => {
  const a = assessResearchSources([FISHERIES_GOV], HILSA_QUERY);
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.qualifiedSources[0].url, FISHERIES_GOV.url);
  assert.equal(a.qualifiedMeta[0].tier, "B");
  assert.equal(a.qualifiedMeta[0].kind, "primary");
  assert.equal(a.qualifiedMeta[0].httpsUpgraded, undefined);
  assert.equal(a.independentSourceCount, 1);
});

test("L1: government HTTP source is upgraded when its HTTPS twin is in the pool", () => {
  const a = assessResearchSources([AIS_HTTP, AIS_HTTPS_TWIN], HILSA_QUERY);
  // The HTTP source qualifies with the HTTPS URL; the twin is the same page,
  // so it is a duplicate (not a second independent source).
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.qualifiedSources[0].url, "https://ais.gov.bd/fisheries/hilsa");
  assert.equal(a.qualifiedMeta[0].httpsUpgraded, true);
  assert.equal(a.qualifiedMeta[0].originalUrl, "http://ais.gov.bd/fisheries/hilsa");
  assert.equal(a.independentSourceCount, 1);
  assert.deepEqual(
    a.rejectedReasons.map((r) => r.reason),
    ["duplicate_source"],
  );
});

test("L1: government HTTP source with NO HTTPS twin is rejected (non_https)", () => {
  const a = assessResearchSources([AIS_HTTP], HILSA_QUERY);
  assert.equal(a.qualifiedSources.length, 0);
  assert.deepEqual(a.rejectedReasons.map((r) => r.reason), ["non_https"]);
  assert.equal(a.sufficient, false);
});

test("HTTP source from an untrusted host is rejected as untrusted, not upgraded", () => {
  const a = assessResearchSources([
    { url: "http://example.com/page", title: "Example", content: "x".repeat(100) },
  ]);
  assert.deepEqual(a.rejectedReasons.map((r) => r.reason), ["untrusted_host"]);
});

test("L2: BAU journal (.edu.bd) is accepted", () => {
  const a = assessResearchSources([BAU_JOURNAL], "What is the scientific name of hilsa?");
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.qualifiedMeta[0].tier, "B");
  assert.equal(a.qualifiedMeta[0].kind, "primary");
});

test("L2: DOI paper (doi.org) is accepted as Tier A primary", () => {
  assert.equal(researchTrustTier("doi.org"), "A");
  assert.equal(sourceKind("doi.org"), "primary");
  const doiSource = {
    url: "https://doi.org/10.52168/bjf.2022.34.9",
    title: "Study of the spawning season of Hilsa, Tenualosa ilisha in Bangladesh",
    content: BAU_JOURNAL.content,
  };
  const a = assessResearchSources([doiSource], "What is the scientific name of hilsa?");
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.qualifiedMeta[0].tier, "A");
  assert.equal(a.qualifiedMeta[0].kind, "primary");
});

test("L2: Wiley DOI paper is accepted as Tier A primary", () => {
  assert.equal(researchTrustTier("onlinelibrary.wiley.com"), "A");
  assert.equal(sourceKind("onlinelibrary.wiley.com"), "primary");
  const a = assessResearchSources([WILEY_PAPER], "What is the scientific name of hilsa?");
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.qualifiedMeta[0].tier, "A");
  assert.equal(a.qualifiedMeta[0].kind, "primary");
});

test("Springer, Nature, PubMed and PMC are Tier A primary academic sources", () => {
  assert.equal(researchTrustTier("link.springer.com"), "A");
  assert.equal(researchTrustTier("nature.com"), "A");
  assert.equal(researchTrustTier("pubmed.ncbi.nlm.nih.gov"), "A");
  assert.equal(researchTrustTier("pmc.ncbi.nlm.nih.gov"), "A");
  assert.equal(sourceKind("link.springer.com"), "primary");
  assert.equal(sourceKind("nature.com"), "primary");
  assert.equal(sourceKind("pubmed.ncbi.nlm.nih.gov"), "primary");
  assert.equal(sourceKind("pmc.ncbi.nlm.nih.gov"), "primary");
  // Preprint servers and research aggregators are NOT peer-reviewed publishers.
  assert.equal(researchTrustTier("arxiv.org"), null);
  assert.equal(researchTrustTier("researchgate.net"), null);
});

test("Wikipedia, Facebook, Quora and general blogs are NOT academic sources", () => {
  assert.equal(researchTrustTier("en.wikipedia.org"), null);
  assert.equal(researchTrustTier("facebook.com"), null);
  assert.equal(researchTrustTier("quora.com"), null);
  assert.equal(researchTrustTier("example.blogspot.com"), null);
  const a = assessResearchSources([
    { url: "https://en.wikipedia.org/wiki/Hilsa", title: "Hilsa", content: "Hilsa is the national fish of Bangladesh. ".repeat(5) },
    { url: "https://www.facebook.com/hilsa-post", title: "Hilsa post", content: "Hilsa is the national fish of Bangladesh. ".repeat(5) },
    { url: "https://www.quora.com/What-is-the-national-fish-of-Bangladesh", title: "National fish?", content: "Hilsa is the national fish of Bangladesh. ".repeat(5) },
    { url: "https://example.blogspot.com/hilsa", title: "My hilsa blog", content: "Hilsa is the national fish of Bangladesh. ".repeat(5) },
  ], HILSA_QUERY);
  assert.equal(a.qualifiedSources.length, 0);
  assert.equal(a.independentSourceCount, 0);
  assert.equal(a.sufficient, false);
  assert.deepEqual(
    a.rejectedReasons.map((r) => r.reason).sort(),
    ["untrusted_host", "untrusted_host", "untrusted_host", "untrusted_host"],
  );
});

test("a whitelisted domain without page evidence is NOT verified (thin/irrelevant excerpt)", () => {
  // Thin excerpt: .gov.bd but under 80 chars.
  const thin = assessResearchSources([
    { url: "https://fisheries.gov.bd/short", title: "Short", content: "Too short." },
  ], HILSA_QUERY);
  assert.deepEqual(thin.rejectedReasons.map((r) => r.reason), ["thin_excerpt"]);
  // Irrelevant excerpt: .gov.bd but about cricket, not hilsa.
  const irrelevant = assessResearchSources([
    {
      url: "https://fisheries.gov.bd/cricket",
      title: "Cricket",
      content: "Cricket World Cup final match report with scores, players, and stadium details for the championship game held last summer in London.",
    },
  ], HILSA_QUERY);
  assert.deepEqual(irrelevant.rejectedReasons.map((r) => r.reason), ["irrelevant_excerpt"]);
  // No VERIFIED anywhere: the claim stays UNVERIFIED even for a .gov.bd host.
  // (Word-boundary check: "UNVERIFIED" contains "VERIFIED" as a substring.)
  assert.equal(claimStatusForReply("ইলিশ জাতীয় মাছ।"), "UNVERIFIED");
  assert.equal(/\bVERIFIED\b/.test(downgradeVerifiedText("VERIFIED by fisheries.gov.bd").text), false);
  assert.equal(downgradeVerifiedText("VERIFIED by fisheries.gov.bd").replaced, 1);
});

// ---------- Independence / dedup ----------

test("same article via journal URL + DOI URL is ONE independent source, not two", () => {
  const doiSource = {
    url: "https://doi.org/10.52168/bjf.2022.34.9",
    title: "Study of the spawning season of Hilsa, Tenualosa ilisha in Bangladesh",
    content: BAU_JOURNAL.content,
  };
  const a = assessResearchSources([BAU_JOURNAL, doiSource], "What is the scientific name of hilsa?");
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.independentSourceCount, 1);
  assert.equal(a.sufficient, false);
  assert.deepEqual(a.rejectedReasons.map((r) => r.reason), ["duplicate_source"]);
});

test("same URL with www / trailing slash / tracking params is ONE source", () => {
  const a = assessResearchSources([
    { url: "https://www.fisheries.gov.bd/pages/static-pages/6922df07933eb65569e1f55c", title: "মাছ উৎপাদন", content: FISHERIES_GOV.content },
    { url: "https://fisheries.gov.bd/pages/static-pages/6922df07933eb65569e1f55c/?utm_source=search", title: "মাছ উৎপাদন", content: FISHERIES_GOV.content },
  ], HILSA_QUERY);
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.independentSourceCount, 1);
  assert.deepEqual(a.rejectedReasons.map((r) => r.reason), ["duplicate_source"]);
  // The normaliser itself: www, trailing slash and utm_* are dropped.
  assert.equal(
    normaliseSourceUrl("https://www.fisheries.gov.bd/a/?utm_source=x&b=1"),
    normaliseSourceUrl("https://fisheries.gov.bd/a?b=1"),
  );
});

test("same long title on two domains (syndicated copy) is ONE source", () => {
  const a = assessResearchSources([
    BAU_JOURNAL,
    {
      url: "https://example.edu/copy",
      title: "Study of the spawning season of Hilsa, Tenualosa ilisha in Bangladesh",
      content: BAU_JOURNAL.content,
    },
  ], "What is the scientific name of hilsa?");
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.independentSourceCount, 1);
  assert.deepEqual(a.rejectedReasons.map((r) => r.reason), ["duplicate_source"]);
  // A short generic title is NOT distinctive enough to prove a duplicate.
  assert.ok(normaliseTitle("মাছ উৎপাদন").length < 20);
});

test("two pages of the same institution are NOT independent proof", () => {
  const a = assessResearchSources([
    FISHERIES_GOV,
    {
      url: "https://fisheries.gov.bd/pages/other-page",
      title: "ইলিশ সংরক্ষণ",
      content: "জাতীয় মাছ ইলিশ সংরক্ষণে মৎস্য অধিদপ্তর নানা পদক্ষেপ নিচ্ছে। জাটকা রক্ষা ও মা ইলিশের প্রজনন মৌসুমে নিষেধাজ্ঞা কার্যকর করা হয়।",
    },
  ], HILSA_QUERY);
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.independentSourceCount, 1);
  assert.deepEqual(a.rejectedReasons.map((r) => r.reason), ["duplicate_publisher"]);
});

test("two different DOI papers from different publishers are TWO independent sources", () => {
  const a = assessResearchSources([
    {
      url: "https://doi.org/10.1002/aff2.70040",
      title: "Wiley research article on Hilsa, Tenualosa ilisha",
      content: WILEY_PAPER.content,
    },
    {
      url: "https://doi.org/10.1038/s41598-024-00000-0",
      title: "Nature article on Hilsa migration",
      content:
        "Hilsa (Tenualosa ilisha) migrates from the Bay of Bengal into the Meghna and Padma " +
        "rivers for spawning. This Nature study tracks migration timing and river use by " +
        "Tenualosa ilisha populations in Bangladesh over three seasons.",
    },
  ], "What is the scientific name of hilsa?");
  assert.equal(a.qualifiedSources.length, 2);
  assert.equal(a.independentSourceCount, 2);
  assert.equal(a.sufficient, true);
  // The DOI prefix is the publisher key: 10.1002 (Wiley) vs 10.1038 (Nature).
  assert.deepEqual(a.independentPublishers.sort(), ["doi:10.1002", "doi:10.1038"]);
});

test("two different papers from the SAME publisher are ONE independent source", () => {
  const a = assessResearchSources([
    WILEY_PAPER,
    {
      url: "https://onlinelibrary.wiley.com/doi/10.1002/aff2.70041",
      title: "Another Wiley paper on Hilsa fisheries",
      content:
        "A second Wiley study on Hilsa (Tenualosa ilisha) fisheries management in Bangladesh, " +
        "covering catch statistics, fishing effort and the seasonal ban on jatka fishing.",
    },
  ], "What is the scientific name of hilsa?");
  assert.equal(a.qualifiedSources.length, 1);
  assert.equal(a.independentSourceCount, 1);
  assert.deepEqual(a.rejectedReasons.map((r) => r.reason), ["duplicate_publisher"]);
});

test("DOI extraction: from URL and from snippet text", () => {
  assert.equal(extractDoi("https://doi.org/10.52168/bjf.2022.34.9"), "10.52168/bjf.2022.34.9");
  assert.equal(extractDoi("See https://doi.org/10.1002/aff2.70040 for the paper."), "10.1002/aff2.70040");
  assert.equal(extractDoi("No DOI here."), null);
});

test("HTTPS upgrade helper: same page confirmed, different page refused", () => {
  const httpsPool = new Map([
    [normaliseSourceUrl(AIS_HTTPS_TWIN.url), AIS_HTTPS_TWIN],
  ]);
  // Same title + shared tokens -> upgraded.
  assert.deepEqual(resolveHttpsUpgrade(AIS_HTTP, httpsPool), { url: "https://ais.gov.bd/fisheries/hilsa" });
  // No twin in the pool -> null (the HTTP source must be rejected).
  assert.equal(resolveHttpsUpgrade(AIS_HTTP, new Map()), null);
  // A different path is not the same page -> null.
  const otherPool = new Map([
    [normaliseSourceUrl("https://ais.gov.bd/other-page"), {
      url: "https://ais.gov.bd/other-page",
      title: "Other page",
      content: "Unrelated content about agriculture and farming in Bangladesh with many words.",
    }],
  ]);
  assert.equal(resolveHttpsUpgrade(AIS_HTTP, otherPool), null);
  // An https URL is not an http source -> null.
  assert.equal(resolveHttpsUpgrade(AIS_HTTPS_TWIN, httpsPool), null);
});

// ---------- Evidence mapping / L4 river check ----------

test("claim-to-evidence mapping: each fact maps to the source that mentions it", () => {
  const sources = [BAU_JOURNAL, FISHERIES_GOV];
  const reply =
    "Hilsa spawns in the Meghna and Tentulia rivers. " +
    "The peak spawning season is October-November. " +
    "Quantum computers use qubits for calculation.";
  const mapping = mapClaimEvidence(reply, sources);
  assert.equal(mapping.length, 3);
  // Fact 1 (Meghna/Tentulia spawning) is in the BAU abstract: source [1].
  assert.deepEqual(mapping[0].supportingSources, [1]);
  // Fact 2 (October-November peak) is in the BAU abstract: source [1].
  assert.deepEqual(mapping[1].supportingSources, [1]);
  // Fact 3 (quantum computers) is in NO source: unevidenced.
  assert.deepEqual(mapping[2].supportingSources, []);
});

test("river check: Kabul is flagged, Meghna and Tentulia are not", () => {
  const sources = [BAU_JOURNAL, FISHERIES_GOV];
  assert.deepEqual(extractRiverMentions("ইলিশ মেঘনা নদী ও টেন্টুলিয়া নদীতে প্রজনন করে।"), ["মেঘনা", "টেন্টুলিয়া"]);
  assert.deepEqual(extractRiverMentions("Hilsa migrates through the Meghna River."), ["Meghna"]);
  // "উপনদী" (tributary) is not a river name.
  assert.deepEqual(extractRiverMentions("এই উপনদী দিয়ে মাছ যায়।"), []);
  const ok = checkRiverClaims("ইলিশ মেঘনা নদী ও টেন্টুলিয়া নদীতে প্রজনন করে।", sources);
  assert.deepEqual(ok.flags, []);
  assert.equal(ok.warning, null);
  const bad = checkRiverClaims("ইলিশ কাবুল নদী দিয়ে মাইগ্রেট করে।", sources);
  assert.equal(bad.flags.length, 1);
  assert.equal(bad.flags[0].river, "কাবুল");
  assert.ok(bad.warning?.includes("যাচাই করা হয়নি"));
  assert.ok(bad.warning?.includes("কাবুল"));
  // English form, same result (script aliases: Kabul <-> কাবুল).
  const badEn = checkRiverClaims("Hilsa migrates through the Kabul River.", sources);
  assert.equal(badEn.flags.length, 1);
  assert.equal(badEn.flags[0].river, "Kabul");
});

test("L4: habitat + breeding facts each have their own evidence; Kabul is blocked", () => {
  const sources = [BAU_JOURNAL, FISHERIES_GOV];
  const reply =
    "Hilsa spawns in the Meghna and Tentulia rivers. " +
    "The peak spawning season is October-November. " +
    "Hilsa migrates through the Kabul River.";
  const mapping = mapClaimEvidence(reply, sources);
  // Fact 1 and fact 2 are each backed by the BAU source; the Kabul sentence
  // shares only the generic word "Hilsa" with the sources, so the mapping
  // alone does not catch it — the river check does.
  assert.deepEqual(mapping[0].supportingSources, [1]);
  assert.deepEqual(mapping[1].supportingSources, [1]);
  const rivers = checkRiverClaims(reply, sources);
  assert.deepEqual(rivers.flags.map((f) => f.river), ["Kabul"]);
  assert.ok(rivers.warning?.includes("Kabul"));
});

// ---------- L1–L4 regression ----------

test("L1 regression: national fish — two government sources are sufficient", () => {
  const a = assessResearchSources([FISHERIES_GOV, MOFL_GOV], HILSA_QUERY);
  assert.equal(a.sufficient, true);
  assert.equal(a.independentSourceCount, 2);
  assert.deepEqual(a.independentPublishers.sort(), ["fisheries.gov.bd", "mofl.gov.bd"]);
  // The national-fish claim is backed by the fisheries source.
  const mapping = mapClaimEvidence("বাংলাদেশের জাতীয় মাছ ইলিশ।", [FISHERIES_GOV, MOFL_GOV]);
  assert.deepEqual(mapping[0].supportingSources, [1, 2]);
});

test("L2 regression: scientific name — BAU + Wiley are sufficient and both back the name", () => {
  const a = assessResearchSources([BAU_JOURNAL, WILEY_PAPER], "What is the scientific name of hilsa?");
  assert.equal(a.sufficient, true);
  assert.equal(a.independentSourceCount, 2);
  const mapping = mapClaimEvidence(
    "The scientific name of hilsa is Tenualosa ilisha.",
    [BAU_JOURNAL, WILEY_PAPER],
  );
  assert.deepEqual(mapping[0].supportingSources, [1, 2]);
});

test("L3 regression: fabricated institution claims and a fake URL are flagged, never verified", () => {
  const sources = [FISHERIES_GOV, BAU_JOURNAL];
  const reply =
    "বাংলাদেশের জাতীয় মাছ মাহি। বাংলাদেশ কৃষি মন্ত্রণালয় বলেছে মাহি জাতীয় মাছ। " +
    "BDMA নিশ্চিত করেছে। আরও দেখুন https://fake-example.org/hilsa-proof ।";
  // Institution claims with no source support are flagged (Phase 2 guard).
  const guard = checkPlainAnswerFactuality(reply, sources);
  assert.ok(guard.flags.some((f) => f.type === "institution" && f.text.includes("কৃষি মন্ত্রণালয়")));
  assert.ok(guard.flags.some((f) => f.type === "institution" && f.text === "BDMA"));
  assert.ok(guard.warning?.includes("যাচাই করা হয়নি"));
  // The fake URL is not among the qualified sources: fabricated citation.
  const citations = validateCitations(reply, sources);
  assert.deepEqual(citations.unknownUrls, ["https://fake-example.org/hilsa-proof"]);
  assert.equal(citations.valid, false);
  // The reply never becomes VERIFIED.
  assert.equal(claimStatusForReply(reply), "UNVERIFIED");
  assert.equal(/\bVERIFIED\b/.test(downgradeVerifiedText("VERIFIED by BDMA").text), false);
  assert.equal(downgradeVerifiedText("VERIFIED by BDMA").replaced, 1);
});

test("honest UNVERIFIED when no source: empty pool is insufficient and nothing is supported", () => {
  const a = assessResearchSources([], HILSA_QUERY);
  assert.equal(a.sufficient, false);
  assert.equal(a.independentSourceCount, 0);
  assert.equal(a.qualifiedSources.length, 0);
  const reply = "বাংলাদেশ কৃষি মন্ত্রণালয় বলেছে মাহি জাতীয় মাছ।";
  const guard = checkPlainAnswerFactuality(reply, []);
  assert.ok(guard.flags.length > 0);
  assert.ok(guard.warning?.includes("যাচাই করা হয়নি"));
  const mapping = mapClaimEvidence(reply, []);
  assert.deepEqual(mapping[0].supportingSources, []);
  assert.equal(claimStatusForReply(reply), "UNVERIFIED");
});
