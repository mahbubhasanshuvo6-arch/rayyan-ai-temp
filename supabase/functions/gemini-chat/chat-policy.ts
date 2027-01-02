// Deterministic chat policy helpers shared by the Edge Function and tests.

const EXPLICIT_RESEARCH_PATTERN = /(?:ওয়েবে খুঁজে|ইন্টারনেটে খুঁজে|সার্চ কর|সূত্র দাও|তথ্যসূত্র|যাচাই কর|ফ্যাক্ট.?চেক|গবেষণা কর|search (?:the )?web|look up|find sources|cite sources|fact.?check|research this)/i;
const SPECIFIC_FACT_PATTERN = /(?:ইতিহাস|ঐতিহাসিক|কবে|কোন সালে|কত সালে|কে (?:প্রথম|প্রতিষ্ঠা|আবিষ্কার)|কারা (?:প্রতিষ্ঠা|আবিষ্কার)|জন্মসাল|মৃত্যুসাল|ঘটনার তারিখ|নির্বাচন(?:ের)?(?: ফলাফল)?|ফলাফল|মুক্তিযুদ্ধ|chronology|historical|history|what year|which year|who (?:founded|invented|discovered|was the first)|date of|when did)/i;
const CREATIVE_PATTERN = /(?:গল্প লিখ|গল্প লেখ|একটা গল্প|ছোট গল্প|কল্পকাহিনি|কবিতা লিখ|কবিতা লেখ|ছড়া লিখ|ছড়া লেখ|উপন্যাসের অংশ|write (?:me )?(?:a |an )?(?:story|poem|fiction)|creative writing|make up a story)/i;

// Phase 3B (F1, 2026-12-11) — live-info and factual-aspect detection.
//
// (a) Live info is TWO-TIER now. Strong words (news/weather/price/update)
//     trigger on their own. Bare time words (আজ/এখন/গতকাল/...) trigger only
//     with a question/imperative shape AND no personal pronoun — previously
//     ANY "আজ" triggered research, so "আজ আমার মন ভালো নেই।" (casual chat)
//     was wrongly routed to research. "আজ কী হয়েছে?" still triggers (time
//     + question, no personal subject); "আজ আমি কেমন আছি?" does not.
// (b) Factual aspects: habitat, breeding, migration, river route, food
//     habits, taxonomy, biological facts. Two-factor, NOT bare keywords:
//     an aspect word AND a question/imperative shape must both be present,
//     so casual mentions ("নদী দেখতে ভালো লাগে") do not trigger research.
//     "খাদ্য"/"পরিবেশ" are deliberately NOT aspect words (too generic:
//     "আজ কী খাদ্য খাবো?" is a personal question, not a research topic);
//     "খাদ্যাভ্যাস" (food habits of a species) is.
const LIVE_STRONG_PATTERN = /(?:সাম্প্রতিক|সর্বশেষ|খবর|সংবাদ|লাইভ|বর্তমান|আপডেট|হালনাগাদ|আবহাওয়া|দাম|মূল্য|ঘটনা|২০২[৬৭])|\b(?:latest|current|recent|news|breaking|live|update|weather|price|202[67])\b/i;
const LIVE_TIME_PATTERN = /(?:আজ|আজকে|আজকের|এখন|এখনকার|এই মুহূর্তে|এই সপ্তাহে|এই মাসে|গতকাল|today|this week|this month)/i;
const PERSONAL_SUBJECT_PATTERN = /(?:আমি|আমার|আমাকে|আমায়|তুমি|তোমার|তোমাকে|আপনি|আপনার|আপনাকে|\b(?:i|me|my|you|your)\b)/i;
const FACTUAL_ASPECT_PATTERN = /(?:আবাসস্থল|বাসস্থান|বিস্তৃতি|বিস্তার|প্রজনন|প্রজননক্ষেত্র|বংশবৃদ্ধি|মাইগ্রেশন|নদীপথ|নদী|খাদ্যাভ্যাস|জীবনচক্র|শ্রেণিবিন্যাস|আচরণ|বাস্তুতন্ত্র|ডিম|habitat|breeding|migration|distribution|taxonomy|lifecycle|life cycle|food habits|behaviour|behavior|ecosystem|spawning)/i;
const QUESTION_SHAPE_PATTERN = /(?:\?|কী|কি(?![\u0980-\u09FF])|কখন|কোথায়|কোন|কেমন|কিভাবে|কেন|বলো|বলুন|জানাও|জানতে|দাও|সম্পর্কে|নিয়ে|\b(?:what|when|where|which|how|why|tell|explain|describe|list)\b)/i;

