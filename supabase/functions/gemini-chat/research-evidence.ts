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

function extractUrls(text: string): string[] {
  const found: string[] = [];
  for (const m of (text ?? "").matchAll(/https?:\/\/[^\s)"'\]>]+/g)) {
    // Strip trailing prose punctuation the model may have glued onto a URL.
    found.push(m[0].replace(/[.,;:!?]+$/, ""));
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

const REJECTION_LABELS: Record<ResearchRejectionReason, string> = {
  malformed_url: "ভুল URL",
  non_https: "অসুরক্ষিত (http) লিংক",
  untrusted_host: "অনির্ভরযোগ্য host (উইকিপিডিয়া/ব্লগ/অ্যাগ্রিগেটর ধরনের)",
  thin_excerpt: "অপর্যাপ্ত excerpt (৮০ অক্ষরের কম)",
  irrelevant_excerpt: "প্রশ্নের সঙ্গে অপ্রাসঙ্গিক excerpt",
  duplicate_publisher: "একই publisher-এর পুনরাবৃত্তি",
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
export function shouldRetrySearch(sufficient: boolean, attempts: number, maxAttempts = MAX_RESEARCH_SEARCHES): boolean {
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
