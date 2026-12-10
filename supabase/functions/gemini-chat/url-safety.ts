// Pure URL-safety guards + SSRF-guarded page fetch for gemini-chat.
// Moved from index.ts (SSRF guard, Phase 1; fetch, Phase 2) so the rules
// are unit-testable in isolation.
//
// Two parts:
//   1. Pure guards (isPublicUrl/isPublicIPv4/isPublicIPv6) — string/IP
//      checks only, no network, no Deno APIs.
//   2. Network boundary (assertResolvesToPublicAddress / fetchUrlText) —
//      the DNS resolver and the fetch implementation are INJECTED by the
//      caller (index.ts passes Deno.resolveDns + the global fetch), so the
//      DNS, redirect and timeout rules have deterministic mock-based
//      regression tests with no live network. The live DNS check and the
//      redirect:"error" option are therefore CI-tested through mocks, not
//      merely code-inspected (Review, 2026-12-10).
//
// Behavior unchanged from index.ts: every fetch resolves the hostname and
// requires ALL resolved addresses to be public, redirects are rejected
// outright (redirect: "error"), the final URL is re-checked, responses are
// capped (truncateText), and non-text content is blocked.
//
// NOTE: isPublicUrl checks IP *literals* only. A public hostname that
// resolves to a private IP is blocked by assertResolvesToPublicAddress
// (DNS check) — that part is mock-tested below, not live-tested.

import { isBlockedAdultHost } from "./chat-policy.ts";
import { truncateText } from "./research-evidence.ts";

/**
 * True only for http(s) URLs whose literal host is public.
 * Rejects localhost, .localhost, .internal, bracketed IPv6 literals,
 * and private/reserved IPv4 literals.
 */
export function isPublicUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    return false;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isPublicIPv4(host);
  return true;
}

export function isPublicIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  return true;
}

export function isPublicIPv6(ip: string): boolean {
  const v = ip.toLowerCase();
  if (!v.includes(":")) return false;
  if (v.startsWith("::")) return false; // unspecified / loopback
  if (v.includes("ffff:")) return false; // IPv4-mapped
  if (/^f[cd]/.test(v)) return false; // unique-local fc00::/7
  if (/^fe[89ab]/.test(v)) return false; // link-local fe80::/10
  if (v.startsWith("ff")) return false; // multicast
  if (v.startsWith("2001:db8")) return false; // documentation
  if (v.startsWith("64:ff9b")) return false; // NAT64 well-known prefix
  return true;
}

// ---------- DNS check (injectable resolver) ----------

export type DnsRecordType = "A" | "AAAA";

/** Minimal DNS resolver shape. Production: (h, t) => Deno.resolveDns(h, t). Tests pass a mock. */
export type DnsResolver = (hostname: string, recordType: DnsRecordType) => Promise<string[]>;

// Resolve a hostname and require EVERY resolved address (A and AAAA) to be
// a public address. Throws when the hostname cannot be verified or any
// address is private — this closes the DNS-rebinding hole (a public
// hostname resolving to a private IP).
export async function assertResolvesToPublicAddress(hostname: string, resolveDns: DnsResolver): Promise<void> {
  const [v4, v6] = await Promise.all([
    resolveDns(hostname, "A").catch(() => [] as string[]),
    resolveDns(hostname, "AAAA").catch(() => [] as string[]),
  ]);
  const addresses = [...v4, ...v6];
  if (addresses.length === 0) throw new Error("That address could not be verified.");
  if (!addresses.every((ip) => (ip.includes(":") ? isPublicIPv6(ip) : isPublicIPv4(ip)))) {
    throw new Error("That address is not a public web page.");
  }
}

// ---------- SSRF-guarded page fetch (injectable fetch) ----------

/** Minimal fetch-response shape fetchUrlText reads. Real fetch Responses satisfy it. */
export interface FetchLikeResponse {
  ok: boolean;
  status: number;
  url: string;
  headers: { get(name: string): string | null };
  text: () => Promise<string>;
  /** Streaming body (real fetch Responses always have one; null = empty body).
   *  Absent only in test doubles that predate streaming. */
  body?: ReadableStream<Uint8Array> | null;
}

/** Minimal fetch shape. Production: the global fetch. Tests pass a mock. */
export type FetchLike = (url: string, init?: RequestInit) => Promise<FetchLikeResponse>;

