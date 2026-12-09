// ssrf.ts — Pure URL validation helpers for the agent executor (SSRF protection).
// No Deno/Node-specific imports, so this module is unit-testable with node:test.
// These are the same checks the agent-run executor applies before any network
// fetch: a URL must be a public http(s) address, and a hostname must resolve
// only to public addresses. The planner does NOT enforce this; the executor
// boundary does, so a bad plan can never cause a private fetch.
//
// IPv6 literals arrive with brackets in URL.hostname (e.g. "[::1]"), so the
// "[" check below blocks every IPv6 literal form at the syntactic layer,
// before any DNS lookup. IPv4-mapped IPv6 addresses ("::ffff:127.0.0.1")
// are caught by the "ffff:" check in isPublicIPv6 during DNS validation.

/**
 * True only for a syntactically public http(s) URL.
 * Blocks non-http(s) schemes, IPv6 literals (hostname starts with "["),
 * localhost / *.localhost / *.internal, and non-public IPv4 literals.
 * A plain hostname returns true here; the DNS check in the executor
 * (assertResolvesToPublicAddress) must still verify it resolves publicly.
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

/** True only for a public IPv4 address (no private / reserved ranges). */
export function isPublicIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

/**
 * Expand an IPv6 address into its 8 16-bit groups, or null when malformed.
 * Handles "::" compression (at most one "::"). Used to catch loopback and
 * unspecified addresses in EXPANDED form ("0:0:0:0:0:0:0:1"), which the
 * "::" prefix check below does not catch.
 */
function expandIPv6Groups(ip: string): number[] | null {
  const parts = ip.split("::");
  if (parts.length > 2) return null;
  const parse = (s: string): number[] | null => {
    if (s === "") return [];
    const out: number[] = [];
    for (const p of s.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };
  if (parts.length === 1) {
    const g = parse(parts[0]);
    return g !== null && g.length === 8 ? g : null;
  }
  const left = parse(parts[0]);
  const right = parse(parts[1]);
  if (left === null || right === null) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...Array(missing).fill(0), ...right];
}

/**
 * True only for a public IPv6 address (no loopback / private / reserved).
 * Used on DNS-resolved addresses. Note the "ffff:" check is intentionally
 * broad: it also blocks IPv4-mapped IPv6 ("::ffff:127.0.0.1").
 */
export function isPublicIPv6(ip: string): boolean {
  const v = ip.toLowerCase();
  if (!v.includes(":")) return false;
  if (v.startsWith("::")) return false;
  // Expanded loopback ("0:0:0:0:0:0:0:1") and expanded unspecified
  // ("0:0:0:0:0:0:0:0") are not caught by the "::" check above.
  const groups = expandIPv6Groups(v);
  if (groups !== null) {
    if (groups.every((g) => g === 0)) return false; // unspecified
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return false; // loopback
  }
  if (v.includes("ffff:")) return false;
  if (/^f[cd]/.test(v)) return false;
  if (/^fe[89ab]/.test(v)) return false;
  if (v.startsWith("ff")) return false;
  if (v.startsWith("2001:db8")) return false;
  if (v.startsWith("64:ff9b")) return false;
  return true;
}
