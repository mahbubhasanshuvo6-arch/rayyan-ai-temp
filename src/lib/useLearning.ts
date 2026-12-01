import { useEffect, useState, useCallback } from "react";
import { supabase } from "./supabase";
import type { LearningGoal, LearningProgress, CodeSnippet } from "./types";

const GOAL_CATEGORIES = [
  { value: "programming", label: "Programming" },
  { value: "cybersecurity", label: "Cybersecurity" },
  { value: "general", label: "General" },
] as const;

const SKILL_LEVELS = [
  { value: "beginner", label: "Beginner" },
  { value: "intermediate", label: "Intermediate" },
  { value: "advanced", label: "Advanced" },
] as const;

export { GOAL_CATEGORIES, SKILL_LEVELS };

// Learning data lives in the cloud only (Cloud-Only rule), in two existing tables:
// - goals and lesson progress: `memories` (kind='goal' / kind='fact'); the content
//   is a JSON blob tagged with type "learning_goal" / "learning_progress", so
//   AI-memory rows written by the Edge Function (plain text, no type marker)
//   are never mixed in.
// - code snippets: `knowledge_items` (subject = language); the content is a JSON
//   blob tagged with type "code_snippet", so knowledge rows (plain text) are
//   never mixed in.
// No new table or migration. All rows are keyed by user_id (RLS: auth.uid() = user_id).
// Anonymous users (userId null) get empty lists and every write returns false.
export function useLearning(userId: string | null) {
  const [goals, setGoals] = useState<LearningGoal[]>([]);
  const [progress, setProgress] = useState<LearningProgress[]>([]);
  const [snippets, setSnippets] = useState<CodeSnippet[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (!userId) {
        setGoals([]);
        setProgress([]);
        setSnippets([]);
        return;
      }
      const [goalsRes, progressRes, snippetsRes] = await Promise.all([
        supabase
          .from("memories")
          .select("*")
          .eq("user_id", userId)
          .eq("kind", "goal")
          .eq("is_active", true)
          .order("created_at", { ascending: false }),
        supabase
          .from("memories")
          .select("*")
          .eq("user_id", userId)
          .eq("kind", "fact")
          .order("created_at", { ascending: false }),
        supabase
          .from("knowledge_items")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: false }),
      ]);

      if (goalsRes.error) throw goalsRes.error;
      if (progressRes.error) throw progressRes.error;
      if (snippetsRes.error) throw snippetsRes.error;

      const parsedGoals: LearningGoal[] = [];
      for (const row of goalsRes.data ?? []) {
        try {
          const p = JSON.parse(row.content) as Record<string, unknown>;
          if (p.type !== "learning_goal") continue;
          parsedGoals.push({
            id: row.id,
            user_id: row.user_id,
            goal: String(p.goal ?? ""),
            category: String(p.category ?? "general"),
            skill_level: String(p.skill_level ?? "beginner"),
            status: String(p.status ?? "active"),
            created_at: row.created_at,
            updated_at: row.updated_at,
          });
        } catch {
          // Skip rows that fail JSON.parse or lack the type marker.
        }
      }

      const parsedProgress: LearningProgress[] = [];
      for (const row of progressRes.data ?? []) {
        try {
          const p = JSON.parse(row.content) as Record<string, unknown>;
          if (p.type !== "learning_progress") continue;
          parsedProgress.push({
            id: row.id,
            user_id: row.user_id,
            goal_id: (p.goal_id as string | null) ?? null,
            lesson_id: String(p.lesson_id ?? ""),
            lesson_title: (p.lesson_title as string | null) ?? null,
            lesson_type: String(p.lesson_type ?? ""),
            status: String(p.status ?? "completed"),
            score: (p.score as number | null) ?? null,
            notes: (p.notes as string | null) ?? null,
            created_at: row.created_at,
            updated_at: row.updated_at,
          });
        } catch {
          // Skip rows that fail JSON.parse or lack the type marker.
        }
      }

      const parsedSnippets: CodeSnippet[] = [];
      for (const row of snippetsRes.data ?? []) {
        try {
          const p = JSON.parse(row.content) as Record<string, unknown>;
          if (p.type !== "code_snippet") continue;
          parsedSnippets.push({
            id: row.id,
            user_id: row.user_id,
            title: row.title,
            language: row.subject ?? "",
            code: String(p.code ?? ""),
            description: (p.description as string | null) ?? null,
            tags: (p.tags as string[] | null) ?? null,
            thread_id: (p.thread_id as string | null) ?? null,
            created_at: row.created_at,
            updated_at: row.updated_at,
          });
        } catch {
          // Skip rows that fail JSON.parse or lack the type marker.
        }
      }

      setGoals(parsedGoals);
      setProgress(parsedProgress);
      setSnippets(parsedSnippets);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load learning data.");
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const addGoal = useCallback(
    async (goal: string, category: string, skillLevel: string): Promise<boolean> => {
      try {
        if (!userId) return false;
        const { error: err } = await supabase.from("memories").insert({
          user_id: userId,
          kind: "goal",
          content: JSON.stringify({
            type: "learning_goal",
            goal,
            category,
            skill_level: skillLevel,
            status: "active",
          }),
          is_active: true,
        });
        if (err) throw err;
        await loadAll();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to save goal.");
        return false;
      }
    },
    [userId, loadAll],
  );

  const updateGoalStatus = useCallback(
    async (id: string, status: string): Promise<boolean> => {
      try {
        if (!userId) return false;
        const { data, error: fetchErr } = await supabase
          .from("memories")
          .select("content")
          .eq("id", id)
          .maybeSingle();
        if (fetchErr) throw fetchErr;
        if (!data) return false;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(data.content) as Record<string, unknown>;
        } catch {
          return false;
        }
        parsed.status = status;
        const { error: err } = await supabase
          .from("memories")
          .update({
            content: JSON.stringify(parsed),
            is_active: status === "active",
            updated_at: new Date().toISOString(),
          })
          .eq("id", id);
        if (err) throw err;
        await loadAll();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to update goal.");
        return false;
      }
    },
    [userId, loadAll],
  );

  const deleteGoal = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        if (!userId) return false;
        const { error: err } = await supabase.from("memories").delete().eq("id", id);
        if (err) throw err;
        await loadAll();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to delete goal.");
        return false;
      }
    },
    [userId, loadAll],
  );

  const markLessonComplete = useCallback(
    async (goalId: string | null, lessonId: string, lessonTitle: string, lessonType: string): Promise<boolean> => {
      try {
        if (!userId) return false;
        const existing = progress.find(
          (p) => p.lesson_id === lessonId && (p.goal_id === goalId || (!p.goal_id && !goalId)),
        );
        if (existing) {
          const { data, error: fetchErr } = await supabase
            .from("memories")
            .select("content")
            .eq("id", existing.id)
            .maybeSingle();
          if (fetchErr) throw fetchErr;
          if (!data) return false;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(data.content) as Record<string, unknown>;
          } catch {
            return false;
          }
          parsed.status = "completed";
          const { error: err } = await supabase
            .from("memories")
            .update({
              content: JSON.stringify(parsed),
              updated_at: new Date().toISOString(),
            })
            .eq("id", existing.id);
          if (err) throw err;
        } else {
          const { error: err } = await supabase.from("memories").insert({
            user_id: userId,
            kind: "fact",
            content: JSON.stringify({
              type: "learning_progress",
              lesson_id: lessonId,
              lesson_title: lessonTitle,
              lesson_type: lessonType,
              status: "completed",
              goal_id: goalId,
              score: null,
              notes: null,
            }),
            is_active: true,
          });
          if (err) throw err;
        }
        await loadAll();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to save progress.");
        return false;
      }
    },
    [userId, progress, loadAll],
  );

  const saveSnippet = useCallback(
    async (title: string, language: string, code: string, description?: string, threadId?: string): Promise<boolean> => {
      try {
        if (!userId) return false;
        const { error: err } = await supabase.from("knowledge_items").insert({
          user_id: userId,
          title,
          subject: language,
          level: "beginner",
          content: JSON.stringify({
            type: "code_snippet",
            code,
            description: description ?? null,
            thread_id: threadId ?? null,
            tags: null,
          }),
          source_url: null,
          progress_percent: 0,
        });
        if (err) throw err;
        await loadAll();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to save snippet.");
        return false;
      }
    },
    [userId, loadAll],
  );

  const deleteSnippet = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        if (!userId) return false;
        const { error: err } = await supabase.from("knowledge_items").delete().eq("id", id);
        if (err) throw err;
        await loadAll();
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to delete snippet.");
        return false;
      }
    },
    [userId, loadAll],
  );

  return {
    goals,
    progress,
    snippets,
    loading,
    error,
    reload: loadAll,
    addGoal,
    updateGoalStatus,
    deleteGoal,
    markLessonComplete,
    saveSnippet,
    deleteSnippet,
  };
}
