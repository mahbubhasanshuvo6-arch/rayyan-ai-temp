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
