import { test } from "node:test";
import assert from "node:assert/strict";
import { isPublicUrl, isPublicIPv4, isPublicIPv6 } from "./ssrf.ts";

// SSRF boundary tests. These run WITHOUT any network request: isPublicUrl
// is purely syntactic, and isPublicIPv4/isPublicIPv6 are pure range checks.
// The executor applies isPublicUrl in read_url validate + run, then a DNS
// check (assertResolvesToPublicAddress) before fetch, and fetch uses
// redirect: "error", so a redirect is never followed — a private redirect
// target is therefore never fetched, and isPublicUrl on that target is
// false as well.

// --- isPublicUrl: IPv6 loopback and equivalent forms -----------------------

test("isPublicUrl blocks IPv6 loopback http://[::1]", () => {
  assert.equal(isPublicUrl("http://[::1]/"), false);
  assert.equal(isPublicUrl("https://[::1]/"), false);
  assert.equal(isPublicUrl("http://[::1]:8080/path"), false);
});

test("isPublicUrl blocks IPv6 unspecified http://[::]", () => {
  assert.equal(isPublicUrl("http://[::]/"), false);
  assert.equal(isPublicUrl("https://[::]/"), false);
});

test("isPublicUrl blocks IPv6 link-local http://[fe80::1]", () => {
  assert.equal(isPublicUrl("http://[fe80::1]/"), false);
  assert.equal(isPublicUrl("http://[fe80::1%25eth0]/"), false);
});

test("isPublicUrl blocks other IPv6 literal forms", () => {
  assert.equal(isPublicUrl("http://[::ffff:127.0.0.1]/"), false);
  assert.equal(isPublicUrl("http://[fc00::1]/"), false);
  assert.equal(isPublicUrl("http://[fd00::1]/"), false);
  assert.equal(isPublicUrl("http://[ff02::1]/"), false);
  assert.equal(isPublicUrl("http://[2001:db8::1]/"), false);
});

// --- isPublicUrl: IPv4 private / reserved ---------------------------------

test("isPublicUrl blocks IPv4 loopback 127.0.0.1", () => {
  assert.equal(isPublicUrl("http://127.0.0.1/"), false);
  assert.equal(isPublicUrl("http://127.0.0.1:8080/"), false);
  assert.equal(isPublicUrl("https://127.0.0.1/"), false);
});

test("isPublicUrl blocks IPv4 private 10.0.0.1", () => {
  assert.equal(isPublicUrl("http://10.0.0.1/"), false);
  assert.equal(isPublicUrl("http://10.1.2.3/"), false);
  assert.equal(isPublicUrl("http://172.16.0.1/"), false);
  assert.equal(isPublicUrl("http://192.168.1.1/"), false);
});

test("isPublicUrl blocks IPv4 link-local and CGNAT", () => {
  assert.equal(isPublicUrl("http://169.254.169.254/"), false);
  assert.equal(isPublicUrl("http://100.64.0.1/"), false);
});

test("isPublicUrl blocks localhost and internal names", () => {
  assert.equal(isPublicUrl("http://localhost/"), false);
  assert.equal(isPublicUrl("http://localhost:3000/"), false);
  assert.equal(isPublicUrl("http://foo.localhost/"), false);
  assert.equal(isPublicUrl("http://foo.internal/"), false);
});

test("isPublicUrl blocks non-http(s) schemes", () => {
  assert.equal(isPublicUrl("ftp://example.com/"), false);
  assert.equal(isPublicUrl("file:///etc/passwd"), false);
  assert.equal(isPublicUrl("gopher://example.com/"), false);
});

test("isPublicUrl allows a public hostname and public IPv4", () => {
  assert.equal(isPublicUrl("https://example.com/"), true);
  assert.equal(isPublicUrl("http://example.com/path?q=1"), true);
  assert.equal(isPublicUrl("http://8.8.8.8/"), true);
  assert.equal(isPublicUrl("https://1.1.1.1/"), true);
});