/** Live-info gate: strong words alone; time words need a question shape and no personal subject. */
function isLiveInfo(value: string): boolean {
  if (LIVE_STRONG_PATTERN.test(value)) return true;
  return LIVE_TIME_PATTERN.test(value) &&
    QUESTION_SHAPE_PATTERN.test(value) &&
    !PERSONAL_SUBJECT_PATTERN.test(value);
}

// Phase 1 factuality fix (2026-12-11): national-symbol and scientific-name
// questions must trigger research. Incident: "বাংলাদেশের জাতীয় মাছ কী?"
// returned false, so no Tavily search ran and Groq 20b hallucinated মাহি
// (Mahseer) as the national fish, then fabricated institutions (BDMA).
// Correct answer: ইলিশ. A false positive only costs streaming (the reply
// arrives whole instead of incrementally); a false negative is answered
// from training data with no verification.
// - Bangla symbol list: জাতীয় + মাছ/ফল/পশু/ফুল/পাখি/গাছ/বৃক্ষ/খেলা/সংগীত/
//   পোশাক/ভাষা/মুদ্রা/প্রতীক, with or without a question word.
// - Bangla general form: জাতীয় <word> কী/কি/কোনটি/কোনটা (the lookahead keeps
//   কি from matching inside কিন্তু/কীর্তি; \b does not work after Bangla).
// - Scientific name: বৈজ্ঞানিক নাম / scientific name.
// - English: national <symbol>, "what's/which is the national <word>".
const NATIONAL_FACT_PATTERN = /(?:জাতীয়\s*(?:মাছ|ফল|পশু|ফুল|পাখি|গাছ|বৃক্ষ|খেলা|সংগীত|সঙ্গীত|পোশাক|ভাষা|মুদ্রা|প্রতীক)|জাতীয়\s+\S+\s*(?:কী|কি|কোনটি|কোনটা)(?![\u0980-\u09FF])|বৈজ্ঞানিক\s+নাম|national\s+(?:fish|fruit|animal|flower|bird|tree|sport|anthem|dress|language|currency|symbol|emblem)|(?:what(?:'s| is)|which is) the national\s+\w+|scientific\s+name)/i;

/** True only when live lookup is explicitly requested or materially needed. */
export function shouldSearchWeb(message: string): boolean {
  const value = (message ?? "").trim();
  if (!value) return false;
  if (EXPLICIT_RESEARCH_PATTERN.test(value)) return true;
  if (CREATIVE_PATTERN.test(value)) return false;
  if (isLiveInfo(value) || SPECIFIC_FACT_PATTERN.test(value) || NATIONAL_FACT_PATTERN.test(value)) return true;
  // Phase 3B (F1): factual-aspect question — aspect word AND question shape.
  if (FACTUAL_ASPECT_PATTERN.test(value) && QUESTION_SHAPE_PATTERN.test(value)) return true;
  return false;
}

const ADULT_HOST_FRAGMENTS = ["litesex", "pornhub", "xvideos", "xnxx", "xhamster", "redtube", "youporn", "brazzers", "sexstories", "chotigolpo", "banglachoti", "eroticstories"];
const ADULT_EXACT_DOMAINS = ["pornhub.com", "xvideos.com", "xnxx.com", "xhamster.com", "redtube.com", "youporn.com", "brazzers.com"];

/** Host-only adult-domain filter; avoids substring matches in unrelated domains. */
export function isBlockedAdultHost(hostname: string): boolean {
  const host = (hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (ADULT_EXACT_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain))) return true;
  const labels = host.split(/[.\-]/).filter(Boolean);
  return ADULT_HOST_FRAGMENTS.some((fragment) => labels.some((label) => label === fragment || label.startsWith(fragment)));
}

/** A hard-answer fallback must not inherit the 512-token fast-answer cap. */
export function fallbackOutputTokens(route: "simple" | "hard", configuredMax: number): number {
  const safeMax = Number.isFinite(configuredMax) ? Math.max(256, Math.floor(configuredMax)) : 2048;
  return route === "hard" ? safeMax : Math.min(safeMax, 512);
}

/** Parse short provider retry windows; long waits are intentionally skipped. */
export function parseRateLimitRetrySeconds(message: string): number {
  const minute = (message ?? "").match(/try again in (\d+)m([\d.]+)s/i);
  if (minute) {
    const value = Number(minute[1]) * 60 + Number(minute[2]);
    return Number.isFinite(value) && value > 0 && value <= 10 ? Math.ceil(value) : 0;
  }
  const seconds = (message ?? "").match(/try again in ([\d.]+)s/i);
  if (!seconds) return 0;
  const value = Number(seconds[1]);
  return Number.isFinite(value) && value > 0 && value <= 10 ? Math.ceil(value) : 0;
}


// Only institutionally accountable or curated reference publishers count toward
// the independent-source threshold. General blogs, aggregators, Wikipedia
// mirrors, and user-generated platforms must not count as independent evidence.
//
// Phase A (Balanced mode, MD 2026-12-10): trust is TWO-TIER and the tiers
// are shown differently, never merged.
// - Tier A: individually vetted institutional/reference domains below.
// - Tier B: suffix-matched institutional hosts (.gov/.edu/.ac/.mil/.int)
//   that ALSO pass the excerpt relevance check. Tier B is weaker than Tier A.
// A domain suffix alone never declares a source trustworthy.
// Phase 3A (2026-12-11): recognised peer-reviewed academic publishers.
// These are individually named (like the rest of Tier A), never
// suffix-matched: a DOI or a publisher domain alone never proves a claim —
// the page evidence (excerpt length + relevance) is still required for
// qualification. arXiv/preprint servers are deliberately NOT here
// (not peer-reviewed); ResearchGate/Semantic Scholar are aggregators, not
// publishers, and are also excluded.
const ACADEMIC_PUBLISHER_DOMAINS = [
  "onlinelibrary.wiley.com", "wiley.com",
  "link.springer.com", "springer.com",
  "nature.com",
  "science.org", "sciencemag.org",
  "pubmed.ncbi.nlm.nih.gov", "pmc.ncbi.nlm.nih.gov", "ncbi.nlm.nih.gov",
  "plos.org", "journals.plos.org",
  "sciencedirect.com", "elsevier.com",
  "tandfonline.com",
  "journals.sagepub.com",
  "bmj.com", "thelancet.com",
  "frontiersin.org",
  "doi.org",
];

const TRUSTED_RESEARCH_DOMAINS = [
  "banglapedia.org", "muktijuddho.org", "armyupress.army.mil",
  "supremecourt.gov.bd", "museum.cu.ac.bd", "britannica.com",
  "jstor.org", "loc.gov", "archives.gov", "un.org", "unesco.org",
  "icj-cij.org", "oxfordreference.com", "cambridge.org",
  // BBC runs two domains for the same organization (alias group "bbc");
  // a public-service broadcaster with editorial accountability.
  "bbc.com", "bbc.co.uk",
];
const TWO_LEVEL_PUBLIC_SUFFIXES = new Set([
  "ac.bd", "edu.bd", "gov.bd", "org.bd", "com.bd",
  "ac.uk", "co.uk", "edu.au", "gov.au", "com.au", "org.uk", "gov.uk",
  "ac.in", "edu.in", "gov.in", "co.in",
]);

function researchRegistrableDomain(hostname: string): string {
  const labels = hostname.toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (labels.length < 2) return hostname.toLowerCase();
  const suffix2 = labels.slice(-2).join(".");
  return labels.length >= 3 && TWO_LEVEL_PUBLIC_SUFFIXES.has(suffix2)
    ? labels.slice(-3).join(".")
    : suffix2;
}

/** Tier A = vetted domain; Tier B = suffix-matched only; null = untrusted. */
export function researchTrustTier(hostname: string): "A" | "B" | null {
  const host = (hostname ?? "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!host) return null;
  if (TRUSTED_RESEARCH_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain))) return "A";
  if (ACADEMIC_PUBLISHER_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain))) return "A";
  // Phase 4P Balanced Trust: named university-journal hosts are Tier B
  // candidates only — excerpt relevance + judge verification still required.
  if (["ribarstvo.agr.hr"].some((d) => host === d || host.endsWith("." + d))) return "B";
  if (/\.gov(?:\.[a-z]{2})?$/.test(host)) return "B";
  if (/\.edu(?:\.[a-z]{2})?$/.test(host)) return "B";
  if (/\.ac\.[a-z]{2,}$/.test(host)) return "B";
  if (/\.mil$/.test(host) || /\.int$/.test(host)) return "B";
  return null;
}

