// Anonymous session label, RAM-only. Never persisted to localStorage or any
// on-device storage (Cloud-Only rule). A new label is generated on every
// app start; it only identifies anonymous Edge Function requests within
// one session. Logged-in users never need it.
let cachedAnonLabel: string | null = null;
export function getAnonLabel(): string {
  if (!cachedAnonLabel) cachedAnonLabel = "anon-" + crypto.randomUUID();
  return cachedAnonLabel;
}
