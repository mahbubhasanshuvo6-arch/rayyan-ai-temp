// Pure research-evidence helpers (Phase A, Balanced mode).
// No network, no Deno APIs, no imports from index.ts. Safe to unit-test in isolation.
//
// MANDATORY RULES (MD, 2026-12-10) — these override any earlier looser design:
// - Keyword overlap alone NEVER proves VERIFIED.
// - Without semantic verification (no LLM verifier this round) every claim
//   stays UNVERIFIED; contradictory or inconclusive evidence is UNVERIFIED.
// - Tier A and Tier B trust levels are shown differently.
// - Citation number, qualified URL, and the actual evidence passage are
//   verified — as a NEGATIVE control only: a citation that does not match
//   its source is flagged, never upgraded to VERIFIED.
// - Insufficient evidence fails closed. No fabricated citation or report.
//
// In this round there is deliberately NO "VERIFIED" claim status anywhere
// in this module. A second model pass (Phase 2 LLM verifier) is the only
// route to a real VERIFIED, and it is excluded from this round.

import type { ResearchRejectionReason } from "./chat-policy.ts";
import { extractContentTokens } from "./chat-policy.ts";

/** Claim-level status in this round. There is no VERIFIED value on purpose. */
export type ClaimStatus = "UNVERIFIED" | "CONFLICTING";

export interface EvidenceSource {
  url: string;
  content?: string;
  title?: string;
}

/**
 * Number of qualified sources the model actually sees. formatTavilyForModel
 * (index.ts) shows only the top N results, numbered [1]..[N]. Citation
 * validation must use exactly this window (MEDIUM-02): a [n] the model was
 * never shown is NOT a valid citation, even when source n exists in the
 * full qualified list. Keep this in sync with formatTavilyForModel.
 */
export const MODEL_VISIBLE_SOURCES = 3;

/**
 * The sources the model was actually shown: the first MODEL_VISIBLE_SOURCES
 * qualified sources, in the same order formatTavilyForModel numbers them.
 * Pass ONLY this slice to validateCitations / findUnsupportedCitations.
 */
export function modelVisibleSources<T extends EvidenceSource>(sources: T[]): T[] {
  return (sources ?? []).slice(0, MODEL_VISIBLE_SOURCES);
}

/**
 * Replace any whole-word VERIFIED verdict with UNVERIFIED.
 * The model is instructed never to write VERIFIED; this is the server-side
 * backstop for the case it does anyway. Only the English token is replaced
 * deterministically — Bangla paraphrases are a residual gap (model
 * instruction covers them; a semantic check would be needed to catch them).
 */
export function downgradeVerifiedText(text: string): { text: string; replaced: number } {
  const input = text ?? "";
  let replaced = 0;
  const out = input.replace(/\bVERIFIED\b/gi, () => {
    replaced += 1;
    return "UNVERIFIED";
  });
  return { text: out, replaced };
}

const CONFLICT_MARKERS =
  /পরস্পরবিরোধী|ভিন্ন\s*মত|ভিন্ন\s*তথ্য|দ্বিমত|conflict(?:ing|s)?|contradict(?:ion|ory|ions)?|disagree(?:ment|ments)?/i;

/**
 * Claim status for a research reply in this round.
 * CONFLICTING only when the reply itself states a conflict (marker-based,
 * not semantic — the server cannot prove a disagreement deterministically).
 * Everything else is UNVERIFIED. VERIFIED is never returned.
 */
export function claimStatusForReply(reply: string): ClaimStatus {
  return CONFLICT_MARKERS.test(reply ?? "") ? "CONFLICTING" : "UNVERIFIED";
}

export interface CitationValidation {
  validNumbers: number[];
  invalidNumbers: number[];
  unknownUrls: string[];
  valid: boolean;
}

/**
 * Normalise a citation URL for validation and display (Phase 3B, F4).
 * The model often glues prose punctuation onto a URL ("...Hilsa।" — a
 * Bangla danda). Strip trailing punctuation before comparing with the
 * qualified sources, and keep the cleaned URL for citation output:
 *  - Bangla danda "।" / double danda "॥", comma, period, semicolon,
 *    colon, exclamation, question mark, quotes, closing braces/brackets.
 *  - A trailing ")" is stripped ONLY when it has no matching "(" in the
 *    URL, so Wikipedia disambiguation URLs ("Hilsa_(fish)") survive.
 * A valid path, query string or fragment is never touched.
 */
