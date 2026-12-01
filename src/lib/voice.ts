// Bengali voice helpers: speech-to-text and text-to-speech.
// Uses the Web Speech API which is available inside the Capacitor WebView
// on Android via the system speech services.

import { supabase } from "./supabase";

export interface VoiceSettings {
  sttLang: string;
  ttsLang: string;
  autoSend: boolean;
}

export const DEFAULT_VOICE: VoiceSettings = {
  sttLang: "bn-BD",
  ttsLang: "bn-BD",
  autoSend: false,
};

// Voice preferences live in the cloud (memories, kind='preference'), tagged
// with type "voice_settings" so AI-memory preference rows (plain text, no
// type marker) are never mixed in. Anonymous users get the defaults in RAM
// only — nothing is persisted on the device (Cloud-Only rule).
export async function loadVoiceSettingsCloud(userId: string | null): Promise<VoiceSettings> {
  if (!userId) return DEFAULT_VOICE;
  try {
    const { data, error } = await supabase
      .from("memories")
      .select("id, content")
      .eq("user_id", userId)
      .eq("kind", "preference")
      .order("created_at", { ascending: false });
    if (error || !data) return DEFAULT_VOICE;
    for (const row of data) {
      try {
        const parsed = JSON.parse(row.content) as Partial<VoiceSettings> & { type?: string };
        if (parsed.type !== "voice_settings") continue;
        return {
          ...DEFAULT_VOICE,
          sttLang: typeof parsed.sttLang === "string" ? parsed.sttLang : DEFAULT_VOICE.sttLang,
          ttsLang: typeof parsed.ttsLang === "string" ? parsed.ttsLang : DEFAULT_VOICE.ttsLang,
          autoSend: parsed.autoSend === true,
        };
      } catch {
        // Skip unparseable rows.
      }
    }
    return DEFAULT_VOICE;
  } catch {
    return DEFAULT_VOICE;
  }
}

export async function saveVoiceSettingsCloud(userId: string | null, s: VoiceSettings): Promise<boolean> {
  if (!userId) return false;
  const payload = JSON.stringify({
    type: "voice_settings",
    sttLang: s.sttLang,
    ttsLang: s.ttsLang,
    autoSend: s.autoSend,
  });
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
        if (parsed.type === "voice_settings") {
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

export function isSTTSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)
  );
}

export type MicPermissionResult =
  | { ok: true }
  | { ok: false; reason: "denied" | "not-supported" | "insecure-context" | "iframe-blocked" | "unknown"; message: string };

export function isInIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function logVoiceDiagnostics(): void {
  const diag = {
    isSecureContext: window.isSecureContext,
    hasMediaDevices: !!navigator.mediaDevices,
    hasGetUserMedia: !!navigator.mediaDevices?.getUserMedia,
    hasSpeechRecognition: !!(window as any).SpeechRecognition,
    hasWebkitSpeechRecognition: !!(window as any).webkitSpeechRecognition,
    inIframe: isInIframe(),
    origin: window.location.origin,
  };
  console.warn("[Rayyan Voice Diagnostics]", diag);
}

export async function requestMicPermission(): Promise<MicPermissionResult> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      return {
        ok: false,
        reason: "insecure-context",
        message: "মাইক্রোফোন ব্যবহারের জন্য HTTPS সংযোগ প্রয়োজন। অনুগ্রহ করে HTTPS লিংক ব্যবহার করুন।",
      };
    }
    return {
      ok: false,
      reason: "not-supported",
      message: "এই ব্রাউজারে মাইক্রোফোন অনুমতি যাচাই করা যাচ্ছে না।",
    };
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    return { ok: true };
  } catch (e: any) {
    console.warn("[Rayyan] getUserMedia error:", e?.name, e?.message);
    if (e?.name === "NotAllowedError" || e?.name === "SecurityError") {
      if (isInIframe()) {
        return {
          ok: false,
          reason: "iframe-blocked",
          message: "Bolt Preview-এর ভেতরে মাইক্রোফোন ব্যবহার করা যায় না (iframe নিরাপত্তা নীতি)। অনুগ্রহ করে প্রকাশিত HTTPS ওয়েবসাইটে পরীক্ষা করুন।",
        };
      }
      return {
        ok: false,
        reason: "denied",
        message: "মাইক্রোফোন অনুমতি প্রয়োজন। ব্রাউজার বা অ্যাপ সেটিংসে মাইক্রোফোন অনুমতি দিন।",
      };
    }
    if (e?.name === "NotFoundError" || e?.name === "DevicesNotFoundError") {
      return {
        ok: false,
        reason: "not-supported",
        message: "কোনো মাইক্রোফোন পাওয়া যায়নি। ডিভাইসে মাইক্রোফোন আছে কিনা যাচাই করুন।",
      };
    }
    if (e?.name === "NotReadableError" || e?.name === "TrackStartError") {
      return {
        ok: false,
        reason: "unknown",
        message: "মাইক্রোফোন অ্যাক্সেস ব্যর্থ। অন্য অ্যাপ মাইক্রোফোন ব্যবহার করছে কিনা যাচাই করুন।",
      };
    }
    return {
      ok: false,
      reason: "unknown",
      message: `মাইক্রোফোন অনুমতি যাচাই ব্যর্থ: ${e?.name ?? e?.message ?? "অজানা ত্রুটি"}`,
    };
  }
}

