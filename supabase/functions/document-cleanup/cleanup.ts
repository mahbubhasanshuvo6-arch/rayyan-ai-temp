// cleanup.ts — pure helpers for the Documents cleanup worker.
export const DEFAULT_BATCH_SIZE = 25;
export const MAX_BATCH_SIZE = 100;
export const STALE_MINUTES = 15;

export function workerSecretMatches(
  received: string | null | undefined,
  current: string | null | undefined,
  previous: string | null | undefined = "",
): boolean {
  if (!received || !current) return false;
  if (constantTimeEquals(received, current)) return true;
  return !!previous && constantTimeEquals(received, previous);
}

function constantTimeEquals(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

export function normalizeBatchSize(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_BATCH_SIZE;
  return Math.min(MAX_BATCH_SIZE, Math.max(1, Math.trunc(value)));
}

export function staleBeforeIso(nowMs: number, staleMinutes = STALE_MINUTES): string {
  const safeMinutes = Number.isFinite(staleMinutes)
    ? Math.min(24 * 60, Math.max(STALE_MINUTES, Math.trunc(staleMinutes)))
    : STALE_MINUTES;
  return new Date(nowMs - safeMinutes * 60_000).toISOString();
}

// Stored paths must be scoped to the row's owning user. Reject traversal,
// absolute paths, backslashes, empty segments and control characters.
export function isSafeUserStoragePath(path: unknown, userId: unknown): path is string {
  if (typeof path !== "string" || typeof userId !== "string" || !userId) return false;
  if (path.length > 512 || path.startsWith("/") || path.includes("\\") || path.includes("..")) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  const segments = path.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return false;
  return segments.length >= 2 && segments[0] === userId;
}
