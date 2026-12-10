// URL-safety regression tests (Phase B + Review 2026-12-10).
// Covers: private-IP literals, loopback, CGNAT, link-local, IPv6 private
// ranges, localhost/internal hosts, non-http protocols, and the
// redirect-target rule (a redirect target must itself be a public URL).
// The DNS check, redirect rejection and timeout are covered by deterministic
// mock-based tests below (injected resolver + injected fetch) — no live
// network is used by any test in this file.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  assertResolvesToPublicAddress,
  fetchUrlText,
  isPublicIPv4,
  isPublicIPv6,
  isPublicUrl,
  readBoundedText,
  type DnsResolver,
  type FetchLike,
  type FetchLikeResponse,
} from "./url-safety.ts";

describe("isPublicUrl — private IP literals are blocked", () => {
  it("blocks loopback 127.0.0.1", () => {
    assert.equal(isPublicUrl("http://127.0.0.1/"), false);
    assert.equal(isPublicUrl("https://127.0.0.1:8080/admin"), false);
  });

  it("blocks RFC1918 private ranges", () => {
    assert.equal(isPublicUrl("http://10.0.0.5/"), false);
    assert.equal(isPublicUrl("http://192.168.1.1/"), false);
    assert.equal(isPublicUrl("http://172.16.0.1/"), false);
    assert.equal(isPublicUrl("http://172.31.255.255/"), false);
  });

  it("blocks CGNAT, link-local, unspecified and multicast", () => {
    assert.equal(isPublicUrl("http://100.64.0.1/"), false);
    assert.equal(isPublicUrl("http://169.254.1.1/"), false);
    assert.equal(isPublicUrl("http://0.0.0.0/"), false);
    assert.equal(isPublicUrl("http://224.0.0.1/"), false);
  });

  it("blocks IPv6 loopback and link-local literals", () => {
    assert.equal(isPublicUrl("http://[::1]/"), false);
    assert.equal(isPublicUrl("http://[fe80::1]/"), false);
    assert.equal(isPublicUrl("http://[fc00::1]/"), false);
  });

  it("blocks localhost and internal hosts", () => {
    assert.equal(isPublicUrl("http://localhost/"), false);
    assert.equal(isPublicUrl("http://localhost:3000/"), false);
    assert.equal(isPublicUrl("http://api.localhost/"), false);
    assert.equal(isPublicUrl("http://db.internal/"), false);
    assert.equal(isPublicUrl("http://host.internal/"), false);
  });

  it("blocks non-http(s) protocols and unparseable URLs", () => {
    assert.equal(isPublicUrl("ftp://example.com/"), false);
    assert.equal(isPublicUrl("file:///etc/passwd"), false);
    assert.equal(isPublicUrl("not a url"), false);
    assert.equal(isPublicUrl(""), false);
  });

  it("allows public hosts and public IP literals", () => {
    assert.equal(isPublicUrl("https://example.com/"), true);
    assert.equal(isPublicUrl("https://www.banglapedia.org/"), true);
    assert.equal(isPublicUrl("http://8.8.8.8/"), true);
    assert.equal(isPublicUrl("https://1.1.1.1/"), true);
  });

  it("redirect targets must be public URLs (finalUrl re-check)", () => {
    // A redirect landing on a private host is an SSRF vector — the same
    // check that guards the initial URL guards the redirect target.
    assert.equal(isPublicUrl("http://127.0.0.1/admin"), false);
    assert.equal(isPublicUrl("https://evil.internal/"), false);
    assert.equal(isPublicUrl("http://[::1]/"), false);
    assert.equal(isPublicUrl("https://example.com/ok"), true);
  });
});

describe("isPublicIPv4 — boundary cases", () => {
  it("blocks the standard private/reserved ranges", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.1", "172.16.0.1", "172.31.0.1", "100.64.0.1", "169.254.0.1", "198.18.0.1", "198.19.0.1", "192.0.0.1", "0.1.2.3", "224.0.0.1"]) {
      assert.equal(isPublicIPv4(ip), false, ip);
    }
  });

  it("allows just-outside-boundary and public addresses", () => {
    for (const ip of ["172.32.0.1", "100.128.0.1", "198.20.0.1", "192.0.1.1", "8.8.8.8", "1.1.1.1", "203.0.113.5"]) {
      assert.equal(isPublicIPv4(ip), true, ip);
    }
  });

  it("rejects malformed input", () => {
    assert.equal(isPublicIPv4("999.1.1.1"), false);
    assert.equal(isPublicIPv4("1.2.3"), false);
    assert.equal(isPublicIPv4("a.b.c.d"), false);
  });
});