export function isTTSSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

// Bengali voice preference — try to pick a bn-* voice if available.
export function pickBengaliVoice(): SpeechSynthesisVoice | null {
  if (!isTTSSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  return (
    voices.find((v) => v.lang === "bn-BD") ??
    voices.find((v) => v.lang === "bn-IN") ??
    voices.find((v) => v.lang.startsWith("bn")) ??
    null
  );
}

export interface STTHandlers {
  onResult: (text: string, isFinal: boolean) => void;
  onError: (message: string) => void;
  onEnd: () => void;
  onBargeIn?: () => void;
}

// When true, interim results are treated as barge-in signals (user voice detected
// while TTS is speaking). The recognizer is created in this mode during TTS playback.
let bargeInMode = false;

export function setBargeInMode(enabled: boolean): void {
  bargeInMode = enabled;
}

export interface STTController {
  start: () => void;
  stop: () => void;
}

export function createRecognizer(lang: string, handlers: STTHandlers): STTController | null {
  const SR =
    (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  if (!SR) return null;
  const rec = new SR();
  rec.lang = lang || "bn-BD";
  rec.continuous = true;
  rec.interimResults = true;

  // Track what text was being spoken by TTS so we can filter out echo.
  let bargeInFired = false;

  rec.onresult = (e: any) => {
    let interim = "";
    let finalText = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const transcript = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += transcript;
      else interim += transcript;
    }

    // Barge-in mode: we're listening WHILE TTS is speaking.
    // If we get any speech result, fire the barge-in callback once.
    // The caller will stop TTS and decide whether to process this as user input.
    if (bargeInMode && !bargeInFired && (interim || finalText)) {
      bargeInFired = true;
      handlers.onBargeIn?.();
      // Don't process the text yet — the caller will restart recognition
      // in normal mode after stopping TTS. This prevents TTS echo from
      // being treated as user input.
      return;
    }

    // In barge-in mode, ignore results until the caller switches to normal mode.
    if (bargeInMode) return;

    if (finalText) handlers.onResult(finalText.trim(), true);
    else if (interim) handlers.onResult(interim.trim(), false);
  };
  rec.onerror = (e: any) => {
    console.warn("[Rayyan] SpeechRecognition error:", e.error, e.message);
    // In barge-in mode, suppress error messages — these are expected
    // (no-speech, aborted) since we're listening during TTS playback.
    if (bargeInMode) return;
    const msgs: Record<string, string> = {
      "no-speech": "কোনো কথা শোনা যায়নি। অনুগ্রহ করে আবার বলুন।",
      "audio-capture": "মাইক্রোফোন অ্যাক্সেস ব্যর্থ। মাইক্রোফোন অনুমতি দিন।",
      "not-allowed": isInIframe()
        ? "Bolt Preview-এর ভেতরে মাইক্রোফোন ব্যবহার করা যায় না। অনুগ্রহ করে প্রকাশিত HTTPS ওয়েবসাইটে পরীক্ষা করুন।"
        : "মাইক্রোফোন অনুমতি প্রয়োজন। ব্রাউজার বা অ্যাপ সেটিংসে অনুমতি দিন।",
      "network": "নেটওয়ার্ক ত্রুটি। ইন্টারনেট সংযোগ যাচাই করুন।",
      "service-shutdown": "ভয়েস সার্ভিস বন্ধ হয়ে গেছে। আবার চেষ্টা করুন।",
      "aborted": "মাইক্রোফোন ব্যবহার বন্ধ করা হয়েছে।",
    };
    handlers.onError(msgs[e.error] ?? `ভয়েস ত্রুটি: ${e.error}`);
  };
  rec.onend = () => {
    // In barge-in mode, don't fire onEnd — the caller manages the lifecycle.
    if (!bargeInMode) handlers.onEnd();
  };
  return {
    start: () => {
      bargeInFired = false;
      try { rec.start(); } catch { /* already started */ }
    },
    stop: () => {
      try { rec.stop(); } catch { /* not started */ }
    },
  };
}

export interface TTSController {
  speak: (text: string) => void;
  stop: () => void;
}

export function createSpeaker(lang: string): TTSController {
  const synth = window.speechSynthesis;
  let current: SpeechSynthesisUtterance | null = null;
  return {
    speak: (text: string) => {
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = lang || "bn-BD";
      const voice = pickBengaliVoice();
      if (voice) u.voice = voice;
      u.rate = 0.95;
      u.pitch = 1.0;
      current = u;
      synth.speak(u);
    },
    stop: () => {
      synth.cancel();
      current = null;
    },
  };
}