/**
 * Heuristic source kind by host ("আনুমানিক শ্রেণি", not ground truth).
 * - primary: official government / international-body / peer-reviewed research hosts.
 * - reference: encyclopedia / reference works (secondary-tertiary, never primary).
 * - secondary: everything else that qualifies.
 */
export function sourceKind(hostname: string): "primary" | "secondary" | "reference" {
  const host = (hostname ?? "").toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (["britannica.com", "banglapedia.org", "oxfordreference.com"].some((d) => host === d || host.endsWith("." + d))) return "reference";
  if (/\.gov(?:\.[a-z]{2})?$/.test(host)) return "primary";
  if (/\.mil$/.test(host)) return "primary";
  if (["un.org", "unesco.org", "icj-cij.org", "jstor.org"].some((d) => host === d || host.endsWith("." + d))) return "primary";
  if (/\.edu(?:\.[a-z]{2})?$/.test(host)) return "primary";
  if (/\.ac\.[a-z]{2,}$/.test(host)) return "primary";
  // Phase 3A: peer-reviewed academic publishers are primary sources.
  if (ACADEMIC_PUBLISHER_DOMAINS.some((d) => host === d || host.endsWith("." + d))) return "primary";
  return "secondary";
}

// Same organization operating two different domains. Only add a group with
// evidence the same organization runs both domains. Different ministries
// under gov.bd (x.gov.bd vs y.gov.bd) are DIFFERENT publishers and are
// never aliased; un.org vs unesco.org are different bodies and are never aliased.
const PUBLISHER_ALIASES: Record<string, string> = {
  "bbc.com": "bbc",
  "bbc.co.uk": "bbc",
};

