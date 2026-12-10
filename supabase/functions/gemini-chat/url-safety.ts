// Pure URL-safety guards for gemini-chat (Phase B).
// Moved verbatim from index.ts (SSRF guard, Phase 1) so the rules are
// unit-testable in isolation. Behavior unchanged: every fetch resolves the
// hostname and requires ALL resolved addresses to be public, redirects are
// rejected outright (redirect: "error"), and the final URL is re-checked.
// No network, no Deno APIs — pure string/IP checks only.
//
// NOTE: isPublicUrl checks IP *literals* only. A public hostname that
// resolves to a private IP is blocked by assertResolvesToPublicAddress
// (DNS check, in index.ts) — that part needs live DNS and cannot be
// unit-tested here; it is verified by code inspection, not by CI.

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