export function normaliseCitationUrl(url: string): string {
  const TRAILING_PUNCT = "।॥,.;:!?\"'\"\"''`»«}】〕〉》";
  let u = (url ?? "").trim();
  while (u.length > 0) {
    const last = u[u.length - 1];
    if (TRAILING_PUNCT.includes(last)) {
      u = u.slice(0, -1);
      continue;
    }
    if (last === ")") {
      const open = (u.match(/\(/g) ?? []).length;
      const close = (u.match(/\)/g) ?? []).length;
      if (close > open) {
        u = u.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return u;
}

function extractUrls(text: string): string[] {
  const found: string[] = [];
  // "।"/"॥" never occur inside a real URL, so they end the match; "(" and
  // ")" are allowed so balanced-paren URLs survive — a trailing unmatched
  // ")" is stripped by normaliseCitationUrl.
  for (const m of (text ?? "").matchAll(/https?:\/\/[^\s"'<>\]।॥]+/g)) {
    found.push(normaliseCitationUrl(m[0]));
  }
  return found;
}

/**
 * Verify every citation in a reply against the qualified sources.
 * - [n] markers must point at an existing qualified source (1..N).
 * - Every URL in the reply must exactly match a qualified source URL.
 * A URL that is not in the qualified list is a fabricated citation.
 */
export function validateCitations(reply: string, sources: EvidenceSource[]): CitationValidation {
  const input = reply ?? "";
  const validNumbers: number[] = [];
  const invalidNumbers: number[] = [];
  const seenNumbers = new Set<number>();
  for (const m of input.matchAll(/\[(\d+)\]/g)) {
    const n = Number(m[1]);
    if (seenNumbers.has(n)) continue;
    seenNumbers.add(n);
    if (Number.isInteger(n) && n >= 1 && n <= sources.length) validNumbers.push(n);
    else invalidNumbers.push(n);
  }
  const knownUrls = new Set(sources.map((s) => s.url));
  const unknownUrls: string[] = [];
  const seenUrls = new Set<string>();
  for (const url of extractUrls(input)) {
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);
    if (!knownUrls.has(url)) unknownUrls.push(url);
  }
  validNumbers.sort((a, b) => a - b);
  invalidNumbers.sort((a, b) => a - b);
  return {
    validNumbers,
    invalidNumbers,
    unknownUrls,
    valid: invalidNumbers.length === 0 && unknownUrls.length === 0,
  };
}

/**
 * NEGATIVE control only: does the cited passage share any checkable content
 * with the claim sentence? Returns true when the passage is consistent with
 * the claim OR the claim has no checkable tokens (abstain). Returns false
 * only when the claim has checkable tokens and NONE appear in the passage —
 * that citation is unsupported (possible misattribution/fabrication).
 * A true result is NOT proof: it never upgrades a claim to VERIFIED.
 */
export function passageSupportsClaim(claim: string, sourceContent: string): boolean {
  const tokens = extractContentTokens(claim ?? "");
  if (tokens.length === 0) return true;
  const hay = (sourceContent ?? "").toLowerCase();
  return tokens.some((t) => hay.includes(t));
}

/**
 * NEGATIVE control only (MEDIUM-03): for each citation [n] that
 * validateCitations accepts, check the sentence(s) carrying it against the
 * passage the model was shown for source n (its snippet). Returns the
 * numbers whose carrying sentence shares NO checkable token with that
 * passage — that citation is unsupported (possible misattribution or a
 * claim the excerpt does not back).
 * - A number returned here is a WARNING only. It never proves a claim and
 *   never upgrades anything to VERIFIED. VERIFIED does not exist in this
 *   round; a clean result proves nothing either.
 * - Citations validateCitations already rejects ([n] beyond the shown
 *   sources, unknown URLs) are not re-checked here — they are already
 *   flagged by validateCitations.
 * - Sentences with no checkable tokens abstain (passageSupportsClaim
 *   returns true for them), so thin procedural sentences are not flagged.
 */
export function findUnsupportedCitations(reply: string, sources: EvidenceSource[]): number[] {
  const input = reply ?? "";
  const check = validateCitations(input, sources);
  if (check.validNumbers.length === 0) return [];
  // Split the reply into claim units: Bangla dari, newlines, sentence ends.
  const units = input.split(/(?:[।!?]+\s*|\.\s+|\n+)/).map((u) => u.trim()).filter(Boolean);
  const out: number[] = [];
  for (const n of check.validNumbers) {
    const passage = sources[n - 1]?.content ?? "";
    let unsupported = false;
    for (const unit of units) {
      if (!unit.includes(`[${n}]`)) continue;
      if (!passageSupportsClaim(unit, passage)) { unsupported = true; break; }
    }
    if (unsupported) out.push(n);
  }
  return out;
}

/**
 * Cut the passage most relevant to the query out of a full page text.
 * Finds the earliest query token, then returns a char window around it
 * (trimmed to word boundaries). Falls back to the start of the text when
 * no token is found. Pure and deterministic.
 */
export function extractRelevantPassage(text: string, query: string, maxChars = 1500): string {
  const body = text ?? "";
  if (!body) return "";
  const limit = Math.max(200, Math.floor(maxChars));
  if (body.length <= limit) return body.trim();
  const lower = body.toLowerCase();
  let firstHit = -1;
  for (const token of extractContentTokens(query ?? "")) {
    const idx = lower.indexOf(token);
    if (idx >= 0 && (firstHit < 0 || idx < firstHit)) firstHit = idx;
  }
  if (firstHit < 0) return body.slice(0, limit).trim();
  let start = Math.max(0, firstHit - 300);
  let end = Math.min(body.length, start + limit);
  if (start > 0) {
    const space = body.indexOf(" ", start);
    if (space >= 0 && space < end) start = space + 1;
  }
  if (end < body.length) {
    const space = body.lastIndexOf(" ", end);
    if (space > start) end = space;
  }
  return body.slice(start, end).trim();
}

/**
 * Build fallback search queries from the user's message.
 * Variant 1: content keywords only (question words stripped).
 * Variant 2: the same keywords with a year token moved first (only when a
 * Latin 4-digit year exists and the order differs) — year-first often ranks
 * historical institutional results better.
 * Returns [] when nothing useful can be derived.
 */
export function buildFallbackQueries(message: string): string[] {
  const original = (message ?? "").trim();
  if (!original) return [];
  const tokens = extractContentTokens(original);
  if (tokens.length === 0) return [];
  const out: string[] = [];
  const variant1 = tokens.join(" ");
  if (variant1.toLowerCase() !== original.toLowerCase()) out.push(variant1);
  const yearIdx = tokens.findIndex((t) => /^(19|20)\d{2}$/.test(t));
  if (yearIdx > 0) {
    const variant2 = [tokens[yearIdx], ...tokens.slice(0, yearIdx), ...tokens.slice(yearIdx + 1)].join(" ");
    if (variant2 !== variant1) out.push(variant2);
  }
  return out.slice(0, 2);
}

// ---------- Phase 3B (F2): bilingual search-query building ----------
// Live L1/L2 failure (2026-12-11): the first search used the raw Bangla
// question and the fallbacks were Bangla keywords, so Tavily returned only
// Wikipedia/Facebook/blogs — no .gov.bd / academic / DOI source. English
// queries rank English institutional sources (proven by the live P1 probe:
// an English question returned apps.barc.gov.bd + en.banglapedia.org).
// These helpers are PURE (no Tavily calls) and unit-testable. The fallback
// loop in index.ts runs at most 2 fallback queries, so buildSearchQueries
// returns at most 2: [english, hinted] for a translatable Bangla message,
// otherwise the existing keyword fallbacks. Qualification and independence
// rules (Phase 3A) are UNCHANGED — these queries only change what Tavily
// is asked, never what counts as a source.

/** Bangla phrase -> English (applied before single-word mapping). */
const BN_EN_PHRASES: Array<[RegExp, string]> = [
  [/বৈজ্ঞানিক\s+নাম/g, "scientific name"],
  [/জাতীয়\s+মাছ/g, "national fish"],
  [/প্রজনন\s+ঋতু/g, "breeding season"],
  [/জাতীয়\s+ফল/g, "national fruit"],
  [/জাতীয়\s+পশু/g, "national animal"],
  [/জাতীয়\s+ফুল/g, "national flower"],
  [/জাতীয়\s+পাখি/g, "national bird"],
  [/জাতীয়\s+খেলা/g, "national sport"],
  [/জাতীয়\s+সংগীত/g, "national anthem"],
  [/খাদ্যাভ্যাস/g, "food habits"],
  [/জীবনচক্র/g, "life cycle"],
  [/শ্রেণিবিন্যাস/g, "taxonomy"],
  [/মুক্তিযুদ্ধ/g, "Liberation War"],
];

/** Bangla token (stemmed) -> English. */
const BN_EN_TERMS: Record<string, string> = {
  "ইলিশ": "Hilsa",
  "মাছ": "fish",
  "মাহি": "Mahseer",
  "জাতীয়": "national",
  "প্রজনন": "breeding",
  "আবাসস্থল": "habitat",
  "বাসস্থান": "habitat",
  "বিস্তৃতি": "distribution",
  "বিস্তার": "distribution",
  "মাইগ্রেশন": "migration",
  "নদী": "river",
  "নদীপথ": "river",
  // Phase 4O: Bangladesh river and waterway proper-name search forms.
  "তেতুলিয়া": "Tetulia",
  "টেটুলিয়া": "Tetulia",
  "তেঁতুলিয়া": "Tetulia",
  "আন্ধার": "Andhar",
  "মানিক": "Manik",
  "শাহাবাজপুর": "Shahbazpur",
  "শাহবাজপুর": "Shahbazpur",
  "আচরণ": "behaviour",
  "বাস্তুতন্ত্র": "ecosystem",
  "বাংলাদেশ": "Bangladesh",
  "ইতিহাস": "history",
  "ফল": "fruit",
  "পশু": "animal",
  "ফুল": "flower",
  "পাখি": "bird",
  "গাছ": "tree",
  "বৃক্ষ": "tree",
  "খেলা": "sport",
  "সংগীত": "anthem",
  "সঙ্গীত": "anthem",
  "ভাষা": "language",
  "মুদ্রা": "currency",
  "মৎস্য": "fisheries",
  "গবেষণা": "research",
  "সরকারি": "government",
  "মন্ত্রণালয়": "ministry",
  "অধিদপ্তর": "department",
  "বিশ্ববিদ্যালয়": "university",
  "ইনস্টিটিউট": "institute",
  "ঋতু": "season",
  "পোশাক": "dress",
  "প্রতীক": "symbol",
  "ডিম": "egg",
  "খাদ্য": "diet",
};

/** Known entity -> scientific name, appended as a ranking boost. */
const ENTITY_SCIENTIFIC_NAMES: Record<string, string> = {
  "Hilsa": "Tenualosa ilisha",
  "Mahseer": "Tor putitora",
};

/** Strip common Bangla inflections before dictionary lookup. */
function stemBanglaSearchToken(token: string): string {
  let s = token ?? "";
  for (const suf of ["গুলো", "গুলি", "ের", "এর", "কে", "তে", "য়", "টা", "টি"]) {
    if (s.length > 3 && s.endsWith(suf)) {
      s = s.slice(0, -suf.length);
      break;
    }
  }
  return s;
}

/**
 * Translate a Bangla message's content terms to an English search query.
 * Phrase replacements first, then per-token mapping (Bangla tokens are
 * stemmed; Latin tokens pass through; untranslatable Bangla tokens are
 * dropped — an English query with Bangla words ranks worse). Returns ""
 * when the message has no Bangla script or fewer than 2 usable terms.
 */
export function translateSearchTerms(message: string): string {
  let text = (message ?? "").toLowerCase();
  if (!/[\u0980-\u09FF]/.test(text)) return "";
  for (const [re, en] of BN_EN_PHRASES) text = text.replace(re, ` ${en} `);
  const out: string[] = [];
  for (const token of extractContentTokens(text)) {
    if (/^[a-z][a-z0-9-]*$/.test(token)) {
      if (!out.includes(token)) out.push(token);
      continue;
    }
    const stem = stemBanglaSearchToken(token);
    const en = BN_EN_TERMS[token] ?? BN_EN_TERMS[stem];
    if (en) {
      for (const w of en.split(" ")) if (!out.includes(w)) out.push(w);
    }
  }
  // Preserve Bangladesh context even when the country token is filtered as a stopword.
  if (/বাংলাদেশ|\bbangladesh\b/i.test(message ?? "") && !out.some((w) => w.toLowerCase() === "bangladesh")) {
    out.push("bangladesh");
  }

  for (const [entity, sci] of Object.entries(ENTITY_SCIENTIFIC_NAMES)) {
    if (out.includes(entity)) {
      for (const w of sci.split(" ")) if (!out.includes(w)) out.push(w);
    }
  }
  return out.length >= 2 ? out.join(" ") : "";
}

/** Source-hint terms for a topic that needs institutional sources. */
function sourceHintsFor(englishQuery: string, message: string): string | null {
  const hay = `${message} ${englishQuery}`.toLowerCase();
  if (/(ইলিশ|মাছ|মৎস্য|\bhilsa\b|\bfish\b|\bfisheries\b)/.test(hay)) return "fisheries research gov.bd DOI";
  if (/(মুক্তিযুদ্ধ|ইতিহাস|\bliberation\b|\bhistory\b|1971)/.test(hay)) return "history archives government";
  if (/(বৈজ্ঞানিক|\bscientific\b|\btaxonomy\b|\bspecies\b)/.test(hay)) return "research university DOI";
  return null;
}

/**
 * Ordered fallback queries for the research loop (at most 2 — the loop's
 * budget is 1 first search + 2 fallbacks). For a translatable Bangla
 * message: [English query, English query + source hints]. Otherwise the
 * existing keyword fallbacks (buildFallbackQueries) are used unchanged.
 * Never claims a source was found — the caller still fails closed when
 * the results do not qualify.
 */
export function buildSearchQueries(message: string): string[] {
  const english = translateSearchTerms(message);
  const combined = (message ?? "") + " " + english;
  const hasBangladeshContext = /বাংলাদেশ|\bbangladesh\b/i.test(combined);
  const hasBangladeshWaterwayTarget = /(?:তেতুলিয়া|টেটুলিয়া|তেঁতুলিয়া|আন্ধার|মানিক|শাহাবাজপুর|শাহবাজপুর|\btetulia\b|\bandhar\b|\bmanik\b|\bshahbazpur\b|নদী|নদীপথ|\brivers?\b)/i.test(combined);
  const riverTopic = hasBangladeshContext && hasBangladeshWaterwayTarget;
  if (riverTopic) {
    // Phase 4O: target accountable Bangladesh river registries on fallbacks.
    // Phase 4P: per-entity targeted queries (cap 4), entity-specific
    // BWDB fallback, topical PMC-style query. No generic org queries.
    const entities: string[] = [];
    const ent = (bn: RegExp, en: string) => { if (bn.test(combined) && !entities.includes(en)) entities.push(en); };
    ent(/তেতুলিয়া|টেটুলিয়া|তেঁতুলিয়া|\btetulia\b/i, "Tetulia River");
    ent(/শাহাবাজপুর|শাহবাজপুর|\bshahbazpur\b/i, "Shahbazpur Channel");
    ent(/আন্ধার\s*মানিক|\bandhar\s*manik\b|\bandarmanik\b/i, "Andharmanik River");
    ent(/(?<!আন্ধার\s)মানিক|\bmanik\b/i, "Manik River");
    if (entities.length) {
      const qs = entities.slice(0, 4).map((e) => e + " Bangladesh Meghna estuary discharge research");
      return [...new Set(qs)].slice(0, 4);
    }
    const base = english || buildFallbackQueries(message)[0] || (message ?? "").trim().slice(0, 220);
    if (base) return [base + " Bangladesh river research", base + " site:bwdb.gov.bd"];
  }
  if (english) {
    const hints = sourceHintsFor(english, message);
    const qs = hints ? [english, english + " " + hints] : [english];
    // Bangladesh national-fact questions: add a gov.bd-targeted query so
    // official sources are retrieved (excerpt must still prove the claim).
    if (hasBangladeshContext && /জাতীয়|\bnational\b/i.test(combined)) {
      if (/মাছ/.test(message ?? "")) { qs.push("Hilsha national fish site:afd.gov.bd"); qs.push("ইলিশ জাতীয় মাছ site:gov.bd"); qs.push("Hilsha national fish site:gov.bd"); }
      qs.push(english + " site:gov.bd");
      const bn = (message ?? "").replace(/[?？।,]/g, " ").trim().slice(0, 120);
      if (bn) qs.push(bn + " site:gov.bd");
    }
    return qs.slice(0, 7);
  }
  return buildFallbackQueries(message);
}

const REJECTION_LABELS: Record<ResearchRejectionReason, string> = {
  malformed_url: "ভুল URL",
  non_https: "অসুরক্ষিত (http) লিংক",
  untrusted_host: "অনির্ভরযোগ্য host (উইকিপিডিয়া/ব্লগ/অ্যাগ্রিগেটর ধরনের)",
  thin_excerpt: "অপর্যাপ্ত excerpt (৮০ অক্ষরের কম)",
  irrelevant_excerpt: "প্রশ্নের সঙ্গে অপ্রাসঙ্গিক excerpt",
  duplicate_publisher: "একই publisher-এর পুনরাবৃত্তি",
  duplicate_source: "একই উৎসের পুনরাবৃত্ত URL/DOI/শিরোনাম",
};

export interface InsufficientWarningInput {
  query: string;
  attempts: number;
  foundCount: number;
  qualifiedCount: number;
  rejectionCounts: Partial<Record<ResearchRejectionReason, number>>;
}

/**
 * Build the fail-closed warning shown when research lacks two independent
 * qualified sources. States what was searched, how many sources were found
 * vs qualified, why the rest were rejected, and what to try next.
 * This message is a refusal to guess — never a report.
 */
export function buildInsufficientWarning(input: InsufficientWarningInput): string {
  const { query, attempts, foundCount, qualifiedCount, rejectionCounts } = input;
  const lines: string[] = [
    "গবেষণার জন্য অন্তত দুটি পৃথক ও গ্রহণযোগ্য প্রাতিষ্ঠানিক/একাডেমিক উৎসের পর্যাপ্ত পাঠ্য-প্রমাণ পাওয়া যায়নি। তাই কোনো ঐতিহাসিক দাবি VERIFIED হিসেবে দিচ্ছি না — এই রাউন্ডে semantic যাচাই নেই বলে প্রতিটি দাবি UNVERIFIED থাকবে। নিচের লিংকগুলো কেবল অনুসন্ধানের সূত্র—প্রমাণিত তথ্য নয়।",
    `অনুসন্ধান: "${(query ?? "").trim().slice(0, 200)}" — ${attempts} বার খোঁজা হয়েছে, ${foundCount}টি উৎস পাওয়া গেছে, ${qualifiedCount}টি যোগ্য।`,
  ];
  const reasons = (Object.keys(REJECTION_LABELS) as ResearchRejectionReason[])
    .filter((r) => (rejectionCounts[r] ?? 0) > 0)
    .map((r) => `${REJECTION_LABELS[r]}: ${rejectionCounts[r]}`);
  if (reasons.length > 0) lines.push(`বাতিলের কারণ: ${reasons.join("; ")}।`);
  lines.push("সংকীর্ণ প্রশ্ন করুন অথবা English শব্দ যোগ করে আবার চেষ্টা করুন।");
  return lines.join("\n");
}

/**
 * One-line display label for a qualified source.
 * Tier A (vetted institutional) and Tier B (suffix-matched + relevance
 * checked) are always shown differently — Tier B is never presented as
 * vetted. Kind is a heuristic ("আনুমানিক শ্রেণি"), not ground truth.
 */
export function sourceDisplayLabel(
  tier: "A" | "B",
  kind: "primary" | "secondary" | "reference",
  publishedDate?: string | null,
): string {
  const tierLabel = tier === "A"
    ? "Tier A (যাচাইকৃত প্রাতিষ্ঠানিক)"
    : "Tier B (suffix-মিল + প্রাসঙ্গিকতা-যাচাইকৃত)";
  const kindLabel = kind === "primary"
    ? "প্রাথমিক উৎস"
    : kind === "secondary"
      ? "মাধ্যমিক উৎস"
      : "রেফারেন্স";
  const dateLabel = (publishedDate ?? "").trim() ? (publishedDate as string).trim() : "তারিখ অজানা";
  return `${tierLabel} · ${kindLabel} · ${dateLabel}`;
}

// ---------- Phase B: fallback search, retry decision, size caps ----------

/**
 * Merge a fresh search result batch into the existing pool, dropping
 * duplicates by exact URL (trimmed). First occurrence wins, order kept.
 * Used by the fallback search loop in index.ts.
 */
export function mergeSearchResults<T extends { url: string }>(existing: T[], fresh: T[]): T[] {
  const seen = new Set((existing ?? []).map((r) => (r.url ?? "").trim()));
  const out = [...(existing ?? [])];
  for (const r of fresh ?? []) {
    const url = (r.url ?? "").trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(r);
  }
  return out;
}

/** Maximum Tavily searches for one research request (1 first + 2 fallback). */
export const MAX_RESEARCH_SEARCHES = 3;

/**
 * Should the research flow try another (fallback) search?
 * - Already sufficient: no.
 * - Attempts exhausted (max 3 Tavily searches per request): no.
 * - Otherwise yes — INCLUDING when the first search returned zero results
 *   or every result was discarded (MEDIUM-04). A keyword-variant fallback
 *   query is the safe response to an empty first search: the variants are
 *   derived from the user's own message (keywords, year-first), not blind
 *   repeats, and the total stays within MAX_RESEARCH_SEARCHES and the
 *   existing quota. If the fallbacks also find nothing, the request still
 *   fails closed with the insufficient-evidence warning.
 */
export function shouldRetrySearch(sufficient: boolean, attempts: number, maxAttempts = MAX_RESEARCH_SEARCHES, pendingEntityQueries = 0): boolean {
  // Phase 4Q: entity-query coverage before early stopping; total cap
  // = initial search + up to 4 entity queries.
  if (pendingEntityQueries > 0) return attempts < 7; // actual Tavily cap: initial + planned <= 7
  if (sufficient) return false;
  if (attempts >= maxAttempts) return false;
  return true;
}

/**
 * Hard cap for a fetched text (oversized-response protection).
 * fetchUrlText truncates cleaned page text to maxSize through this helper;
 * maxChars <= 0 returns "".
 */
export function truncateText(text: string, maxChars: number): string {
  const limit = Math.floor(maxChars);
  if (limit <= 0) return "";
  return (text ?? "").slice(0, limit);
}

/**
 * Aggregate assessResearchSources rejection reasons into counts for the
 * fail-closed warning. Unknown reason strings are ignored (defensive).
 */
export function countRejectionReasons(
  reasons: Array<{ reason: string }>,
): Partial<Record<ResearchRejectionReason, number>> {
  const counts: Partial<Record<ResearchRejectionReason, number>> = {};
  for (const r of reasons ?? []) {
    const reason = r?.reason as ResearchRejectionReason;
    if (reason in REJECTION_LABELS) {
      counts[reason] = (counts[reason] ?? 0) + 1;
    }
  }
  return counts;
}

// ---------- Phase 3C (F2 fix): research observability ----------
// Live L1/L2/L4 failures could not be fully diagnosed because the
// insufficient-evidence response carried only rejection COUNTS — not the
// actual search queries sent, nor each source's specific rejection reason
// (2026-12-12 investigation). This helper builds the evidence fields the
// caller attaches to the response. Queries derive from the user's own
// message / the model's tool call; they are still defensively redacted
// (JWT / Bearer / API-key shapes) and length-capped, so no secret, JWT,
// cookie or token can ride along even if a user pastes one into a question.

export interface ResearchObservability {
  search_queries: string[];
  rejected_sources: Array<{ url: string; reason: ResearchRejectionReason }>;
}

function redactSecretShapes(text: string): string {
  return (text ?? "")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:gsk|sk|tvly)[-_][A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+\b/g, "[redacted]");
}

/**
 * Evidence fields for a research response: the exact queries sent (in
 * order, capped) and every rejected source with its specific reason.
 * Unknown reason strings are dropped (defensive, like countRejectionReasons).
 */
export function buildResearchObservability(
  searchQueries: string[],
  rejectedReasons: Array<{ url: string; reason: string }>,
): ResearchObservability {
  return {
    search_queries: (searchQueries ?? [])
      .map((q) => redactSecretShapes(String(q ?? "")).trim().slice(0, 300))
      .filter((q) => q.length > 0)
      .slice(0, 5),
    rejected_sources: (rejectedReasons ?? [])
      .filter((r) => r && (r.reason as ResearchRejectionReason) in REJECTION_LABELS)
      .map((r) => ({
        url: redactSecretShapes(String(r.url ?? "")).slice(0, 500),
        reason: r.reason as ResearchRejectionReason,
      }))
      .slice(0, 50),
  };
}

// ---------- Batch 1 (2027-01-02): AFD retrieval/qualification diagnostics ----------
// Distinguishes "Tavily never returned afd.gov.bd" from "returned but
// rejected at qualification" without storing raw Tavily responses or any
// excerpt/title content. Only counts, hostnames (no path/query), capped
// redacted query text and known rejection-reason codes are emitted, so the
// public response stays bounded and carries no sensitive content.

export interface QueryExecutionInput {
  query: string;
  ok: boolean;
  /** URLs returned for this query AFTER the adult filter (hostnames only are kept). */
  resultUrls?: string[];
  /** Raw result count before filtering, when known. */
  rawResultCount?: number;
}

export interface SearchDiagnostics {
  query_execution: Array<{
    query: string;
    status: "executed" | "failed";
    result_count: number;
    raw_result_count: number;
    domains: Record<string, number>;
  }>;
  afd_tracking: {
    query_executed: boolean;
    result_returned: boolean;
    qualified: boolean;
    rejection_reasons: ResearchRejectionReason[];
  };
  rejected_source_count: number;
}

const MAX_DIAGNOSTIC_QUERIES = 7;
const MAX_DIAGNOSTIC_DOMAINS_PER_QUERY = 8;

function diagnosticHost(url: string): string {
  try {
    return new URL(String(url ?? "")).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "").slice(0, 100);
  } catch {
    return "";
  }
}

function isAfdHost(host: string): boolean {
  return host === "afd.gov.bd" || host.endsWith(".afd.gov.bd");
}

export function buildSearchDiagnostics(
  executions: QueryExecutionInput[],
  rejectedReasons: Array<{ url: string; reason: string }>,
  qualifiedUrls: string[] = [],
): SearchDiagnostics {
  const query_execution = (executions ?? []).slice(0, MAX_DIAGNOSTIC_QUERIES).map((e) => {
    const urls = Array.isArray(e?.resultUrls) ? e.resultUrls : [];
    const counts = new Map<string, number>();
    for (const u of urls) {
      const host = diagnosticHost(u);
      if (host) counts.set(host, (counts.get(host) ?? 0) + 1);
    }
    const domains: Record<string, number> = {};
    for (const [host, count] of [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_DIAGNOSTIC_DOMAINS_PER_QUERY)) {
      domains[host] = count;
    }
    return {
      query: redactSecretShapes(String(e?.query ?? "")).trim().slice(0, 300),
      status: e?.ok ? "executed" as const : "failed" as const,
      result_count: urls.length,
      raw_result_count: typeof e?.rawResultCount === "number" && e.rawResultCount >= 0 ? Math.floor(e.rawResultCount) : urls.length,
      domains,
    };
  });
  const afdRejections = (rejectedReasons ?? [])
    .filter((r) => r && (r.reason as ResearchRejectionReason) in REJECTION_LABELS && isAfdHost(diagnosticHost(r.url)))
    .map((r) => r.reason as ResearchRejectionReason);
  return {
    query_execution,
    afd_tracking: {
      query_executed: query_execution.some((e) => e.status === "executed" && /site:afd\.gov\.bd/i.test(e.query)),
      result_returned: (executions ?? []).some((e) => (e?.resultUrls ?? []).some((u) => isAfdHost(diagnosticHost(u)))),
      qualified: (qualifiedUrls ?? []).some((u) => isAfdHost(diagnosticHost(u))),
      rejection_reasons: [...new Set(afdRejections)].slice(0, 5),
    },
    rejected_source_count: (rejectedReasons ?? []).filter((r) => r && (r.reason as ResearchRejectionReason) in REJECTION_LABELS).length,
  };
}

// ---------- Phase 2 factuality guard (plain-answer paths, 2026-12-11) ----------
// The plain-answer paths (streaming + non-streaming) have NO search results,
// so an institution cited as a source or a scientific name stated has no
// verification behind it. These helpers detect exactly those two claim types
// and flag them as UNVERIFIED. They never block an answer and never declare
// anything verified — the caller appends a disclosure warning.
//
// Target incident: "বাংলাদেশের জাতীয় মাছ কী?" → মাহি + fabricated
// "Bangladesh Fish and Deer Research Institute (BDMA)", "কৃষি মন্ত্রণালয়",
// "কালের কণ্ঠ"/"দৈনিক আজ" as sources, with no URL or proof.
//
// Design notes (fail-closed, like the rest of this module):
// - A claim is SUPPORTED only when every token of the cited name appears
//   (whole-token, case-insensitive, Bangla trailing-ও clitic normalised)
//   in ONE provided source's url/title/content, AND the name has at least
//   one distinctive token. No sources (plain path) => every claim flagged.
// - Acronyms must match literally: "BDMA" is NOT supported by a source
//   that only mentions "BFRI". A shared generic word ("মন্ত্রণালয়",
//   "ministry") never supports a claim on its own.

export interface InstitutionClaim {
  /** The cited institution name as written in the reply. */
  institution: string;
  /** The sourcing verb/phrase that was matched (e.g. "বলেছে"). */
  verb: string;
  /** The sentence fragment containing the claim. */
  snippet: string;
}

export interface FactualityFlag {
  type: "institution" | "scientific-name";
  /** The claimed institution or scientific name. */
  text: string;
  /** Bangla explanation, used as one bullet of the warning. */
  detail: string;
}

export interface FactualityGuardResult {
  flags: FactualityFlag[];
  /** Bangla disclosure to append to the reply, or null when nothing flagged. */
  warning: string | null;
}

/** Bangla sourcing verbs (past tense; bare "বলে"/"জানায়" excluded — they
 *  also mean "called"/"says" in non-sourcing constructions like "একে X বলে"). */
const BN_SOURCE_VERBS = [
  "একই তথ্য দিয়েছেন",
  "একই তথ্য দিয়েছে",
  "তথ্য দিয়েছেন",
  "তথ্য দিয়েছে",
  "নিশ্চিত করেছেন",
  "নিশ্চিত করেছে",
  "প্রকাশ করেছেন",
  "প্রকাশ করেছে",
  "ঘোষণা করেছেন",
  "ঘোষণা করেছে",
  "দাবি করেছেন",
  "দাবি করেছে",
  "জানিয়েছেন",
  "জানিয়েছে",
  "বলেছেন",
  "বলেছে",
];

/** English sourcing verbs. */
const EN_SOURCE_VERBS = [
  "announced",
  "confirmed",
  "reported",
  "claimed",
  "stated",
  "noted",
  "said",
];

/** Words that are too generic to identify an institution on their own.
 *  A claim whose name has no token outside this set cannot be verified. */
const GENERIC_INSTITUTION_TOKENS = new Set([
  "বাংলাদেশ", "bangladesh", "জাতীয়", "national",
  "মন্ত্রণালয়", "ministry", "ইনস্টিটিউট", "institute",
  "অধিদপ্তর", "department", "দপ্তর", "office",
  "গবেষণা", "research", "বিভাগ", "division",
  "কমিশন", "commission", "বোর্ড", "board",
  "সংস্থা", "agency", "কেন্দ্র", "centre", "center",
  "বিশ্ববিদ্যালয়", "university", "কলেজ", "college",
  "দৈনিক", "daily", "পত্রিকা", "newspaper",
  "the", "of", "and", "ও", "এর", "এবং", "a", "an",
  "for", "in", "on", "to", "by", "with", "from", "at", "as", "per",
]);

/** Lowercase Latin words that are NOT a species epithet: prepositions,
 *  articles and common verbs, so "Department of", "Kantho reported" and
 *  "Agriculture announced" are never mistaken for a Latin binomial. */
const NON_EPITHET_WORDS = new Set([
  "of", "the", "and", "for", "in", "on", "to", "with", "from", "by", "at",
  "as", "is", "are", "was", "were", "be", "been", "being", "has", "have", "had",
  "it", "its", "this", "that", "these", "those", "an", "a", "or", "but",
  "not", "no", "per", "via", "under", "over", "between", "among",
  "said", "stated", "confirmed", "reported", "announced", "claimed", "noted",
  "told", "asked", "added", "wrote", "published", "found", "showed", "says",
  "say", "tells", "tell", "gives", "gave", "makes", "made", "takes", "took",
  "comes", "came", "goes", "went", "means", "meant", "includes", "included",
  "contains", "contained", "uses", "used", "shows", "provides", "provided",
  "offers", "offered", "began", "begins", "ended", "ends", "became", "becomes",
  "remains", "remained", "seems", "seemed", "appears", "appeared",
  "will", "would", "can", "could", "should", "may", "might", "must",
  "do", "does", "did", "done", "having",
  // Common English verbs (past/present) — "John discovered" and
  // "Smith invented" are people doing things, not Latin binomials.
  "discovered", "invented", "created", "founded", "established", "built",
  "designed", "developed", "introduced", "proposed", "suggested", "believed",
  "thought", "knew", "knows", "wanted", "needed", "worked", "lived", "died",
  "born", "grew", "studied", "taught", "wrote", "read", "spoke", "travelled",
  "traveled", "visited", "met", "saw", "heard", "watched", "played",
  "started", "finished", "continued", "stopped", "tried", "helped", "allowed",
  "called", "named", "titled", "known", "became", "become", "remained",
  "seemed", "appeared", "looked", "felt", "turned", "changed", "moved",
  "walked", "ran", "sat", "stood", "slept", "ate", "drank", "bought", "sold",
  "paid", "sent", "received", "gave", "took", "brought", "carried", "held",
  "kept", "left", "put", "set", "got", "gets", "getting", "makes", "making",
  "takes", "taking", "comes", "coming", "goes", "going",
]);

/** Words that cannot be a genus (sentence-start articles, pronouns and
 *  prepositions): "The scientific" is not a binomial. */
const GENUS_EXCLUSIONS = new Set([
  "the", "a", "an", "this", "that", "it", "he", "she", "they", "we", "you",
  "i", "in", "on", "at", "for", "from", "with", "by", "as", "and", "but",
  "or", "if", "when", "while", "of", "to",
]);

/** Strip a Bangla genitive suffix to recover the institution name.
 *  The suffix is written "ের" (vowel sign + র) after a consonant-final stem
 *  ("অধিদপ্তরের" -> "অধিদপ্তর"), "-এর" after a hyphenated Latin name
 *  ("BFRI-এর" -> "BFRI"), and "র" after a vowel-final stem ("ঢাকার" ->
 *  "ঢাকা"). A bare stem ending in "র" ("অধিদপ্তর") is left untouched. */
function stripGenitive(name: string): string {
  const n = (name ?? "").trim();
  if (n.endsWith("-এর")) return n.slice(0, -3);
  if (n.endsWith("এর")) return n.slice(0, -2);
  if (n.endsWith("ের")) return n.slice(0, -2);
  if (n.endsWith("র") && /[া ি ী ু ূ ো ৌ ে ৈ]/.test(n[n.length - 2] ?? "")) {
    return n.slice(0, -1);
  }
  return n;
}

function splitSentences(text: string): string[] {
  return (text ?? "")
    .split(/[।!?…\n]+|\.\s+(?=[A-Z\u0980-\u09FF"'(])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Normalise one token for matching: lowercase, strip punctuation, strip a
 *  trailing Bangla "ও" clitic ("আজও" -> "আজ"; "আলো" -> "আল" is harmless
 *  because matching is whole-token, so "আল" never equals "আলোচনা").
 *  The strip keeps combining marks (\p{M}): Bangla vowel signs (া, ো) and
 *  the nukta (য় = য + ়) are marks, and stripping them would mangle words
 *  ("মন্ত্রণালয়" -> "মন্ত্রণালয", "আলো" -> "আল"). */
function normaliseToken(token: string): string {
  let t = (token ?? "").toLowerCase().replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
  if (/[\u0980-\u09FF]/.test(t) && t.length > 2 && t.endsWith("ও")) t = t.slice(0, -1);
  return t;
}

function tokensOf(text: string): string[] {
  return (text ?? "").split(/[\s,;:"'()[\]{}<>]+/).map(normaliseToken).filter(Boolean);
}

/** Clean a raw institution-name candidate taken from before a sourcing verb:
 *  take the last comma segment (the subject sits closest to the verb), stop
 *  at the first object marker (accusative "-কে" words, demonstratives), and
 *  cap at 8 words. Returns "" when nothing usable remains. */
function cleanInstitutionName(raw: string): string {
  const segments = (raw ?? "").split(/[,;]/);
  let name = segments[segments.length - 1].trim();
  name = name.replace(/^(আর|এবং|তবে|কিন্তু|যেমন|এছাড়া|এছাড়াও|আবার|তাই|বর্ণিত|so|and|but|however|also|moreover)(?:[\s,，、:：—–-]+|$)/i, "");
  const words = name.split(/\s+/).filter(Boolean);
  const cut: string[] = [];
  for (const w of words) {
    // Object markers and sentence adverbs end the subject; the institution
    // name sits before them. ("আজ" is deliberately NOT a stop word: it is
    // part of names like "দৈনিক আজ".)
    if (/কে$/.test(w) || ["এ", "এই", "সেই", "ওই", "একই", "টি", "টা", "আবার", "এখন", "তখন", "তবে", "কিন্তু"].includes(w)) break;
    cut.push(w);
    if (cut.length >= 8) break;
  }
  return cut.join(" ").replace(/[.,;:'"]+$/g, "").trim();
}

/** Institution-indicating words (Bangla + English). A claimed subject must
 *  contain one of these (or a known acronym / known institution name) to
 *  count as an institution attribution. Phase 3B (F3): without this check
 *  ANY "X অনুযায়ী" subject was treated as an institution — including
 *  ordinary phrases like "আপনার পরিস্থিতি ও পছন্দ" (live false positive,
 *  2026-12-11, invalid-L2 attempt). Fabricated attributions still match:
 *  "কৃষি মন্ত্রণালয়" (মন্ত্রণালয়), "Bangladesh Fish and Deer Research
 *  Institute (BDMA)" (Institute + acronym), "BFRI" (acronym). */
const INSTITUTION_INDICATOR_WORDS = [
  "মন্ত্রণালয়", "অধিদপ্তর", "ইনস্টিটিউট", "বিশ্ববিদ্যালয়", "দপ্তর",
  "বিভাগ", "কমিশন", "বোর্ড", "সংস্থা", "কেন্দ্র", "গবেষণা", "একাডেমি",
  "পরিষদ", "ফাউন্ডেশন", "দৈনিক", "পত্রিকা", "কণ্ঠ", "সংবাদ", "আদালত",
  "সচিবালয়", "কর্তৃপক্ষ", "জাদুঘর", "ব্যাংক", "মন্ত্রীসভা",
  "institute", "ministry", "department", "university", "commission",
  "board", "agency", "centre", "center", "research", "academy", "council",
  "foundation", "court", "newspaper", "daily", "press", "museum", "library",
  "hospital", "bank", "authority", "secretariat", "association", "society",
];

/** Institution names with no indicator word in the name. */
const KNOWN_INSTITUTION_NAMES = ["জাতিসংঘ", "বিশ্বব্যাংক", "united nations", "world bank"];

/**
 * Does a claimed subject look like an institution (not ordinary language)?
 * True when it contains an institution-indicating word, a known institution
 * name, or a known-acronym token (2+ uppercase Latin letters: BFRI, BDMA).
 * Known limitation: a bare transliterated newspaper name with no indicator
 * ("Kaler Kantho reported") is not recognised — only its Bangla form
 * ("কালের কণ্ঠ", via "কণ্ঠ"/"দৈনিক") is.
 */
export function looksLikeInstitution(name: string): boolean {
  const lower = (name ?? "").toLowerCase();
  if (INSTITUTION_INDICATOR_WORDS.some((w) => lower.includes(w.toLowerCase()))) return true;
  if (KNOWN_INSTITUTION_NAMES.some((n) => lower.includes(n.toLowerCase()))) return true;
  for (const token of (name ?? "").split(/[\s,;:"'()[\]{}<>]+/).filter(Boolean)) {
    if (/^[A-Z]{2,}$/.test(token)) return true;
  }
  return false;
}

/** Add one claim. The name is kept whole on purpose: splitting on " ও " /
 *  " and " would also split real names that contain those words
 *  ("Bangladesh Fish and Deer Research Institute", "মৎস্য ও প্রাণিসম্পদ
 *  মন্ত্রণালয়"), producing wrong fragments. A joined name is flagged as
 *  one claim; the warning still names every institution in it. */
function pushClaim(
  claims: InstitutionClaim[],
  institution: string,
  verb: string,
  snippet: string,
): void {
  const cleaned = cleanInstitutionName(institution);
  // Phase 3B (F3): only institution-looking subjects become claims.
  // Ordinary language ("আপনার পরিস্থিতি ও পছন্দ অনুযায়ী") is not an
  // institution attribution and must not be flagged.
  if (cleaned.length >= 2 && looksLikeInstitution(cleaned)) claims.push({ institution: cleaned, verb, snippet });
}

/**
 * Find institution-as-source claims in a reply:
 *  - "X বলেছে / নিশ্চিত করেছে / জানিয়েছে / প্রকাশ করেছে / ঘোষণা করেছে /
 *     দাবি করেছে / তথ্য দিয়েছে" (Bangla)
 *  - "X-এর তথ্য অনুযায়ী / অনুসারে", "X অনুযায়ী / অনুসারে"
 *  - "X said / stated / confirmed / reported / announced / claimed / noted"
 *  - "according to X", "as per X"
 * Name extraction is heuristic (subject position); the guard is fail-closed,
 * so an imprecise name is still flagged rather than trusted.
 */
export function extractInstitutionClaims(reply: string): InstitutionClaim[] {
  const claims: InstitutionClaim[] = [];
  for (const sentence of splitSentences(reply)) {
    // Bangla: "X-এর/র তথ্য অনুযায়ী / অনুসারে" — the genitive suffix is
    // written "ের" after a consonant stem, "-এর" after a Latin name, and
    // "র" after a vowel stem; strip it to recover the institution name.
    const accordingMatch = sentence.match(
      /(.+?)\s+তথ্য\s+অনু(?:যায়ী|সারে)/,
    );
    if (accordingMatch) {
      pushClaim(claims, stripGenitive(accordingMatch[1]), "তথ্য অনুযায়ী", sentence);
    }
    // Bangla: "X অনুযায়ী / অনুসারে" (excluding the "তথ্য অনুযায়ী" case above,
    // which is deduped by institution name below).
    const plainAccording = sentence.match(/(.+?)\s+অনু(?:যায়ী|সারে)/);
    if (plainAccording && !/তথ্য\s*$/.test(plainAccording[1])) {
      pushClaim(claims, plainAccording[1], "অনুযায়ী", sentence);
    }
    // Bangla sourcing verbs: name is the subject before the verb.
    for (const verb of BN_SOURCE_VERBS) {
      const idx = sentence.indexOf(verb);
      if (idx <= 0) continue;
      pushClaim(claims, sentence.slice(0, idx), verb, sentence);
      break;
    }
    // English: "according to X" / "as per X".
    const enAccording = sentence.match(
      /(?:according to|as per)\s+([A-Z][A-Za-z .&'()-]{1,60}?)(?:,|\s+(?:said|stated|confirmed|reported|announced|claimed|noted|that|is|are|was|were)|\s*$|\.)/i,
    );
    if (enAccording) {
      pushClaim(claims, enAccording[1], "according to", sentence);
    }
    // English: "X <verb>" — name is the leading capitalised phrase.
    for (const verb of EN_SOURCE_VERBS) {
      const re = new RegExp(`^(.+?)\\b${verb}\\b`, "i");
      const m = sentence.match(re);
      if (!m) continue;
      const leading = m[1].trim();
      const words = leading.split(/\s+/).filter(Boolean);
      const kept: string[] = [];
      for (const w of words) {
        const isCapitalised = /^[A-Z\u0980-\u09FF]/.test(w);
        const isConnector = /^(of|the|and|for|&)$/i.test(w);
        if (isCapitalised || (kept.length > 0 && isConnector)) kept.push(w);
        else break;
      }
      // A lone "The"/"This"/"It" is not an institution.
      const name = kept.join(" ");
      if (/^(the|a|an|this|that|it|he|she|they|we|you|i)$/i.test(name)) continue;
      if (kept.length >= 1 && name.length >= 2) {
        pushClaim(claims, name, verb, sentence);
      }
      break;
    }
  }
  // Dedupe by normalised institution name (keep first occurrence).
  const seen = new Set<string>();
  return claims.filter((c) => {
    const key = tokensOf(c.institution).join(" ");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Find scientific names in a reply:
 *  (a) after an explicit label — "বৈজ্ঞানিক নাম X" / "scientific name is X";
 *  (b) a bare Latin binomial (Capitalised genus + lowercase species), with
 *      common English words excluded as the second word so "Department of"
 *      or "Ministry of Agriculture" is never mistaken for a binomial.
 * Single words ("Hilsa", "Mahseer", "Bangladesh") are common names, not
 * scientific names, and are not flagged by this helper.
 */
export function extractScientificNames(reply: string): string[] {
  const found: string[] = [];
  const text = reply ?? "";
  // (a) Explicit label.
  const labelRe =
    /(?:বৈজ্ঞানিক\s+নাম|scientific\s+name)\s*(?:is|হলো|হচ্ছে|:)?\s*([A-Z][a-z]+(?:\s+[a-z]+)?)/g;
  for (const m of text.matchAll(labelRe)) found.push(m[1].trim());
  // (b) Bare Latin binomial.
  const binomialRe = /\b([A-Z][a-z]{2,})\s+([a-z]{3,})\b/g;
  for (const m of text.matchAll(binomialRe)) {
    if (GENUS_EXCLUSIONS.has(m[1].toLowerCase())) continue;
    if (NON_EPITHET_WORDS.has(m[2].toLowerCase())) continue;
    found.push(`${m[1]} ${m[2]}`);
  }
  return [...new Set(found)];
}

/** Whole-token set of one source (url + title + content, normalised). */
function sourceTokenSet(source: EvidenceSource): Set<string> {
  const parts = [source.url ?? "", source.title ?? "", source.content ?? ""].join(" ");
  return new Set(tokensOf(parts));
}

/**
 * Is a cited name supported by the provided sources? Supported only when
 * the name has at least one distinctive token AND every token of the name
 * appears (whole-token, normalised) in ONE source. Empty sources => false.
 * This is a negative control: it can only fail to confirm, never verify.
 */
export function sourceSupportsName(name: string, sources: EvidenceSource[]): boolean {
  const nameTokens = tokensOf(name);
  if (nameTokens.length === 0) return false;
  if (!nameTokens.some((t) => !GENERIC_INSTITUTION_TOKENS.has(t))) return false;
  for (const source of sources ?? []) {
    const set = sourceTokenSet(source);
    if (nameTokens.every((t) => set.has(t))) return true;
  }
  return false;
}

/** One bullet of the warning, per flag. */
function flagDetail(flag: FactualityFlag): string {
  if (flag.type === "institution") {
    return `‘${flag.text}’-কে সূত্র হিসেবে উল্লেখ করা হয়েছে, কিন্তু এর পক্ষে কোনো URL বা নির্দিষ্ট প্রমাণ দেওয়া হয়নি।`;
  }
  return `‘${flag.text}’ বৈজ্ঞানিক নামটি কোনো যাচাইকৃত সূত্র ছাড়া দেওয়া হয়েছে।`;
}

/**
 * The Phase 2 factuality guard. Takes a plain-answer reply and the sources
 * the model was shown (empty in the plain paths) and flags every
 * institution-as-source claim and every scientific name that no provided
 * source supports. A claim accompanied by a URL is still flagged when the
 * URL itself is not among the provided sources — the URL is unverified.
 */
export function checkPlainAnswerFactuality(
  reply: string,
  sources: EvidenceSource[],
): FactualityGuardResult {
  const flags: FactualityFlag[] = [];
  for (const claim of extractInstitutionClaims(reply ?? "")) {
    if (!sourceSupportsName(claim.institution, sources ?? [])) {
      flags.push({ type: "institution", text: claim.institution, detail: "" });
    }
  }
  for (const name of extractScientificNames(reply ?? "")) {
    if (!sourceSupportsName(name, sources ?? [])) {
      flags.push({ type: "scientific-name", text: name, detail: "" });
    }
  }
  // Dedupe by (type, text); attach the detail text.
  const seen = new Set<string>();
  const unique = flags.filter((f) => {
    const key = `${f.type}|${f.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).map((f) => ({ ...f, detail: flagDetail(f) }));
  if (unique.length === 0) return { flags: [], warning: null };
  const warning =
    "\n\nসতর্কতা: এই উত্তরের নিচের দাবিগুলো যাচাই করা হয়নি:\n" +
    unique.map((f) => `- ${f.detail}`).join("\n") +
    "\nযাচাই না করে এগুলো সত্য হিসেবে গ্রহণ করবেন না।";
  return { flags: unique, warning };
}

// ---------- Phase 3A source-to-claim evidence mapping + river check ----------
// L4 requires every fact to carry its own evidence: a claim is only as good
// as the source passages that actually mention it. These helpers are
// negative controls only (like the rest of this module): they can FAIL a
// claim (no supporting passage) or flag an unevidenced river name, but they
// never upgrade anything to VERIFIED — keyword/token overlap is not proof.

export interface ClaimEvidence {
  /** One claim unit (sentence) of the reply. */
  claim: string;
  /** 1-based indices of the shown sources whose passage shares a checkable
   *  token with the claim. Empty means NO shown source backs this claim. */
  supportingSources: number[];
}

/**
 * Map every claim unit of a reply to the shown sources that mention it.
 * A claim with an empty supportingSources list is unevidenced — the reply
 * states something no provided source backs. Sentences with no checkable
 * tokens also map to [] (they cannot be judged, so they are not counted
 * as supported). This mapping is kept (not just computed) so the caller
 * can return it with the reply.
 */
export function mapClaimEvidence(reply: string, sources: EvidenceSource[]): ClaimEvidence[] {
  const input = reply ?? "";
  const units = input.split(/(?:[।!?]+\s*|\.\s+|\n+)/).map((u) => u.trim()).filter(Boolean);
  return units.map((claim) => {
    const supportingSources: number[] = [];
    for (let i = 0; i < (sources ?? []).length; i++) {
      if (passageSupportsClaim(claim, sources[i]?.content ?? "")) supportingSources.push(i + 1);
    }
    return { claim, supportingSources };
  });
}

/** Words that are not river names (demonstratives, articles, quantifiers,
 *  adjectives — Phase 3D: "নির্দিষ্ট নদীর" is an adjective phrase, not a
 *  river called নির্দিষ্ট; that was a live false positive on 2026-12-12). */
const NON_RIVER_WORDS = new Set([
  "এই", "সেই", "ওই", "একটি", "একটা", "কোনো", "সব", "প্রধান", "বড়", "ছোট",
  "নির্দিষ্ট", "বিভিন্ন", "অন্যান্য", "কয়েকটি", "কয়েকটা", "সবগুলো", "প্রতিটি",
  "মূল", "আসল", "নতুন", "পুরনো", "পুরানো", "বিখ্যাত", "গুরুত্বপূর্ণ",
  // Subjects/common nouns that precede an unnamed "নদীতে" ("ইলিশ নদীতে
  // প্রবেশ করে" names no river).
  "ইলিশ", "মাছ", "পানি", "জল", "সাগর", "সমুদ্র", "উপকূল", "তারা", "এটি",
  "এটা", "সেটা", "ওটা", "তিনি", "আমরা",
  // Phase 4A (live v38 false positives): interrogatives ("কোন নদী দিয়ে"
  // flagged a river called কোন), adverbs ("আবার নদীর দিকে"), and
  // postpositions/conjunctions that can precede an unnamed নদী.
  "কোন", "কী", "কে", "কারা", "কখন", "কোথায়", "কেন", "কীভাবে",
  "আবার", "এখন", "তখন", "এখানে", "সেখানে", "যেখানে", "ইত্যাদি",
  "দিয়ে", "থেকে", "পর্যন্ত", "মধ্যে", "জন্য", "সাথে", "সঙ্গে",
  "এবং", "আর", "তবে", "কিন্তু", "যেমন", "না", "নয়",
  "তাদের", "আমাদের", "তোমাদের", "যাদের",
  // Phase 4F (live v40 false positives): common words the list-walk and
  // comma step-over extracted as river names ("পরিচিত নদীগুলোর",
  // "সহ বহু নদীতে", "যদিও ... নদী", "পাওয়া যায়", "বৃহৎ নদী"), plus the
  // ়-variant of বড় and region nouns (অঞ্চলের, v39).
  "উপরের", "শাহাবাজপুর", "শাহবাজপুর", "কোনও", "কি", "শব্দটি", "শব্দের", "নাম", "নামের", "নামটি", "উল্লেখ", "উল্লেখের", "দাবি", "দাবিটি", "গণ্য", "হবে",
  "চ্যানেল", "বা", "এবং", "বাংলাদেশের", "বরং", "স্বতন্ত্র", "শাখা", "সরাসরি", "ধরণ", "মূলত", "থাকায়", "একই", "আলাদা", "সরকারী", "সরকারি", "স্থানীয়", "আঞ্চলিক", "জাতীয়", "আন্তর্জাতিক", "দেশীয়", "দীর্ঘতম", "প্রভৃতি", "নামক", "ধরনের", "অনেক", "কিছু", "সকল", "বৃহত্তম", "বৈশিষ্ট্যের", "বৈশিষ্ট্য", "যা", "জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগস্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর", "অবস্থিত", "সংশ্লিষ্ট", "হয়", "পরিচিত", "নিম্নলিখিত", "উল্লিখিত", "উল্লেখিত", "নিচের", "থাকা", "অবস্থায়", "অবস্থা", "যখন", "যখনই", "অন্য", "অন্যান্য", "একটি", "দুটি", "তিনটি", "চারটি", "পাঁচটি", "ছয়টি", "বহু", "যদিও", "যায়", "বৃহৎ", "বড়", "অঞ্চল", "অঞ্চলের",
  "এলাকা", "এলাকার", "সহ", "মাধ্যমে", "হিসেবে", "অনুযায়ী",
  "the", "a", "an", "this", "that", "these", "those", "some", "every", "main",
]);

/** Joined "Xনদী" tokens that are NOT river names (generic nouns). */
const JOINED_RIVER_EXCLUSIONS = new Set(["উপনদী", "শাখানদী"]);

/** Normalise a list item / joined token to the river name it denotes, or
 *  null when it cannot be a river name. Joined forms keep the full
 *  "Xনদী" spelling ("চন্দ্রনদী"); genitive endings are stripped. */
/** Phase 4A: inflection suffixes stripped before the stopword check, so
 *  "মাছগুলো" is recognised as মাছ (live v38 false positive) and "তাদের"
 *  as তারা. Longest first. Only the stopword test uses the stem; a real
 *  name keeps its original spelling. */
const RIVER_TOKEN_SUFFIXES = ["গুলোতে", "গুলোর", "গুলো", "দের", "টা", "টি", "কে"];

function riverNameFromToken(token: string): string | null {
  const t = (token ?? "").replace(/^\*+|\*+$/g, "");
  if (!t || NON_RIVER_WORDS.has(t.toLowerCase())) return null;
  for (const suffix of RIVER_TOKEN_SUFFIXES) {
    if (t.length > suffix.length && t.endsWith(suffix)) {
      const stem = t.slice(0, -suffix.length);
      if (NON_RIVER_WORDS.has(stem.toLowerCase())) return null;
      break;
    }
  }
  if (/^নদী/.test(t)) return null; // the river word itself is not a name
  if (/^rivers?$/i.test(t)) return null; // Phase 4A: "Meghna River and Padma River" list-walk took "River" as a name
  const joined = t.match(/^([\u0980-\u09FF]{2,})নদী(তে|র|পথ|গুলো|গুলোতে)?$/);
  if (joined) {
    const name = joined[1] + "নদী";
    if (JOINED_RIVER_EXCLUSIONS.has(name)) return null;
    if (NON_RIVER_WORDS.has(joined[1])) return null;
    return name;
  }
  // A locative ending ("উত্তরে নদী সম্পর্কে" — boilerplate, not a name)
  // is never a bare river name.
  if (/ে$/.test(t)) return null;
  if (/^[\u0980-\u09FF]{2,}$/.test(t)) {
    // Strip a genitive ending ("চন্দ্রনদীর" handled above; "মেঘনার" -> "মেঘনা"
    // only when the stem stays >= 2 chars and the token is not itself a
    // known name shape). Keep it conservative: only "র" after a vowel sign.
    return t;
  }
  if (/^[A-Z][a-z]{2,}$/.test(t)) return t;
  return null;
}

/**
 * Find river names mentioned in a reply:
 *  - Bangla: the word before "নদী" / "নদীপথ" / "নদীতে" (e.g. "মেঘনা নদী",
 *    "কাবুল নদীপথ").
 *  - Joined forms "Xনদী" as one token (e.g. "চন্দ্রনদী", "শ্রীনদী",
 *    "চন্দ্রনদীর সংযোগস্থল"). Generic nouns ("উপনদী", tributary) excluded.
 *  - Comma lists ending in a river word (Phase 3D, live L4 miss):
 *    "মেঘনা, সাপদা, চন্দ্রনদী, শ্রীনদী, সাগরদিয়া, এবং ফেনী নদী" — every
 *    list item is a river claim, not only the last one before "নদী".
 *  - Confluence constructions "X ও Y-এর সংযোগস্থল" (both X and Y) and
 *    English "confluence of X and Y".
 *  - English: the capitalised word before "River"/"river" (e.g. "Meghna River"),
 *    including comma lists ("Meghna, Padma and Jamuna rivers").
 * Returns deduped names. A name is only a name — whether it is true for the
 * claim is decided by checkRiverClaims against the sources.
 */
export function extractRiverMentions(reply: string): string[] {
  const text = reply ?? "";
  const found: string[] = [];
  const add = (name: string | null) => {
    if (name && !found.includes(name)) found.push(name);
  };
  // Tokenise keeping commas as their own tokens so list structure survives.
  const tokens = text
    .replace(/,/g, " , ")
    .split(/[\s;:."'()[\]{}<>।!?…*]+/)
    .filter(Boolean);
  const isBanglaRiverWord = (w: string) => /^নদী/.test(w) && !JOINED_RIVER_EXCLUSIONS.has(w.replace(/(তে|র|পথ|গুলো|গুলোতে)$/, ""));
  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i];
    // Joined form as a standalone token ("চন্দ্রনদী", "শ্রীনদীতে").
    if (/^[\u0980-\u09FF]{2,}নদী(তে|র|পথ|গুলো|গুলোতে)?$/.test(w) && !/^নদী/.test(w)) {
      add(riverNameFromToken(w));
      continue;
    }
    const banglaAnchor = isBanglaRiverWord(w);
    const englishAnchor = /^rivers?$/i.test(w) && i > 0 && /^[A-Z]/.test(tokens[i - 1]);
    if (!banglaAnchor && !englishAnchor) continue;
    if (i === 0) continue;
    let anchorIdx = i - 1;
    let name: string | null = null;
    // Phase 4N: keep the spaced compound "আন্ধার মানিক" intact so the
    // existing source alias can validate it; standalone "মানিক" remains
    // subject to normal source-evidence checking.
    if (
      banglaAnchor &&
      anchorIdx > 0 &&
      tokens[anchorIdx - 1] === "আন্ধার" &&
      /^মানিক(?:ের|ে|র)?$/.test(tokens[anchorIdx])
    ) {
      name = "আন্ধার মানিক";
      anchorIdx -= 1;
    } else {
      name = riverNameFromToken(tokens[anchorIdx]);
    }
    if (!name && banglaAnchor) {
      // Phase 4A recall: "পশুর, মধুমতি, গোরাই ইত্যাদি ছোট নদী" — an
      // adjective (ছোট/বড়/প্রধান) and/or ইত্যাদি sits between the comma
      // list and the anchor, which used to stop the walk entirely and let
      // list names escape the guard. Step over ইত্যাদি + adjective, or a
      // bare adjective after a comma list, then walk as usual.
      if (tokens[anchorIdx - 1] === "ইত্যাদি" && tokens[anchorIdx - 2]) {
        anchorIdx = anchorIdx - 2;
        name = riverNameFromToken(tokens[anchorIdx]);
      } else if (tokens[anchorIdx - 2] === "," && tokens[anchorIdx - 1]) {
        anchorIdx = anchorIdx - 1;
        name = riverNameFromToken(tokens[anchorIdx]);
      }
    }
    if (!name) continue;
    if (banglaAnchor && !/^[\u0980-\u09FF]/.test(name)) continue;
    if (englishAnchor && !/^[A-Z]/.test(name)) continue;
    add(name);
    // Comma-list walk backwards from the anchor name:
    //   "A, B, এবং C নদী" / "A, B and C rivers"
    let k = anchorIdx;
    for (;;) {
      // "..., X" directly before current item
      if (tokens[k - 1] === "," && tokens[k - 2]) {
        const item = riverNameFromToken(tokens[k - 2]);
        if (!item) break;
        add(item);
        k = k - 2;
        continue;
      }
      // "X এবং/ও/and <current>" (with or without a comma before the
      // connector: "সাগরদিয়া, এবং ফেনী" and "কাবুল এবং ফেনী" both occur)
      if (tokens[k - 1] === "এবং" || tokens[k - 1] === "ও" || /^and$/i.test(tokens[k - 1] ?? "")) {
        const itemIdx = tokens[k - 2] === "," ? k - 3 : k - 2;
        const item = tokens[itemIdx] ? riverNameFromToken(tokens[itemIdx]) : null;
        if (!item) break;
        add(item);
        k = itemIdx;
        continue;
      }
      break;
    }
  }
  // Confluence constructions: "X ও Y-এর সংযোগস্থল" / "X ও Yর সংযোগস্থল".
  const confRe = /([\u0980-\u09FF]{2,})\s+ও\s+([\u0980-\u09FF]{2,}?)(?:ের|র)\s+সংযোগস্থল/g;
  let m: RegExpExecArray | null;
  while ((m = confRe.exec(text)) !== null) {
    add(riverNameFromToken(m[1]));
    add(riverNameFromToken(m[2]));
  }
  const confEnRe = /confluence of ([A-Z][a-z]{2,}) and ([A-Z][a-z]{2,})/g;
  while ((m = confEnRe.exec(text)) !== null) {
    add(m[1]);
    add(m[2]);
  }
  return found;
}

export interface RiverClaimFlag {
  river: string;
  detail: string;
}

export interface RiverCheckResult {
  flags: RiverClaimFlag[];
  /** Bangla disclosure to append to the reply, or null when nothing flagged. */
  warning: string | null;
}

/**
 * L4 river check: every river name in the reply must appear in at least one
 * shown source (url/title/content, case-insensitive substring — Bangla river
 * names inflect, e.g. "কাবুলে" contains "কাবুল"). A river mentioned in NO
 * source is flagged as UNVERIFIED — this is what stops an irrelevant river
 * (e.g. Kabul) being presented as a hilsa migration route without evidence.
 * A river that IS in a source is not flagged (presence is not proof, only
 * the absence is flagged — fail-closed, like the rest of this module).
 *
 * Script aliases: a Bangla river name must match a Latin-script source and
 * vice versa (Tavily snippets are often in English while the reply is in
 * Bangla). A small explicit alias table for the rivers relevant to hilsa
 * covers this; a river with no alias entry matches only by its own spelling.
 */
const RIVER_NAME_ALIASES: Record<string, string[]> = {
  "মেঘনা": ["meghna"],
  "meghna": ["মেঘনা"],
  "পদ্মা": ["padma"],
  "padma": ["পদ্মা"],
  "যমুনা": ["jamuna"],
  "jamuna": ["যমুনা"],
  "টেন্টুলিয়া": ["tentulia"],
  "tentulia": ["টেন্টুলিয়া"],
  "কাবুল": ["kabul"],
  "kabul": ["কাবুল"],
  "গঙ্গা": ["ganges", "ganga"],
  "ganges": ["গঙ্গা"],
  "ganga": ["গঙ্গা"],
  "ব্রহ্মপুত্র": ["brahmaputra"],
  "brahmaputra": ["ব্রহ্মপুত্র"],
  "সুরমা": ["surma"],
  "surma": ["সুরমা"],
  "কুশিয়ারা": ["kushiyara"],
  "kushiyara": ["কুশিয়ারা"],
  // Phase 3D: correct transliterations must not false-flag (live L4:
  // আয়েয়ারওয়াদি was flagged although the ScienceDirect source is about
  // the Ayeyarwady River).
  "আয়েয়ারওয়াদি": ["ayeyarwady", "irrawaddy"],
  "আন্ধারমানিক": ["andharmanik", "andhar manik", "andarmanik", "andharmanick"],
  "টেটুলিয়া": ["tetulia", "তেতুলিয়া"],
  "তেতুলিয়া": ["tetulia", "টেটুলিয়া"],
  "দাহুক": ["dahuk"],
  "তেটুলিয়া": ["tetulia"],
  "ইলশা": ["ilsha", "ilish"],
  "tetulia": ["টেটুলিয়া", "তেতুলিয়া"],
  "আন্ধার মানিক": ["andharmanik", "andhar manik"],
  "andharmanik": ["আন্ধারমানিক", "আন্ধার মানিক", "andhar manik"],
  "মানিক": ["manik"],
  "manik": ["মানিক"],
  "ayeyarwady": ["আয়েয়ারওয়াদি"],
  "irrawaddy": ["আয়েয়ারওয়াদি"],
  "ফেনী": ["feni"],
  "feni": ["ফেনী"],
  "তেঁতুলিয়া": ["tentulia"],
  "কর্ণফুলী": ["karnafuli", "karnaphuli"],
  "karnafuli": ["কর্ণফুলী"],
  "karnaphuli": ["কর্ণফুলী"],
  "হালদা": ["halda"],
  "halda": ["হালদা"],
  "পায়রা": ["payra"],
  "payra": ["পায়রা"],
  "মহানদী": ["mahanadi"],
  "mahanadi": ["মহানদী"],
};

/** Match a complete river name, not an arbitrary substring in a longer compound. */
function hasWholeNameEvidence(haystack: string, spelling: string, candidate: string): boolean {
  const escaped = (spelling ?? "").trim().split(/\s+/)
    .map((part) => [...part].map((ch) => ".+*?^$()|[]{}\\-".includes(ch) ? "\\" + ch : ch).join(""))
    .join("\\s+");
  if (!escaped) return false;
  const re = new RegExp(
    "(?<![\\p{L}\\p{M}\\p{N}])" + escaped + "(?![\\p{L}\\p{M}\\p{N}])",
    "giu",
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(haystack)) !== null) {
    // Phase 4O relevance: a place-name mention (e.g. "Tetulia Upazila")
    // is not evidence for a river of the same name.
    const after = haystack.slice(match.index + match[0].length);
    if (/^\s*(?:upazila|উপজেলা|district|জেলা|town|শহর)\b/iu.test(after)) continue;
    if (/^(?:মানিক|manik)$/iu.test((candidate ?? "").trim())) {
      const before = haystack.slice(0, match.index);
      if (/(?:আন্ধার|andhar)[\s-]*$/iu.test(before)) continue;
    }
    return true;
  }
  return false;
}

export function checkRiverClaims(reply: string, sources: EvidenceSource[]): RiverCheckResult {
  const haystack = (sources ?? [])
    .map((s) => `${s.url ?? ""} ${s.title ?? ""} ${s.content ?? ""}`)
    .join("\n")
    .toLowerCase();
  const flags: RiverClaimFlag[] = [];
  for (const river of extractRiverMentions(reply ?? "")) {
    const spellings = [river.toLowerCase(), ...(RIVER_NAME_ALIASES[river.toLowerCase()] ?? [])];
    if (spellings.some((sp) => hasWholeNameEvidence(haystack, sp, river))) continue;
    flags.push({
      river,
      detail: `‘${river}’ নদীর উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই দাবিটি যাচাই করা হয়নি।`,
    });
  }
  // Phase 4O: distinguish an officially classified channel from a river.
  const shahbazpurName = "(?:শাহাবাজপুর|শাহবাজপুর|shahabazpur|shahbazpur)";
  const shahbazpurAssertion = new RegExp(
    shahbazpurName + "(?:\\s+(?:একটি|এক|নাম|হল|হলো|হয়|is|a|an)){0,4}\\s+(?:নদী(?![\\u0980-\\u09FF])|river\\b)(?!\\s*(?:নয়|না|নেই|হয়নি|not\\b))",
    "i",
  ).test(reply ?? "");
  const shahbazpurIsChannel = new RegExp(shahbazpurName + "\\s+(?:channel|চ্যানেল)", "i").test(haystack);
  const shahbazpurIsListedAsRiver = new RegExp(shahbazpurName + "\\s+(?:river|নদী)", "i").test(haystack);
  if (shahbazpurAssertion && !shahbazpurIsListedAsRiver) {
    // Remove the generic missing-name warning for this known waterway; its
    // more precise river-vs-channel classification below replaces it.
    for (let i = flags.length - 1; i >= 0; i--) {
      if (/^(?:শাহাবাজপুর|শাহবাজপুর|shahabazpur|shahbazpur)$/i.test(flags[i].river)) flags.splice(i, 1);
    }
    flags.push({
      river: "শাহাবাজপুর",
      detail: shahbazpurIsChannel
        ? "সরকারি উৎসে ‘Shahbazpur Channel’ হিসেবে শ্রেণিবদ্ধ; প্রদত্ত উৎসে এটিকে নদী হিসেবে সমর্থন করা হয়নি।"
        : "প্রদত্ত উৎসে ‘শাহাবাজপুর’কে নদী হিসেবে শনাক্ত বা সমর্থন করা হয়নি।",
    });
  }
  if (flags.length === 0) return { flags: [], warning: null };
  const warning =
    "\n\nসতর্কতা: এই উত্তরে নদী সম্পর্কে নিচের দাবিগুলো যাচাই করা হয়নি:\n" +
    flags.map((f) => `- ${f.detail}`).join("\n") +
    "\nযাচাই না করে এগুলো সত্য হিসেবে গ্রহণ করবেন না।";
  return { flags, warning };
}

// ---------- Phase 3D (C): month/season claim guard ----------
// Live L4 (2026-12-12, v37): the reply claimed the hilsa breeding season
// is "মার্চ থেকে জুন" although a qualified peak-breeding-season paper was
// among the sources. No deterministic check existed for month claims.
// Rule (fail-closed, disclosure only, like the river guard): every month
// named in the reply must appear — by Bangla name or English alias — in at
// least one qualified source's url/title/content. An unsupported month is
// flagged UNVERIFIED. The guard NEVER asserts the correct season itself;
// presence in a source is not proof, only absence is flagged.
//
// False-positive care:
// - Bangla month stems match with a small suffix whitelist (ে/র/তে/য়/য়ে
//   after vowel-ending months) so "জুনে" matches but "মেয়ে" (girl) does
//   not match "মে".
// - English months must be capitalised ("May" the month, not "may" the
//   verb) and support is checked with word boundaries so "oct" inside
//   "doctor" cannot support October.

export interface MonthClaimFlag {
  /** Month name as written in the reply (first occurrence). */
  month: string;
  detail: string;
}

export interface MonthCheckResult {
  flags: MonthClaimFlag[];
  warning: string | null;
}

/** [Bangla spellings, English spellings] per month, January first. */
const MONTH_ALIASES: Array<{ bn: string[]; en: string[] }> = [
  { bn: ["জানুয়ারি", "জানুয়ারী"], en: ["january", "jan"] },
  { bn: ["ফেব্রুয়ারি", "ফেব্রুয়ারী"], en: ["february", "feb"] },
  { bn: ["মার্চ"], en: ["march", "mar"] },
  { bn: ["এপ্রিল"], en: ["april", "apr"] },
  { bn: ["মে"], en: ["may"] },
  { bn: ["জুন"], en: ["june", "jun"] },
  { bn: ["জুলাই"], en: ["july", "jul"] },
  { bn: ["আগস্ট"], en: ["august", "aug"] },
  { bn: ["সেপ্টেম্বর"], en: ["september", "sep", "sept"] },
  { bn: ["অক্টোবর"], en: ["october", "oct"] },
  { bn: ["নভেম্বর"], en: ["november", "nov"] },
  { bn: ["ডিসেম্বর"], en: ["december", "dec"] },
];

export interface MonthMention {
  /** 1-12. */
  month: number;
  /** As written in the reply. */
  text: string;
}

/** Every distinct month named in the reply (Bangla or English), in order. */
export function extractMonthMentions(reply: string): MonthMention[] {
  const text = reply ?? "";
  const found = new Map<number, string>();
  MONTH_ALIASES.forEach((aliases, idx) => {
    const month = idx + 1;
    for (const bn of aliases.bn) {
      // Stem + optional inflection suffix, not preceded by a Bangla letter.
      // "য়ে" is allowed only after vowel-ending months (জুলাইয়ে) so that
      // "মেয়ে" never matches "মে".
      const vowelEnding = /[ািীুূেৈোৌ]$/.test(bn) || bn.endsWith("ই");
      const suffix = vowelEnding ? "(?:য়ে|য়|তে|র|ে)?" : "(?:তে|র|ে)?";
      const re = new RegExp(`(?<![\\u0980-\\u09FF])(${bn})${suffix}(?![\\u0980-\\u09FF])`);
      const m = text.match(re);
      if (m) {
        if (!found.has(month)) found.set(month, m[1]);
        break;
      }
    }
    if (found.has(month)) return;
    for (const en of aliases.en) {
      const cap = en.charAt(0).toUpperCase() + en.slice(1);
      const re = new RegExp(`\\b(${cap})\\b`);
      const m = text.match(re);
      if (m) {
        found.set(month, m[1]);
        break;
      }
    }
  });
  return [...found.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([month, text]) => ({ month, text }));
}

function monthSupported(month: number, haystack: string): boolean {
  const aliases = MONTH_ALIASES[month - 1];
  if (!aliases) return false;
  for (const bn of aliases.bn) {
    // Boundary-aware: "মে" inside "মেঘনা" must not support May.
    const vowelEnding = /[ািীুূেৈোৌ]$/.test(bn) || bn.endsWith("ই");
    const suffix = vowelEnding ? "(?:য়ে|য়|তে|র|ে)?" : "(?:তে|র|ে)?";
    if (new RegExp(`(?<![\\u0980-\\u09FF])${bn}${suffix}(?![\\u0980-\\u09FF])`).test(haystack)) return true;
  }
  for (const en of aliases.en) {
    if (new RegExp(`\\b${en}\\b`).test(haystack)) return true;
  }
  return false;
}

export function checkMonthClaims(reply: string, sources: EvidenceSource[]): MonthCheckResult {
  const haystack = (sources ?? [])
    .map((s) => `${s.url ?? ""} ${s.title ?? ""} ${s.content ?? ""}`)
    .join("\n")
    .toLowerCase();
  const flags: MonthClaimFlag[] = [];
  for (const mention of extractMonthMentions(reply ?? "")) {
    if (monthSupported(mention.month, haystack)) continue;
    flags.push({
      month: mention.text,
      detail: `‘${mention.text}’ মাসের উল্লেখ কোনো প্রদত্ত উৎসে পাওয়া যায়নি — এই সময়-সংক্রান্ত দাবিটি যাচাই করা হয়নি।`,
    });
  }
  if (flags.length === 0) return { flags: [], warning: null };
  const warning =
    "\n\nসতর্কতা: এই উত্তরে মাস/মৌসুম সম্পর্কে নিচের দাবিগুলো যাচাই করা হয়নি:\n" +
    flags.map((f) => `- ${f.detail}`).join("\n") +
    "\nযাচাই না করে এগুলো সত্য হিসেবে গ্রহণ করবেন না।";
  return { flags, warning };
}

// ---------- Phase 3D (A+B): model downgrade observability + fail-closed
// hard/research model policy ----------
// Live L4 (2026-12-12, v37): route was hard (shouldSearchWeb => hard), so
// the answer should have come from the big model, yet the final model was
// the fast 20B — a silent fallback downgrade, and the response carried no
// reason. MD chose fail-closed (option 1): a hard/research answer is never
// generated by the small model; one transient retry of the big model is
// allowed, then a sources-only UNVERIFIED answer. These pure helpers hold
// the retry decision and the evidence fields so both are unit-testable
// without live provider calls.

export interface ModelFailure {
  stage: "initial" | "followup";
  status: number;
  message: string;
}

export interface ModelObservability {
  route: "simple" | "hard";
  initial_model: string | null;
  followup_model: string | null;
  /** Stage-prefixed, redacted failure reasons, or null when none. */
  fallback_reason: string | null;
  /** True only when a hard/research answer was generated by a model other
   *  than the route's hard model (must stay false under fail-closed). */
  downgraded: boolean;
}

export function buildModelObservability(input: {
  route: "simple" | "hard";
  initialModel: string | null;
  followupModel: string | null;
  initialFailure: ModelFailure | null;
  followupFailure: ModelFailure | null;
  downgraded: boolean;
}): ModelObservability {
  const describe = (f: ModelFailure | null): string | null => {
    if (!f) return null;
    const msg = redactSecretShapes(String(f.message ?? ""))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    return `${f.stage}: status ${f.status}${msg ? ` — ${msg}` : ""}`;
  };
  const reasons = [describe(input.initialFailure), describe(input.followupFailure)]
    .filter((r): r is string => r !== null);
  return {
    route: input.route,
    initial_model: input.initialModel,
    followup_model: input.followupModel,
    fallback_reason: reasons.length ? reasons.join("; ") : null,
    downgraded: input.downgraded,
  };
}

/** Longest Retry-After wait allowed for the one hard-model retry. */
export const HARD_RETRY_MAX_WAIT_SECONDS = 15;
/** Request-age budget: a retry may only start if wait + reserve for the
 *  retried call still fits inside this budget from request start. */
export const HARD_RETRY_DEADLINE_MS = 75_000;
export const HARD_RETRY_RESERVE_MS = 25_000;

/**
 * Parse a provider Retry-After hint (seconds) from an error message.
 * Groq formats: "try again in 6.6525s" / "try again in 4m16.608s".
 * Returns 0 when no valid hint within the cap exists — an absent or
 * unreasonably long hint means NO retry (never guess a wait).
 */
export function parseRetryAfterSeconds(message: string, capSeconds = HARD_RETRY_MAX_WAIT_SECONDS): number {
  const msg = message ?? "";
  const minute = msg.match(/try again in (\d+)m([\d.]+)s/i);
  if (minute) {
    const value = Number(minute[1]) * 60 + Number(minute[2]);
    return Number.isFinite(value) && value > 0 && value <= capSeconds ? Math.ceil(value) : 0;
  }
  const seconds = msg.match(/try again in ([\d.]+)s/i);
  if (!seconds) return 0;
  const value = Number(seconds[1]);
  return Number.isFinite(value) && value > 0 && value <= capSeconds ? Math.ceil(value) : 0;
}

export interface HardRetryDecision {
  retry: boolean;
  waitSeconds: number;
  reason: string;
}

/**
 * The one-retry rule for the hard model (Phase 3D B, fail-closed):
 * retry exactly once, only on a transient failure (429/503) carrying a
 * valid short Retry-After, and only while the request deadline budget
 * still fits the wait plus a reserve for the retried call. Anything else
 * (non-transient, no/long Retry-After, deadline risk, already retried)
 * means no retry — the caller then fails closed (sources-only for
 * research, honest error otherwise), never a small-model answer.
 */
export function decideHardModelRetry(input: {
  status: number;
  message: string;
  elapsedMs: number;
  alreadyRetried: boolean;
}): HardRetryDecision {
  if (input.alreadyRetried) {
    return { retry: false, waitSeconds: 0, reason: "already_retried" };
  }
  if (input.status !== 429 && input.status !== 503) {
    return { retry: false, waitSeconds: 0, reason: "non_transient_status" };
  }
  const waitSeconds = parseRetryAfterSeconds(input.message);
  if (waitSeconds <= 0) {
    return { retry: false, waitSeconds: 0, reason: "no_valid_retry_after" };
  }
  if (input.elapsedMs + waitSeconds * 1000 + HARD_RETRY_RESERVE_MS > HARD_RETRY_DEADLINE_MS) {
    return { retry: false, waitSeconds: 0, reason: "deadline_budget" };
  }
  return { retry: true, waitSeconds, reason: "transient_with_retry_after" };
}

/**
 * Which Groq models may generate the initial answer, in order.
 * Phase 3D (B, fail-closed): hard/research = the hard model ONLY (one
 * transient retry of the same model is decided separately). Simple route
 * keeps the existing fast-first two-model fallback unchanged.
 */
export function planInitialModels(input: {
  route: "simple" | "hard";
  hardOrResearch: boolean;
  hardModel: string;
  fastModel: string;
}): string[] {
  const first = input.route === "simple" ? input.fastModel : input.hardModel;
  if (input.hardOrResearch) return [input.hardModel];
  const second = input.route === "simple" ? input.hardModel : input.fastModel;
  return first === second ? [first] : [first, second];
}

/**
 * Which Groq models may generate the research follow-up answer, in order.
 * Hard/research: the hard model only — never the small model, whatever
 * model produced the initial turn. Otherwise: initial model first, then
 * the other Groq model (existing behaviour).
 */
export function planFollowupGroqModels(input: {
  hardOrResearch: boolean;
  hardModel: string;
  initialModel: string;
  fastModel: string;
}): string[] {
  if (input.hardOrResearch) return [input.hardModel];
  const other = input.initialModel === input.fastModel ? input.hardModel : input.fastModel;
  return other === input.initialModel ? [input.initialModel] : [input.initialModel, other];
}

/** Phase 4G: remove unsupported citation markers ("[n]" and
 *  "[n](https://...)") from a reply so they cannot read as proof.
 *  Supported citations are untouched; "[1]" never matches "[12]"
 *  because the closing bracket is part of the pattern. The Bengali
 *  disclosure naming the removed numbers is appended by the caller. */
export function stripUnsupportedCitations(
  text: string,
  unsupported: number[],
  unsupportedUrls: string[] = [],
): string {
  let out = text ?? "";
  for (const n of unsupported ?? []) {
    out = out
      .replace(new RegExp(`\\[${n}\\]\\(https?://[^)\\s]+\\)`, "g"), "")
      .replace(new RegExp(`\\[${n}\\]`, "g"), "")
      .replace(new RegExp(`\\u3010${n}\\u3011`, "g"), "");
  }
    for (const u of unsupportedUrls ?? []) {
    const esc = u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`\\u3010(?:\\d+\\u2020)?${esc}\\u3011`, "g"), "");
  }
  return out;
}