// --- isPublicUrl: redirect targets -----------------------------------------
// fetch uses redirect: "error", so no redirect is ever followed. These
// assertions cover the target side: a redirect to a private address would
// also fail isPublicUrl, so even a redirect-following caller could not
// reach it through this validator.

test("isPublicUrl blocks a private redirect target", () => {
  assert.equal(isPublicUrl("http://127.0.0.1/admin"), false);
  assert.equal(isPublicUrl("http://[::1]/admin"), false);
  assert.equal(isPublicUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(isPublicUrl("http://10.0.0.5/"), false);
});

// --- isPublicIPv4 ----------------------------------------------------------

test("isPublicIPv4 allows public addresses", () => {
  assert.equal(isPublicIPv4("8.8.8.8"), true);
  assert.equal(isPublicIPv4("1.1.1.1"), true);
  assert.equal(isPublicIPv4("93.184.216.34"), true);
});

test("isPublicIPv4 blocks private and reserved ranges", () => {
  assert.equal(isPublicIPv4("127.0.0.1"), false);
  assert.equal(isPublicIPv4("10.0.0.1"), false);
  assert.equal(isPublicIPv4("172.16.0.1"), false);
  assert.equal(isPublicIPv4("172.31.255.255"), false);
  assert.equal(isPublicIPv4("192.168.0.1"), false);
  assert.equal(isPublicIPv4("169.254.169.254"), false);
  assert.equal(isPublicIPv4("100.64.0.1"), false);
  assert.equal(isPublicIPv4("0.0.0.0"), false);
  assert.equal(isPublicIPv4("224.0.0.1"), false);
  assert.equal(isPublicIPv4("192.0.0.1"), false);
  assert.equal(isPublicIPv4("198.18.0.1"), false);
});

// --- isPublicIPv6 ----------------------------------------------------------

test("isPublicIPv6 blocks loopback ::1 and unspecified ::", () => {
  assert.equal(isPublicIPv6("::1"), false);
  assert.equal(isPublicIPv6("::"), false);
  // Expanded forms: the "::" prefix check does not catch these, so the
  // group-based check must. (Found by this test suite.)
  assert.equal(isPublicIPv6("0:0:0:0:0:0:0:1"), false);
  assert.equal(isPublicIPv6("0:0:0:0:0:0:0:0"), false);
  assert.equal(isPublicIPv6("0000:0000:0000:0000:0000:0000:0000:0001"), false);
});

test("isPublicIPv6 does not block a non-loopback address with a leading 1", () => {
  // "1::" is 1:0:0:0:0:0:0:0 — not loopback. Guards against a naive
  // "all zeros except a trailing 1" string check.
  assert.equal(isPublicIPv6("1::"), true);
});

test("isPublicIPv6 blocks IPv4-mapped IPv6", () => {
  assert.equal(isPublicIPv6("::ffff:127.0.0.1"), false);
  assert.equal(isPublicIPv6("::ffff:10.0.0.1"), false);
  assert.equal(isPublicIPv6("::ffff:8.8.8.8"), false);
});

test("isPublicIPv6 blocks ULA, link-local, multicast, documentation, NAT64", () => {
  assert.equal(isPublicIPv6("fc00::1"), false);
  assert.equal(isPublicIPv6("fd00::1"), false);
  assert.equal(isPublicIPv6("fe80::1"), false);
  assert.equal(isPublicIPv6("febf::1"), false);
  assert.equal(isPublicIPv6("ff02::1"), false);
  assert.equal(isPublicIPv6("2001:db8::1"), false);
  assert.equal(isPublicIPv6("64:ff9b::127.0.0.1"), false);
});

test("isPublicIPv6 allows a public IPv6 address", () => {
  assert.equal(isPublicIPv6("2606:4700:4700::1111"), true);
  assert.equal(isPublicIPv6("2001:4860:4860::8888"), true);
});

test("isPublicIPv6 rejects non-IPv6 input", () => {
  assert.equal(isPublicIPv6("127.0.0.1"), false);
  assert.equal(isPublicIPv6("example.com"), false);
  assert.equal(isPublicIPv6(""), false);
});
