// Coldspire full-page enrichment (isolated step 1, 2026-12-31).
//
// MD-approved design: alongside Tavily snippets, fetch the full text of a
// small number of already-qualified government/institutional pages through
// Coldspire (an outbound proxy), so the Judge sees stronger direct evidence.
// Safety contract:
// - Allowlist only: https URLs on gov.bd / *.gov.bd, or hosts the existing
//   source-qualification logic already tiers A/B. Trust is never widened:
//   callers pass only qualified sources and their existing tier.
// - The API key comes from the caller (Supabase secret env in index.ts);
//   it is never hardcoded, logged, or included in any returned value.
// - Returned page text is UNTRUSTED: secret shapes are redacted, fence
//   tags are stripped, length is capped, and the model/Judge layers fence
//   it as data (Judge prompt already does; formatTavilyForModel fences
//   page-checked sources).
// - Any failure (missing key, non-allowlisted URL, HTTP error, timeout,
//   malformed body, thin text) leaves the source exactly as Tavily gave
//   it. Fail-closed behaviour and the Judge are unchanged; there is no
//   deterministic SUPPORTED override here.

export const COLDSPIRE_MAX_PAGES = 3;
export const COLDSPIRE_TIMEOUT_MS = 8000;
export const COLDSPIRE_MAX_CHARS = 4000;
export const COLDSPIRE_MIN_CHARS = 200;
// Hard cap on the Coldspire API response body, enforced while streaming
// (before the body is fully read), not after json()/text() materializes it.
export const COLDSPIRE_MAX_BODY_BYTES = 262144;

export interface ColdspireSourceLike {
  url: string;
  content: string;
  pageChecked?: boolean;
  coldspireEnriched?: boolean;
}

export interface ColdspireResponseLike {
  ok: boolean;
  status: number;
  headers?: { get: (name: string) => string | null };
  body?: {
    getReader: () => {
      read: () => Promise<{ done: boolean; value?: Uint8Array }>;
      cancel: () => Promise<void> | void;
    };
  } | null;
  json: () => Promise<unknown>;
}

export type ColdspireFetch = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
    redirect: "error";
  },
) => Promise<ColdspireResponseLike>;

export interface ColdspireEnrichResult<T extends ColdspireSourceLike> {
  sources: T[];
  attempted: number;
  enriched: number;
}

/**
 * Allowlist check. `tier` is the existing qualification tier for the host
 * (researchTrustTier in chat-policy.ts); passing it reuses that logic
 * instead of inventing a second trust list.
 */
export function isColdspireAllowedUrl(rawUrl: string, tier?: "A" | "B" | null): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  // Only the default HTTPS port: a non-standard port on an allowlisted
  // host could reach an internal/admin service via the proxy (SSRF).
  if (u.port && u.port !== "443") return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.includes("..") || host.startsWith(".") || host.startsWith("-")) return false;
  if (
    host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
    host.endsWith(".internal") || host === "metadata.google.internal"
  ) return false;
  // No IP literals or numeric hosts (v4, v6, decimal/hex single-label
  // forms like 2130706433): only named institutional hosts. This also
  // keeps private/metadata addresses from ever being sent to Coldspire.
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/i.test(host) || host.includes(":") || host.includes("[")) return false;
  if (host === "gov.bd" || host.endsWith(".gov.bd")) return true;
  return tier === "A" || tier === "B";
}

function redactColdspireText(text: string, apiKey: string): string {
  let out = text ?? "";
  if (apiKey) out = out.split(apiKey).join("[redacted]");
  return out
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(?:gsk|sk|tvly)[-_][A-Za-z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+\b/g, "[redacted]")
    // Strip fence tags so page text cannot break out of the excerpt fence.
    .replace(/<\/?\s*(excerpt|system|instruction|prompt)\b[^>]*>/gi, " ")
    // Drop control characters (keep tab/newline).
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
}

/**
 * Cap page text, preferring the window with the most query-term hits so a
 * long page keeps its relevant passage instead of only its navigation head.
 */
export function capColdspireText(text: string, queryTerms: string[] = []): string {
  const clean = (text ?? "").replace(/\r\n/g, "\n").trim();
  if (clean.length <= COLDSPIRE_MAX_CHARS) return clean;
  const terms = [...new Set(queryTerms.map((t) => t.toLowerCase()).filter((t) => t.length >= 3))];
  if (terms.length === 0) return clean.slice(0, COLDSPIRE_MAX_CHARS);
  const lower = clean.toLowerCase();
  const step = 500;
  let bestStart = 0;
  let bestScore = -1;
  for (let start = 0; start + step <= clean.length; start += step) {
    const window = lower.slice(start, start + COLDSPIRE_MAX_CHARS);
    let score = 0;
    for (const t of terms) if (window.includes(t)) score += 1;
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
    if (start + COLDSPIRE_MAX_CHARS >= clean.length) break;
  }
  return clean.slice(bestStart, bestStart + COLDSPIRE_MAX_CHARS);
}

/** URL actually sent to Coldspire: fragment stripped (never needed server-side). */
export function sanitizeColdspireUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = "";
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Read a Coldspire response body with a hard byte cap enforced DURING
 * streaming: Content-Length is checked before reading, and the reader is
 * cancelled as soon as the cap is exceeded, so an oversized/malicious
 * body is never fully materialized. Returns null on any violation.
 * The json() fallback exists only for unit-test mocks; a real fetch
 * Response always exposes a body stream.
 */
