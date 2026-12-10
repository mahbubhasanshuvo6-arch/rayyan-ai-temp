// Deterministic chat policy helpers shared by the Edge Function and tests.

const LIVE_INFO_PATTERN = /(?:আজ|আজকে|আজকের|এখন|এখনকার|সাম্প্রতিক|সর্বশেষ|খবর|সংবাদ|লাইভ|বর্তমান|এই মুহূর্তে|এই সপ্তাহে|এই মাসে|গতকাল|আপডেট|হালনাগাদ|আবহাওয়া|দাম|মূল্য|২০২[৬৭])|\b(?:today|latest|current|recent|news|breaking|live|update|this week|this month|weather|price|202[67])\b/i;
const EXPLICIT_RESEARCH_PATTERN = /(?:ওয়েবে খুঁজে|ইন্টারনেটে খুঁজে|সার্চ কর|সূত্র দাও|তথ্যসূত্র|যাচাই কর|ফ্যাক্ট.?চেক|গবেষণা কর|search (?:the )?web|look up|find sources|cite sources|fact.?check|research this)/i;
const SPECIFIC_FACT_PATTERN = /(?:ইতিহাস|ঐতিহাসিক|কবে|কোন সালে|কত সালে|কে (?:প্রথম|প্রতিষ্ঠা|আবিষ্কার)|কারা (?:প্রতিষ্ঠা|আবিষ্কার)|জন্মসাল|মৃত্যুসাল|ঘটনার তারিখ|নির্বাচন(?:ের)?(?: ফলাফল)?|ফলাফল|মুক্তিযুদ্ধ|chronology|historical|history|what year|which year|who (?:founded|invented|discovered|was the first)|date of|when did)/i;
const CREATIVE_PATTERN = /(?:গল্প লিখ|একটা গল্প|ছোট গল্প|কল্পকাহিনি|কবিতা লিখ|ছড়া লিখ|উপন্যাসের অংশ|write (?:me )?(?:a |an )?(?:story|poem|fiction)|creative writing|make up a story)/i;

/** True only when live lookup is explicitly requested or materially needed. */
export function shouldSearchWeb(message: string): boolean {
  const value = (message ?? "").trim();
  if (!value) return false;
  if (EXPLICIT_RESEARCH_PATTERN.test(value)) return true;
  if (CREATIVE_PATTERN.test(value)) return false;
  if (LIVE_INFO_PATTERN.test(value) || SPECIFIC_FACT_PATTERN.test(value)) return true;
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
const TRUSTED_RESEARCH_DOMAINS = [
  "banglapedia.org", "muktijuddho.org", "armyupress.army.mil",
  "supremecourt.gov.bd", "museum.cu.ac.bd", "britannica.com",
  "jstor.org", "loc.gov", "archives.gov", "un.org", "unesco.org",
  "icj-cij.org", "oxfordreference.com", "cambridge.org",
];
const TWO_LEVEL_PUBLIC_SUFFIXES = new Set([
  "ac.bd", "edu.bd", "gov.bd", "org.bd", "com.bd",
  "ac.uk", "edu.au", "gov.au", "com.au", "org.uk", "gov.uk",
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

function isTrustedResearchHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (TRUSTED_RESEARCH_DOMAINS.some((domain) => host === domain || host.endsWith("." + domain))) return true;
  if (/\.gov(?:\.[a-z]{2})?$/.test(host)) return true;
  if (/\.edu(?:\.[a-z]{2})?$/.test(host)) return true;
  if (/\.ac\.[a-z]{2,}$/.test(host)) return true;
  if (/\.mil$/.test(host) || /\.int$/.test(host)) return true;
  return false;
}

/**
 * Count distinct accountable publisher domains, not URLs or subdomains.
 * Search snippets are evidence leads only; this does not prove every claim.
 */
export function assessResearchSources<T extends { url: string; content?: string }>(sources: T[]) {
  const qualifiedSources: T[] = [];
  const independentDomains: string[] = [];
  const seen = new Set<string>();
  const rejectedSources: T[] = [];

  for (const source of Array.isArray(sources) ? sources : []) {
    let parsed: URL;
    try {
      parsed = new URL(source.url);
    } catch {
      rejectedSources.push(source);
      continue;
    }
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
    const content = typeof source.content === "string" ? source.content.trim() : "";
    if (parsed.protocol !== "https:" || !host || !isTrustedResearchHost(host) || content.length < 80) {
      rejectedSources.push(source);
      continue;
    }
    const domain = researchRegistrableDomain(host);
    if (seen.has(domain)) {
      rejectedSources.push(source);
      continue;
    }
    seen.add(domain);
    independentDomains.push(domain);
    qualifiedSources.push(source);
  }

  return {
    qualifiedSources,
    rejectedSources,
    independentDomains,
    independentSourceCount: independentDomains.length,
    sufficient: independentDomains.length >= 2,
    status: independentDomains.length >= 2
      ? "TWO_INDEPENDENT_INSTITUTIONAL_DOMAINS_FOUND_CLAIM_SUPPORT_NOT_MACHINE_VERIFIED"
      : "INSUFFICIENT_INDEPENDENT_INSTITUTIONAL_SOURCES",
  } as const;
}