describe("isPublicIPv6 — private ranges", () => {
  it("blocks loopback, ULA, link-local, multicast, documentation", () => {
    for (const ip of ["::1", "::", "fe80::1", "fe90::1", "fc00::1", "fd00::1", "ff02::1", "2001:db8::1", "::ffff:127.0.0.1", "64:ff9b::1.2.3.4"]) {
      assert.equal(isPublicIPv6(ip), false, ip);
    }
  });

  it("allows global unicast addresses", () => {
    assert.equal(isPublicIPv6("2606:4700:4700::1111"), true);
    assert.equal(isPublicIPv6("2001:4860:4860::8888"), true);
  });
});

describe("assertResolvesToPublicAddress — mock resolver", () => {
  const resolverFor = (a: string[], aaaa: string[]): DnsResolver =>
    async (_h, t) => (t === "A" ? a : aaaa);

  it("resolves when every address is public", async () => {
    await assertResolvesToPublicAddress(
      "example.com",
      resolverFor(["93.184.216.34"], ["2606:2800:220:1:248:1893:25c8:1946"]),
    );
  });

  it("throws when any A address is private", async () => {
    await assert.rejects(
      () => assertResolvesToPublicAddress("example.com", resolverFor(["93.184.216.34", "10.0.0.5"], [])),
      /not a public web page/,
    );
  });

  it("throws on loopback and link-local IPv6", async () => {
    await assert.rejects(
      () => assertResolvesToPublicAddress("example.com", resolverFor([], ["::1"])),
      /not a public web page/,
    );
    await assert.rejects(
      () => assertResolvesToPublicAddress("example.com", resolverFor([], ["fe80::1"])),
      /not a public web page/,
    );
  });

  it("throws when nothing resolves (unverifiable)", async () => {
    await assert.rejects(
      () => assertResolvesToPublicAddress("example.com", resolverFor([], [])),
      /could not be verified/,
    );
  });

  it("treats a failing resolver as unverifiable", async () => {
    const failing: DnsResolver = async () => {
      throw new Error("DNS down");
    };
    await assert.rejects(
      () => assertResolvesToPublicAddress("example.com", failing),
      /could not be verified/,
    );
  });
});