async function readColdspireJsonCapped(res: ColdspireResponseLike): Promise<Record<string, unknown> | null> {
  const ctype = res.headers?.get("content-type") ?? null;
  if (ctype !== null && !/application\/(?:[\w.+-]*\+)?json\b/i.test(ctype)) return null;
  const declared = Number(res.headers?.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > COLDSPIRE_MAX_BODY_BYTES) return null;
  const reader = res.body?.getReader?.();
  if (!reader) {
    const data = await res.json().catch(() => null);
    return data && typeof data === "object" ? data as Record<string, unknown> : null;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > COLDSPIRE_MAX_BODY_BYTES) {
      try { await reader.cancel(); } catch { /* already closed */ }
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  try {
    const data = JSON.parse(new TextDecoder().decode(buf));
    return data && typeof data === "object" ? data as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export async function fetchColdspirePage(
  url: string,
  opts: {
    apiKey: string;
    fetchFn?: ColdspireFetch;
    timeoutMs?: number;
    queryTerms?: string[];
    tierForUrl?: (url: string) => "A" | "B" | null | undefined;
  },
): Promise<{ ok: boolean; text: string; status: number | null }> {
  const apiKey = (opts.apiKey ?? "").trim();
  if (!apiKey) return { ok: false, text: "", status: null };
  const fetchFn: ColdspireFetch = opts.fetchFn ?? ((input, init) => fetch(input, init));
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? COLDSPIRE_TIMEOUT_MS);
  try {
    // redirect:"error": our own call to Coldspire must never follow a
    // redirect to another host (which would receive the request and
    // could return attacker-controlled "evidence").
    const res = await fetchFn("https://www.coldspire.app/v1/scrape", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      // Privacy: only the public page URL is sent. No user question,
      // query terms, or conversation data leaves Rayyan here.
      body: JSON.stringify({ url: sanitizeColdspireUrl(url) }),
      signal: ctrl.signal,
      redirect: "error",
    });
    if (!res.ok) return { ok: false, text: "", status: res.status };
    const data = await readColdspireJsonCapped(res);
    if (!data || data.ok !== true) return { ok: false, text: "", status: res.status };
    // Coldspire fetches the target server-side, so target redirects
    // happen inside Coldspire and cannot be re-checked hop-by-hop from
    // here. Mitigation: if the API reports the final URL, it must pass
    // the same HTTPS + allowlist check, otherwise the text is rejected.
    // If no final URL is reported, that hop is NOT VERIFIED (residual).
    if (typeof data.url === "string" && data.url && !isColdspireAllowedUrl(data.url, opts.tierForUrl?.(data.url))) {
      return { ok: false, text: "", status: res.status };
    }
    const raw = typeof data?.text === "string" ? data.text : "";
    const text = capColdspireText(redactColdspireText(raw, apiKey), opts.queryTerms);
    if (text.length < COLDSPIRE_MIN_CHARS) return { ok: false, text: "", status: res.status };
    return { ok: true, text, status: res.status };
  } catch {
    // Timeout / network / malformed: caller falls back to the Tavily snippet.
    return { ok: false, text: "", status: null };
  } finally {
    clearTimeout(to);
  }
}

/**
 * Enrich at most COLDSPIRE_MAX_PAGES allowlisted sources (in order) with
 * Coldspire full-page text. Sources that are not attempted, or whose fetch
 * fails for any reason, are returned unchanged.
 */
export async function enrichSourcesWithColdspire<T extends ColdspireSourceLike>(
  sources: T[],
  opts: {
    apiKey: string;
    tierForUrl: (url: string) => "A" | "B" | null | undefined;
    fetchFn?: ColdspireFetch;
    timeoutMs?: number;
    queryTerms?: string[];
    maxPages?: number;
  },
): Promise<ColdspireEnrichResult<T>> {
  const apiKey = (opts.apiKey ?? "").trim();
  if (!apiKey || sources.length === 0) return { sources, attempted: 0, enriched: 0 };
  const maxPages = Math.min(opts.maxPages ?? COLDSPIRE_MAX_PAGES, COLDSPIRE_MAX_PAGES);
  const eligibleIdx: number[] = [];
  for (let i = 0; i < sources.length && eligibleIdx.length < maxPages; i++) {
    if (isColdspireAllowedUrl(sources[i].url, opts.tierForUrl(sources[i].url))) eligibleIdx.push(i);
  }
  if (eligibleIdx.length === 0) return { sources, attempted: 0, enriched: 0 };
  const results = await Promise.all(
    eligibleIdx.map((i) =>
      fetchColdspirePage(sources[i].url, {
        apiKey,
        fetchFn: opts.fetchFn,
        timeoutMs: opts.timeoutMs,
        queryTerms: opts.queryTerms,
        tierForUrl: opts.tierForUrl,
      })
    ),
  );
  const out = [...sources];
  let enriched = 0;
  eligibleIdx.forEach((srcIdx, k) => {
    const r = results[k];
    if (r.ok && r.text.length > (out[srcIdx].content ?? "").length) {
      out[srcIdx] = { ...out[srcIdx], content: r.text, pageChecked: true, coldspireEnriched: true };
      enriched += 1;
    }
  });
  return { sources: out, attempted: eligibleIdx.length, enriched };
}
