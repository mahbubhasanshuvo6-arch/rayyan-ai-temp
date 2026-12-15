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
test("4T-B enforcement policy", () => {
  const policy=(t:string,approved:boolean)=>{
    let r:string; try{r=assessRisk(t)}catch{r="critical"}
    if(r==="critical"||!["low","medium","high"].includes(r)) return "blocked";
    if(r==="high"&&!approved) return "awaiting_approval";
    return "execute";
  };
  assert.equal(policy("calculate",false),"execute");
  assert.equal(policy("web_search",false),"execute");
  assert.equal(policy("save_memory",false),"awaiting_approval");
  assert.equal(policy("save_memory",true),"execute");
  assert.equal(policy("unknown",true),"blocked");
  assert.equal(policy("",true),"blocked");
});