describe("fetchUrlText — mock fetch and resolver (no live network)", () => {
  const publicResolver: DnsResolver = async (_h, t) => (t === "A" ? ["93.184.216.34"] : []);
  const privateResolver: DnsResolver = async (_h, t) => (t === "A" ? ["10.0.0.5"] : []);

  // Streaming body for the mock response, so fetchUrlText exercises the
  // same bounded-reader path as a real fetch Response (MEDIUM-01).
  function streamBody(text: string, chunkSize = 256): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) { controller.close(); return; }
        const end = Math.min(bytes.length, offset + chunkSize);
        controller.enqueue(bytes.slice(offset, end));
        offset = end;
      },
    });
  }

  function mockResponse(body: string, opts: { status?: number; url?: string; contentType?: string; stream?: ReadableStream<Uint8Array> } = {}): FetchLikeResponse {
    const status = opts.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      url: opts.url ?? "https://example.com/page",
      headers: new Headers({ "content-type": opts.contentType ?? "text/html" }),
      text: async () => body,
      body: opts.stream ?? streamBody(body),
    };
  }

  it("blocks adult hosts without calling fetch", async () => {
    let called = 0;
    const fetchImpl: FetchLike = async () => {
      called++;
      return mockResponse("x");
    };
    const r = await fetchUrlText("https://pornhub.com/video", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /adult/);
    assert.equal(called, 0);
  });

  it("blocks private URL literals without calling fetch", async () => {
    let called = 0;
    const fetchImpl: FetchLike = async () => {
      called++;
      return mockResponse("x");
    };
    const r = await fetchUrlText("http://127.0.0.1/admin", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /not public/);
    assert.equal(called, 0);
  });

  it("blocks invalid URLs without calling fetch", async () => {
    let called = 0;
    const fetchImpl: FetchLike = async () => {
      called++;
      return mockResponse("x");
    };
    const r = await fetchUrlText("not a url", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /invalid URL/);
    assert.equal(called, 0);
  });

  it("blocks a hostname that resolves to a private IP, before fetch", async () => {
    let called = 0;
    const fetchImpl: FetchLike = async () => {
      called++;
      return mockResponse("x");
    };
    const r = await fetchUrlText("https://example.com/", 20000, { resolveDns: privateResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /not a public web page/);
    assert.equal(called, 0);
  });

  it("blocks a redirect target on a private host", async () => {
    const fetchImpl: FetchLike = async () => mockResponse("secret", { url: "http://127.0.0.1/x" });
    const r = await fetchUrlText("https://example.com/", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /redirect target is not public/);
  });

  it("re-checks DNS for the final URL after a redirect", async () => {
    const resolver: DnsResolver = async (h, t) => {
      if (h === "sub.example.com") return t === "A" ? ["192.168.1.1"] : [];
      return t === "A" ? ["93.184.216.34"] : [];
    };
    const fetchImpl: FetchLike = async () => mockResponse("x", { url: "https://sub.example.com/page" });
    const r = await fetchUrlText("https://example.com/", 20000, { resolveDns: resolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /not a public web page/);
  });

  it("passes redirect:error and the RayyanAI user agent to fetch", async () => {
    let seenInit: RequestInit | undefined;
    const fetchImpl: FetchLike = async (_url, init) => {
      seenInit = init;
      return mockResponse("hello");
    };
    const r = await fetchUrlText("https://example.com/", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, true);
    assert.equal(seenInit?.redirect, "error");
    const headers = seenInit?.headers as Record<string, string>;
    assert.match(headers["User-Agent"], /RayyanAI/);
  });

  it("returns fetch errors (e.g. a redirect rejected by the fetch layer)", async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError("redirect");
    };
    const r = await fetchUrlText("https://example.com/", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /redirect/);
  });

  it("aborts a hanging fetch after the timeout", async () => {
    const hangingFetch: FetchLike = (_url, init) =>
      new Promise<FetchLikeResponse>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      });
    const r = await fetchUrlText("https://example.com/", 20000, {
      resolveDns: publicResolver,
      fetchImpl: hangingFetch,
      timeoutMs: 10,
    });
    assert.equal(r.ok, false);
    assert.match(r.text, /abort/i);
  });

  it("blocks non-text content types", async () => {
    const fetchImpl: FetchLike = async () => mockResponse("%PDF-1.4", { contentType: "application/pdf" });
    const r = await fetchUrlText("https://example.com/file.pdf", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.match(r.text, /non-text/);
  });

  it("returns HTTP errors with their status", async () => {
    const fetchImpl: FetchLike = async () => mockResponse("not found", { status: 404, contentType: "text/plain" });
    const r = await fetchUrlText("https://example.com/missing", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
    assert.match(r.text, /HTTP 404/);
  });

  it("truncates oversized responses to maxSize", async () => {
    const fetchImpl: FetchLike = async () => mockResponse("x".repeat(1000), { contentType: "text/plain" });
    const r = await fetchUrlText("https://example.com/big", 100, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, true);
    assert.equal(r.text.length, 100);
  });

  it("strips scripts/styles/tags from HTML before returning text", async () => {
    const fetchImpl: FetchLike = async () =>
      mockResponse("<html><head><style>.a{}</style></head><body><script>evil()</script><p>Hello world</p></body></html>");
    const r = await fetchUrlText("https://example.com/page", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, true);
    assert.match(r.text, /Hello world/);
    assert.doesNotMatch(r.text, /evil\(\)/);
  });

  it("caps an oversized stream at the byte limit without reading it fully (MEDIUM-01)", async () => {
    // A 100 KB stream in 1 KB chunks; the cap is 100 bytes. The reader must
    // stop after the first chunk instead of buffering all 100 KB.
    let pulls = 0;
    const totalChunks = 100;
    const bigStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        controller.enqueue(new Uint8Array(1024).fill(0x78)); // "x"
        if (pulls >= totalChunks) controller.close();
      },
    });
    const fetchImpl: FetchLike = async () => mockResponse("", { contentType: "text/plain", stream: bigStream });
    const r = await fetchUrlText("https://example.com/big", 100, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, true);
    assert.equal(r.text.length, 100);
    assert.ok(pulls <= 2, `expected early stop, but the stream was pulled ${pulls} times`);
  });

  it("falls back to text() when the response has no stream body", async () => {
    const noBody: FetchLikeResponse = {
      ok: true,
      status: 200,
      url: "https://example.com/page",
      headers: new Headers({ "content-type": "text/plain" }),
      text: async () => "fallback body",
    };
    const fetchImpl: FetchLike = async () => noBody;
    const r = await fetchUrlText("https://example.com/page", 20000, { resolveDns: publicResolver, fetchImpl });
    assert.equal(r.ok, true);
    assert.equal(r.text, "fallback body");
  });
});

describe("readBoundedText — streaming byte cap (MEDIUM-01)", () => {
  function resWithStream(text: string, chunkSize = 256): FetchLikeResponse {
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    return {
      ok: true,
      status: 200,
      url: "https://example.com/",
      headers: new Headers({ "content-type": "text/plain" }),
      text: async () => text,
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.length) { controller.close(); return; }
          const end = Math.min(bytes.length, offset + chunkSize);
          controller.enqueue(bytes.slice(offset, end));
          offset = end;
        },
      }),
    };
  }

  it("returns the whole body when it fits under the cap", async () => {
    assert.equal(await readBoundedText(resWithStream("hello world"), 100), "hello world");
  });

  it("stops at the byte cap for an oversized body", async () => {
    assert.equal(await readBoundedText(resWithStream("x".repeat(1000)), 100), "x".repeat(100));
  });

  it("returns empty text for a null body", async () => {
    const res: FetchLikeResponse = { ...resWithStream("x"), body: null };
    assert.equal(await readBoundedText(res, 100), "");
  });
});
