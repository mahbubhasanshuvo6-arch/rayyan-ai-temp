export function taskOutcome(stepStatuses: string[]): "complete" | "fail" {
  return stepStatuses.length > 0 && stepStatuses.every((status) => status === "succeeded")
    ? "complete"
    : "fail";
}

// Completion writes must still own the active worker lease.
export function completionGuard(lockToken: string): { status: "running"; lock_token: string } {
  return { status: "running", lock_token: lockToken };
}