export interface FetchUrlTextDeps {
  /** DNS resolver — required; production passes Deno.resolveDns. */
  resolveDns: DnsResolver;
  /** Fetch implementation — defaults to the global fetch. */
  fetchImpl?: FetchLike;
  /** Abort timeout in ms — defaults to 8000. */
  timeoutMs?: number;
}

export interface FetchUrlTextResult {
  ok: boolean;
  text: string;
  status: number;
  finalUrl: string;
}

/**
 * Read a fetch response body with a REAL streaming byte cap (MEDIUM-01).
 * Chunks are accumulated one at a time and reading STOPS as soon as the cap
 * is reached — the reader is cancelled, so an oversized response is never
 * fully buffered in memory. Calling res.text() and truncating afterwards
 * does not do this: the whole body would already be in RAM.
 * - body present (production Deno fetch): stream via getReader().
 * - body null (empty response): "".
 * - body absent (old test doubles only): fall back to text() + truncate.
 * The byte cap is an upper bound; the existing char-level truncateText
 * still applies afterwards (multi-byte text may yield fewer chars).
 */
export async function readBoundedText(res: FetchLikeResponse, maxBytes: number): Promise<string> {
  const limit = Math.max(0, Math.floor(maxBytes));
  if (res.body === null) return "";
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        const remaining = limit - total;
        if (remaining <= 0) break;
        const take = value.slice(0, remaining);
        chunks.push(take);
        total += take.length;
        if (total >= limit) break;
      }
    } finally {
      // Cancel so the peer stops sending bytes we will never read.
      try { await reader.cancel(); } catch { /* already closed */ }
    }
    const merged = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) { merged.set(c, off); off += c.length; }
    return new TextDecoder().decode(merged);
  }
  return truncateText(await res.text(), limit);
}

export async function fetchUrlText(url: string, maxSize = 20000, deps: FetchUrlTextDeps): Promise<FetchUrlTextResult> {
  let parsedUrl: URL;
  try { parsedUrl = new URL(url); } catch {
    return { ok: false, text: "Blocked: invalid URL.", status: 0, finalUrl: url };
  }
  if (isBlockedAdultHost(parsedUrl.hostname)) {
    return { ok: false, text: "Blocked: adult-content domains are not permitted.", status: 0, finalUrl: url };
  }
  if (!isPublicUrl(url)) {
    return { ok: false, text: "Blocked: URL is not public or is a private/local address.", status: 0, finalUrl: url };
  }
  // DNS check (defense against rebinding): the hostname must resolve only
  // to public addresses.
  try {
    await assertResolvesToPublicAddress(new URL(url).hostname, deps.resolveDns);
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : "Blocked: URL could not be verified as public.", status: 0, finalUrl: url };
  }
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? 8000);
  try {
    // Redirects are rejected outright (agent-run pattern): following a
    // redirect to a private host is an SSRF vector.
    const fetchImpl: FetchLike = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    const res = await fetchImpl(url, {
      signal: ctrl.signal,
      redirect: "error",
      headers: { "User-Agent": "RayyanAI/1.0 (research tool)" },
    });
    // If we somehow landed on a non-public host after redirects, bail.
    const finalUrl = res.url || url;
    if (!isPublicUrl(finalUrl)) {
      return { ok: false, text: "Blocked: redirect target is not public.", status: 0, finalUrl };
    }
    try {
      await assertResolvesToPublicAddress(new URL(finalUrl).hostname, deps.resolveDns);
    } catch (e) {
      return { ok: false, text: e instanceof Error ? e.message : "Blocked: URL could not be verified as public.", status: 0, finalUrl };
    }
    if (!res.ok) {
      return { ok: false, text: `Fetch failed (HTTP ${res.status}).`, status: res.status, finalUrl };
    }
    const ctype = res.headers.get("content-type") ?? "";
    if (!ctype.includes("text") && !ctype.includes("json") && !ctype.includes("xml") && !ctype.includes("html")) {
      return { ok: false, text: "Blocked: non-text content type.", status: 0, finalUrl };
    }
    // MEDIUM-01: stream with a byte cap — never hold the whole body.
    const raw = await readBoundedText(res, maxSize);
    // Very light HTML stripping if it looks like HTML.
    let cleaned = raw;
    if (ctype.includes("html") || /^\s*<!doctype html/i.test(raw) || /<html/i.test(raw)) {
      cleaned = raw
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, " ")
        .trim();
    }
    const truncated = truncateText(cleaned, maxSize);
    return { ok: true, text: truncated, status: res.status, finalUrl };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : "Fetch failed.", status: 0, finalUrl: url };
  } finally {
    clearTimeout(to);
  }
}