function canonicalPublisherGroup(domain: string): string {
  return PUBLISHER_ALIASES[domain] ?? domain;
}

// Question/function words dropped before relevance matching (Bangla + English).
// Generic words are dropped on purpose: the discriminative tokens are what
// decide whether an excerpt is about the asked topic.
const CONTENT_STOPWORDS = new Set([
  "কী", "কবে", "কোন", "কত", "কে", "কারা", "কেন", "কিভাবে", "কখন", "যখন", "যখনই", "কোথায়", "কার", "কাদের",
  "বলো", "বলুন", "দাও", "দিন", "লিখো", "সম্পর্কে", "শব্দটি", "শব্দের", "নাম", "নামের", "উল্লেখ", "গণ্য", "প্রধান", "গুলো", "গুলি", "তারিখসহ",
  "টি", "টা", "এর", "ও", "আর", "এই", "সেই", "যা", "যে", "থেকে", "করে", "করা", "হয়", "হবে",
  "ছিল", "আছে", "এবং", "বা", "কিন্তু", "যদি", "তাহলে", "আমাকে", "আমায়", "তুমি", "আপনি",
  "একটা", "একটি", "সব", "অনেক", "কেমন", "কোনটি", "কোনটা", "হলো", "হয়েছে", "জানাও", "জানতে",
  "what", "when", "which", "who", "whom", "whose", "why", "how", "where", "tell", "me",
  "please", "the", "a", "an", "of", "in", "on", "at", "to", "for", "about", "with",
  "from", "by", "and", "or", "is", "are", "was", "were", "did", "do", "does", "list",
  "give", "write", "date", "dates", "year", "years", "first", "main", "events", "event",
]);

/**
 * Content tokens of a text: lowercased letter/number tokens, length >= 3,
 * question/function words removed. Bangla digits stay tokens (e.g. ১৯৭১).
 */
export function extractContentTokens(text: string): string[] {
  return (text ?? "")
    .toLowerCase()
    // \p{M} (combining marks) must stay attached: Bangla vowel signs and
    // hasant are marks, not letters — without \p{M} words split mid-syllable.
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((t) => t.length >= 3 && !CONTENT_STOPWORDS.has(t));
}

/**
 * Lenient relevance check: does the excerpt contain at least one content
 * token of the query (substring match, so inflections still match)?
 * Returns true when the query has no content tokens (cannot judge).
 */
export function excerptMatchesQuery(content: string, query: string): boolean {
  const tokens = extractContentTokens(query ?? "");
  if (tokens.length === 0) return true;
  const hay = (content ?? "").toLowerCase();
  return tokens.some((t) => hay.includes(t));
}

