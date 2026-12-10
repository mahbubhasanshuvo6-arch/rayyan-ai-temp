// URL-safety regression tests (Phase B).
// Covers: private-IP literals, loopback, CGNAT, link-local, IPv6 private
// ranges, localhost/internal hosts, non-http protocols, and the
// redirect-target rule (a redirect target must itself be a public URL).
// The live DNS check (assertResolvesToPublicAddress) and the redirect:
// "error" fetch option need live DNS/network and are verified by code
// inspection, not by these tests — see the module header.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isPublicUrl, isPublicIPv4, isPublicIPv6 } from "./url-safety.ts";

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
