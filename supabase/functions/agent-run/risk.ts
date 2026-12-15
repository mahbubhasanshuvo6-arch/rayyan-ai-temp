// Phase 4T-A: tool-specific risk classification. Unknown tools are
// critical (fail-closed); high requires approval; critical is blocked.
export function assessRisk(tool: string): "low" | "medium" | "high" | "critical" {
  switch (tool) {
    case "calculate": return "low";
    case "draft_text": return "low";
    case "web_search": return "medium";
    case "read_url": return "medium";
    case "save_memory": return "high";
    default: return "critical";
  }
}

// Phase 4T-D: extracted enforcement decision (pure; DB rows injected).
export type EnforcementDecision = "execute" | "awaiting_approval" | "blocked";
export function enforceRisk(input: {
  tool: string;
  requiresApproval: boolean;
  approval: { status: string; input_hash: string } | null;
  currentInputHash: string;
  quotaAllowed: boolean;
  classify?: (tool: string) => string;
}): EnforcementDecision {
  let risk: string;
  try { risk = (input.classify ?? assessRisk)(input.tool); } catch { risk = "critical"; }
  if (risk === "critical" || !["low", "medium", "high"].includes(risk)) return "blocked";
  if (input.requiresApproval || risk === "high") {
    if (input.approval?.status !== "approved") return "awaiting_approval";
    if (input.approval.input_hash !== input.currentInputHash) return "blocked";
  }
  if (!input.quotaAllowed) return "blocked";
  return "execute";
}