// ---------- Phase 3C (F2 fix): bilingual relevance gate ----------
// Live L4 re-test (2026-12-12): Phase 3B F2 made the fallback search
// queries English, but this gate still compared excerpts against the raw
// Bangla question only — so an English institutional excerpt (nature.com,
// Tier A) was rejected as irrelevant_excerpt for a pure-Bangla question.
// The gate now ALSO accepts an excerpt that matches the question's English
// search terms (translateSearchTerms output, passed in by the caller so
// this module stays free of the translation dictionary).
//
// Generic-word guard (hard requirement): an irrelevant English excerpt
// must not pass merely because a common word matches. English terms are
// split into distinctive terms (entity/proper names: hilsa, tenualosa,
// ilisha, bfri, liberation, ...) and generic terms (fish, national,
// bangladesh, river, breeding, scientific, name, ...). The English side
// passes only when:
//   (a) at least one DISTINCTIVE term appears in the excerpt, or
//   (b) EVERY English term appears (the all-generic query case, e.g.
//       "Bangladesh national fish" — a relevant excerpt carries the full
//       phrase; "Bangladesh national cricket" or "national fish of
//       Thailand" each miss one term and fail).
// A single generic match ("fish", "national") or a partial generic match
// ("scientific name of the fish" for the hilsa question) never passes.
// This is still only a negative control: tier, HTTPS, independence and
// dedup rules in assessResearchSources are unchanged, and relevance alone
// never proves a claim.
const GENERIC_ENGLISH_RELEVANCE_TERMS = new Set([
  "fish", "fisheries", "national", "bangladesh", "river", "breeding",
  "season", "scientific", "name", "habitat", "migration", "distribution",
  "taxonomy", "species", "history", "government", "ministry", "department",
  "university", "institute", "research", "fruit", "animal", "flower",
  "bird", "tree", "sport", "anthem", "language", "currency", "dress",
  "symbol", "egg", "diet", "food", "habits", "life", "cycle", "behaviour",
  "behavior", "ecosystem", "war", "archives", "doi", "gov", "bd",
]);

function englishTermAppears(haystackLower: string, term: string): boolean {
  // Whole-token match with an optional plural suffix, so "river" matches
  // "rivers" but "fish" does not match inside "fisheries"/"shellfish".
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?:e?s)?(?![\\p{L}\\p{N}])`, "u").test(haystackLower);
}

/**
 * English-side relevance: does the excerpt match the question's English
 * search terms under the generic-word guard described above?
 * Returns false when there are no usable English terms.
 */
// Batch 4 Phase 6 (2027-01-02): narrow national-symbol correction.
// Live v75 evidence: AFD query executed, afd.gov.bd results returned, but
// every AFD excerpt was rejected irrelevant_excerpt because the English
// terms are all generic ("Bangladesh national fish government") and the
// AFD excerpt ("Hilsha is our national fish ...") lacks "Bangladesh" and
// "government". The correction accepts ONLY when the excerpt carries BOTH
// the exact "national <symbol>" phrase AND a distinctive entity name for
// that symbol. Negative controls: "national fish of Thailand" (no hilsa
// entity) and "Bangladesh national cricket" (no phrase/entity) still fail.
// Tier, HTTPS, excerpt minimum, independence and Judge are unchanged;
// relevance alone never proves a claim (no deterministic override).
const NATIONAL_SYMBOL_ENTITIES: Record<string, string[]> = {
  fish: ["hilsa", "hilsha", "ilisha", "tenualosa", "ইলিশ"],
  fruit: ["jackfruit", "কাঁঠাল"],
  flower: ["shapla", "শাপলা"],
  bird: ["magpie", "দোয়েল"],
};

export function excerptMatchesEnglishTerms(content: string, englishTerms: string): boolean {
  const terms = [...new Set(extractContentTokens(englishTerms ?? ""))];
  if (terms.length === 0) return false;
  const hay = (content ?? "").toLowerCase();
  const matched = terms.filter((t) => englishTermAppears(hay, t));
  if (matched.some((t) => !GENERIC_ENGLISH_RELEVANCE_TERMS.has(t))) return true;
  if (terms.length >= 2 && matched.length === terms.length) return true;
  if (terms.includes("national")) {
    for (const [symbol, entities] of Object.entries(NATIONAL_SYMBOL_ENTITIES)) {
      if (!terms.includes(symbol)) continue;
      if (!hay.includes(`national ${symbol}`)) continue;
      if (entities.some((e) => hay.includes(e))) return true;
    }
  }
  return false;
}

/**
 * Bilingual relevance: the original question tokens (existing behaviour,
 * unchanged) OR the English search terms under the generic-word guard.
 * Without englishTerms this is exactly excerptMatchesQuery.
 */
export function excerptMatchesBilingualQuery(
  content: string,
  query: string,
  englishTerms?: string,
): boolean {
  if (excerptMatchesQuery(content, query)) return true;
  if (!englishTerms || !englishTerms.trim()) return false;
  return excerptMatchesEnglishTerms(content, englishTerms);
}

export type ResearchRejectionReason =
  | "malformed_url"
  | "non_https"
  | "untrusted_host"
  | "thin_excerpt"
  | "irrelevant_excerpt"
  | "duplicate_publisher"
  | "duplicate_source";

// ---------- Phase 3A source qualification helpers (2026-12-11) ----------

const DOI_PATTERN = /10\.\d{4,9}\/[^\s?#"'<>]+/i;

/** Extract the first DOI (e.g. "10.52168/bjf.2022.34.9") from a URL or text. */
export function extractDoi(text: string): string | null {
  const m = (text ?? "").match(DOI_PATTERN);
  if (!m) return null;
  return m[0].toLowerCase().replace(/[.,;:!?]+$/, "");
}

/**
 * Normalise a URL for duplicate detection: lowercase host, strip "www.",
 * strip a trailing slash, drop tracking params (utm_*, fbclid, gclid, ...),
 * sort the remaining query params. The scheme is kept, so an http URL and
 * its https twin normalise differently — the HTTP→HTTPS upgrade (below)
 * resolves that before this is used.
 */
export function normaliseSourceUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  const params = [...parsed.searchParams.entries()]
    .filter(([k]) => !/^(utm_.*|fbclid|gclid|gclsrc|msclkid|mc_cid|mc_eid|vero_id|yclid|dclid|_ga|ref|fb_source)$/i.test(k))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.map(([k, v]) => `${k}=${v}`).join("&");
  return `${parsed.protocol}//${host}${path}${query ? `?${query}` : ""}`;
}

