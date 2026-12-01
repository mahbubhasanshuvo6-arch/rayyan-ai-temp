// Wake-word preparation for "Hello Rayyan".
//
// IMPORTANT: This module only works while the app is in the FOREGROUND and
// the microphone is actively being listened to. Background or locked-screen
// wake-word detection requires a native Android service (foreground service
// with microphone permission) and has NOT been tested on a real device.
//
// This provides:
//   1. A foreground-only keyword spotter that checks the STT transcript
//      for "hello rayyan" / "হ্যালো রায়য়ান" while the user is holding
//      the mic button or conversation mode is on.
//   2. A settings flag so a future native Android plugin can read the
//      same stored preference.

import { supabase } from "./supabase";

export interface WakeWordSettings {
  enabled: boolean;
  phrase: string;
  backgroundMode: boolean; // future — not functional yet
}

export const DEFAULT_WAKE_WORD: WakeWordSettings = {
  enabled: false,
  phrase: "hello rayyan",
  backgroundMode: false,
};

// Wake-word preferences live in the cloud (memories, kind='preference'), tagged
// with type "wake_word_settings" so AI-memory preference rows (plain text, no
// type marker) are never mixed in. Anonymous users get the defaults in RAM
// only — nothing is persisted on the device (Cloud-Only rule).
export async function loadWakeWordSettingsCloud(userId: string | null): Promise<WakeWordSettings> {
  if (!userId) return DEFAULT_WAKE_WORD;
  try {
    const { data, error } = await supabase
      .from("memories")
      .select("id, content")
      .eq("user_id", userId)
      .eq("kind", "preference")
      .order("created_at", { ascending: false });
    if (error || !data) return DEFAULT_WAKE_WORD;
    for (const row of data) {
      try {
        const parsed = JSON.parse(row.content) as Partial<WakeWordSettings> & { type?: string };
        if (parsed.type !== "wake_word_settings") continue;
        return {
          ...DEFAULT_WAKE_WORD,
          enabled: parsed.enabled === true,
          phrase: typeof parsed.phrase === "string" ? parsed.phrase : DEFAULT_WAKE_WORD.phrase,
          backgroundMode: false, // always false until native impl exists
        };
      } catch {
        // Skip unparseable rows.
      }
    }
    return DEFAULT_WAKE_WORD;
  } catch {
    return DEFAULT_WAKE_WORD;
  }
}

export async function saveWakeWordSettingsCloud(userId: string | null, s: WakeWordSettings): Promise<boolean> {
  if (!userId) return false;
  const payload = JSON.stringify({ ...s, backgroundMode: false, type: "wake_word_settings" });
  try {
    const { data, error } = await supabase
      .from("memories")
      .select("id, content")
      .eq("user_id", userId)
      .eq("kind", "preference")
      .order("created_at", { ascending: false });
    if (error) return false;
    let existingId: string | null = null;
    for (const row of data ?? []) {
      try {
        const parsed = JSON.parse(row.content) as { type?: string };
        if (parsed.type === "wake_word_settings") {
          existingId = row.id;
          break;
        }
      } catch {
        // Skip unparseable rows.
      }
    }
    if (existingId) {
      const { error: updErr } = await supabase
        .from("memories")
        .update({ content: payload, updated_at: new Date().toISOString() })
        .eq("id", existingId);
      return !updErr;
    }
    const { error: insErr } = await supabase.from("memories").insert({
      user_id: userId,
      kind: "preference",
      content: payload,
      is_active: true,
    });
    return !insErr;
  } catch {
    return false;
  }
}

const WAKE_PATTERNS = [
  "hello rayyan",
  "হ্যালো রায়য়ান",
  "হালো রায়য়ান",
  "hello rayan",
  "hey rayyan",
  "হ্যালো রায়ান",
];

// Returns true if the transcript contains the wake phrase.
// Works with Bengali and English variants.
export function detectWakeWord(transcript: string): boolean {
  const lower = transcript.toLowerCase().trim();
  if (!lower) return false;
  return WAKE_PATTERNS.some((p) => lower.includes(p));
}

// Status note for UI — clearly states what works and what doesn't.
export const WAKE_WORD_STATUS_NOTE =
  "এই ফিচারটি শুধু অ্যাপ খোলা থাকলে কাজ করে। ব্যাকগ্রাউন্ডে বা স্ক্রিন লক করা অবস্থায় ওয়েক-ওয়ার্ড সনাক্তকরণ এখনও পরীক্ষিত হয়নি — ভবিষ্যতে নেটিভ Android ইম্প্লিমেন্টেশনের জন্য প্রস্তুত রাখা হয়েছে।";
