export function taskOutcome(stepStatuses: string[]): "complete" | "fail" {
  return stepStatuses.length > 0 && stepStatuses.every((status) => status === "succeeded")
    ? "complete"
    : "fail";
}