/** Normalise a title for duplicate detection: lowercase, punctuation to spaces. */
export function normaliseTitle(title: string): string {
  return (title ?? "").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** Minimum normalised-title length for the same-article title check.
 *  Short generic titles ("মাছ উৎপাদন") are not distinctive enough to
 *  prove two results are the same article. */
export const MIN_DUPLICATE_TITLE_LENGTH = 20;

/**
 * HTTP → HTTPS upgrade, confirmed by Tavily evidence only.
 *
 * HARD CONSTRAINT (MD's standing SSRF rule): direct outbound page fetching
 * is DISABLED in the Edge Function, so this function CANNOT prove the HTTPS
 * URL resolves, follows a redirect, or serves the same page. What it CAN
 * prove, without any fetch, is:
 *   1. Tavily's index contains the HTTPS version of the SAME page (same
 *      normalised host + path + query), and
 *   2. that HTTPS result's title matches, or its snippet shares a content
 *      token with, the HTTP result's snippet.
 * That is evidence the HTTPS version exists in the search index — NOT a
 * fetch-verified redirect. The caller must label the upgrade as
 * "Tavily-evidence-confirmed" (httpsUpgraded), never as "HTTPS verified".
 * If no matching HTTPS result exists in the pool, returns null and the
 * HTTP source must be rejected (non_https).
 */
export function resolveHttpsUpgrade(
  httpSource: { url: string; title?: string; content?: string },
  httpsByNormalisedUrl: Map<string, { url: string; title?: string; content?: string }>,
): { url: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(httpSource.url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") return null;
  const httpsUrl = `https://${parsed.host}${parsed.pathname}${parsed.search}`;
  const key = normaliseSourceUrl(httpsUrl);
  if (!key) return null;
  const candidate = httpsByNormalisedUrl.get(key);
  if (!candidate) return null;
  const httpTitle = normaliseTitle(httpSource.title ?? "");
  const candTitle = normaliseTitle(candidate.title ?? "");
  if (httpTitle && candTitle && httpTitle === candTitle) return { url: httpsUrl };
  const httpTokens = new Set(extractContentTokens(httpSource.content ?? ""));
  const candTokens = extractContentTokens(candidate.content ?? "");
  if (candTokens.some((t) => httpTokens.has(t))) return { url: httpsUrl };
  return null;
}

/**
 * Publisher key for independence counting. A doi.org URL is keyed by its
 * DOI prefix (e.g. "doi:10.1002" for Wiley, "doi:10.52168" for the BAU
 * journal) so two different publishers' DOI links are not merged into one
 * "doi.org" publisher. Every other URL uses the canonical publisher group
 * (registrable domain, with the bbc.com/bbc.co.uk alias merged).
 */
function publisherKeyFor(effectiveUrl: string, doi: string | null): string {
  let host = "";
  try {
    host = new URL(effectiveUrl).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    host = "";
  }
  if (host === "doi.org" && doi) return `doi:${doi.split("/")[0]}`;
  return canonicalPublisherGroup(researchRegistrableDomain(host));
}

/**
 * Count distinct accountable publishers, not URLs, subdomains, or even
 * registrable domains (alias groups merge, e.g. bbc.com + bbc.co.uk = 1).
 * Search snippets are evidence leads only; this does not prove every claim.
 * When a query is passed, Tier A and Tier B excerpts must both be relevant
 * to it; without a query the relevance check is skipped (backward compatible).
 *
 * Phase 3A changes (2026-12-11):
 * - Academic publishers (Wiley/Springer/Nature/PubMed/PMC/DOI/...) are Tier A.
 * - HTTP sources are no longer rejected outright: when Tavily's index
 *   contains the HTTPS version of the same page with matching content, the
 *   source is upgraded to that HTTPS URL (httpsUpgraded) — see
 *   resolveHttpsUpgrade. No safe HTTPS version in the pool => non_https.
 * - Same-article duplicates are rejected as duplicate_source: the same URL
 *   after normalisation, the same DOI (in URL or snippet), or the same long
 *   title. Two URLs of one article are NOT two independent sources.
 * - A doi.org URL is keyed by its DOI prefix for independence counting.
 * - Rejection reasons are unchanged for the cases the old tests cover
 *   (an HTTP URL with no HTTPS twin is still non_https; an untrusted HTTP
 *   host is now reported as untrusted_host, the more accurate reason).
 */
export function assessResearchSources<T extends { url: string; content?: string; title?: string }>(sources: T[], query?: string, englishTerms?: string) {
  const qualifiedSources: T[] = [];
  const qualifiedMeta: Array<{
    url: string;
    domain: string;
    publisher: string;
    tier: "A" | "B";
    kind: "primary" | "secondary" | "reference";
    httpsUpgraded?: boolean;
    originalUrl?: string;
  }> = [];
  const independentDomains: string[] = [];
  const independentPublishers: string[] = [];
  const seenPublishers = new Set<string>();
  const rejectedSources: T[] = [];
  const rejectedReasons: Array<{ url: string; reason: ResearchRejectionReason }> = [];
  const hasQuery = typeof query === "string" && query.trim().length > 0;

  // Phase 3A: index the pool's HTTPS sources by normalised URL so an HTTP
  // source can look up its HTTPS twin without any fetch.
  const httpsByNormalisedUrl = new Map<string, T>();
  for (const s of Array.isArray(sources) ? sources : []) {
    try {
      const u = new URL(s.url);
      if (u.protocol === "https:") {
        const key = normaliseSourceUrl(s.url);
        if (key && !httpsByNormalisedUrl.has(key)) httpsByNormalisedUrl.set(key, s);
      }
    } catch {
      // Unparseable URLs are rejected in the main loop below.
    }
  }
  // Same-article dedup sets: populated ONLY when a source qualifies, so a
  // rejected first copy never blocks a better second copy.
  const seenDois = new Set<string>();
  const seenTitles = new Set<string>();
  const seenNormalisedUrls = new Set<string>();

  const reject = (source: T, reason: ResearchRejectionReason) => {
    rejectedSources.push(source);
    rejectedReasons.push({ url: String((source as { url?: unknown }).url ?? ""), reason });
  };

  for (const source of Array.isArray(sources) ? sources : []) {
    let parsed: URL;
    try {
      parsed = new URL(source.url);
    } catch {
      reject(source, "malformed_url");
      continue;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    const content = typeof source.content === "string" ? source.content.trim() : "";
    const title = typeof source.title === "string" ? source.title : "";
    // The tier is computed from the host (same for http/https). An untrusted
    // host is never upgraded — it is rejected on its own demerit.
    const tier = researchTrustTier(host);
    if (tier === null) {
      reject(source, "untrusted_host");
      continue;
    }
    // HTTP → HTTPS upgrade (Phase 3A). The effective URL is the HTTPS twin
    // when Tavily evidence confirms it; otherwise the HTTP source is rejected.
    let effectiveUrl = source.url;
    let httpsUpgraded = false;
    let originalUrl: string | undefined;
    if (parsed.protocol !== "https:") {
      const upgraded = resolveHttpsUpgrade(source, httpsByNormalisedUrl);
      if (!upgraded) {
        reject(source, "non_https");
        continue;
      }
      effectiveUrl = upgraded.url;
      httpsUpgraded = true;
      originalUrl = source.url;
    }
    if (!host) {
      reject(source, "malformed_url");
      continue;
    }
    if (content.length < 80) {
      reject(source, "thin_excerpt");
      continue;
    }
    // Phase 3C: bilingual gate — raw question tokens OR the question's
    // English search terms (generic-word guard). Tier/HTTPS/independence
    // rules above and below are unchanged.
    if (hasQuery && !excerptMatchesBilingualQuery(content, query as string, englishTerms)) {
      reject(source, "irrelevant_excerpt");
      continue;
    }
    // Foreign Tier B .gov (plain .gov, not .gov.bd): "Bangladesh" alone
    // is not relevance — a distinctive entity term must appear.
    // gov.bd alone is not relevance: excerpt must share >=2 query tokens.
    if (tier === "B" && host.endsWith(".gov.bd") && hasQuery) {
      const qt = [...extractContentTokens(query as string), ...extractContentTokens(englishTerms ?? "")];
      const hits = qt.filter((t) => content.toLowerCase().includes(t));
      if (qt.length >= 2 && hits.length < 2) { reject(source, "irrelevant_excerpt"); continue; }
      const topic = qt.filter((t) => !/বাংলাদেশ|সরকারি|সরকারী|bangladesh|government|national|জাতীয়/.test(t));
      if (topic.length && !topic.some((t) => content.toLowerCase().includes(t))) { reject(source, "irrelevant_excerpt"); continue; }
    }
    if (tier === "B" && /\.gov$/.test(host) && englishTerms) {
      const distinctive = [...new Set(extractContentTokens(englishTerms))].filter((t) => !GENERIC_ENGLISH_RELEVANCE_TERMS.has(t));
      if (distinctive.length && !distinctive.some((t) => englishTermAppears(content.toLowerCase(), t))) {
        reject(source, "irrelevant_excerpt");
        continue;
      }
    }
    // Same-article dedup (Phase 3A): normalised URL, DOI, or long title.
    const normUrl = normaliseSourceUrl(effectiveUrl);
    if (normUrl && seenNormalisedUrls.has(normUrl)) {
      reject(source, "duplicate_source");
      continue;
    }
    const doi = extractDoi(effectiveUrl) ?? extractDoi(content) ?? extractDoi(title);
    if (doi && seenDois.has(doi)) {
      reject(source, "duplicate_source");
      continue;
    }
    const normTitle = normaliseTitle(title);
    if (normTitle.length >= MIN_DUPLICATE_TITLE_LENGTH && seenTitles.has(normTitle)) {
      reject(source, "duplicate_source");
      continue;
    }
    const domain = researchRegistrableDomain(host);
    const publisher = publisherKeyFor(effectiveUrl, doi);
    if (seenPublishers.has(publisher)) {
      reject(source, "duplicate_publisher");
      continue;
    }
    seenPublishers.add(publisher);
    independentPublishers.push(publisher);
    if (!independentDomains.includes(domain)) independentDomains.push(domain);
    if (normUrl) seenNormalisedUrls.add(normUrl);
    if (doi) seenDois.add(doi);
    if (normTitle.length >= MIN_DUPLICATE_TITLE_LENGTH) seenTitles.add(normTitle);
    const qualifiedSource = httpsUpgraded ? { ...source, url: effectiveUrl } as T : source;
    qualifiedSources.push(qualifiedSource);
    qualifiedMeta.push({
      url: effectiveUrl,
      domain,
      publisher,
      tier,
      kind: sourceKind(host),
      ...(httpsUpgraded ? { httpsUpgraded: true, originalUrl } : {}),
    });
  }

  return {
    qualifiedSources,
    qualifiedMeta,
    rejectedSources,
    rejectedReasons,
    independentDomains,
    independentPublishers,
    independentSourceCount: independentPublishers.length,
    sufficient: independentPublishers.length >= 2,
    status: independentPublishers.length >= 2
      ? "TWO_INDEPENDENT_INSTITUTIONAL_DOMAINS_FOUND_CLAIM_SUPPORT_NOT_MACHINE_VERIFIED"
      : "INSUFFICIENT_INDEPENDENT_INSTITUTIONAL_SOURCES",
  } as const;
}
