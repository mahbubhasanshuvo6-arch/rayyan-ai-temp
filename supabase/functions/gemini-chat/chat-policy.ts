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
  const minute = (message ?? "").match(/try again in (\\d+)m([\\d.]+)s/i);
  if (minute) {
    const value = Number(minute[1]) * 60 + Number(minute[2]);
    return Number.isFinite(value) && value > 0 && value <= 10 ? Math.ceil(value) : 0;
  }
  const seconds = (message ?? "").match(/try again in ([\\d.]+)s/i);
  if (!seconds) return 0;
  const value = Number(seconds[1]);
  return Number.isFinite(value) && value > 0 && value <= 10 ? Math.ceil(value) : 0;
}
