import { test } from "node:test";
import assert from "node:assert/strict";
import { assessRisk } from "./risk.ts";
test("4T-A risk classification", () => {
  assert.equal(assessRisk("calculate"),"low");
  assert.equal(assessRisk("draft_text"),"low");
  assert.equal(assessRisk("web_search"),"medium");
  assert.equal(assessRisk("read_url"),"medium");
  assert.equal(assessRisk("save_memory"),"high");
  assert.equal(assessRisk("unknown_tool"),"critical");
  assert.equal(assessRisk(""),"critical");
});
