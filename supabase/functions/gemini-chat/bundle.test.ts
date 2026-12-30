import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Deploy bundle manifest: every local module reachable from index.ts must be
// listed here AND in the deploy helper FILES list, or the deployed function
// breaks at import time. Keep both in sync.
const BUNDLE_FILES = [
  "index.ts",
  "semantic-verifier.ts",
  "research-evidence.ts",
  "chat-policy.ts",
  "coldspire.ts",
];

const here = dirname(fileURLToPath(import.meta.url));

function localImports(file: string): string[] {
  const src = readFileSync(join(here, file), "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+"\.\/([^"]+\.ts)"/g)) out.push(m[1]);
  return out;
}

function reachableFrom(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    for (const dep of localImports(f)) queue.push(dep);
  }
  return seen;
}

test("bundle: every module reachable from index.ts is in BUNDLE_FILES", () => {
  const reachable = reachableFrom("index.ts");
  for (const f of reachable) {
    assert.ok(BUNDLE_FILES.includes(f), `${f} is imported but missing from deploy bundle FILES`);
  }
  for (const f of BUNDLE_FILES) {
    assert.ok(existsSync(join(here, f)), `${f} listed in bundle but file does not exist`);
  }
});

test("bundle: deploy helper FILES matches BUNDLE_FILES when helper is present", () => {
  const helper = "/home/hatch/workspace/custom-connectors/custom.supabase-deploy/bin/deploy.py";
  if (!existsSync(helper)) return; // CI checkout has no helper; manifest check above still runs
  const src = readFileSync(helper, "utf8");
  const m = src.match(/^FILES\s*=\s*\[([^\]]*)\]/m);
  assert.ok(m, "FILES list not found in deploy helper");
  const helperFiles = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual([...helperFiles].sort(), [...BUNDLE_FILES].sort());
});
