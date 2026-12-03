// admin-api: handles admin setup, admin stats, settings update, user
// management, audit logs, and admin data management.
//
// Security model:
//   1. Every request (except /setup and /setup-status) requires a valid
//      Supabase JWT. We verify it via getUser() with the service-role client.
//   2. The user must have app_metadata.is_admin = true (server-controlled).
//      user_metadata and anything the client sends are never trusted.
//   3. Fine-grained authorization uses the admin_users table (role column)
//      when it exists; when it does not exist, the role falls back to the
//      server-verified app_metadata.admin_role (super_admin/admin/support,
//      defaulting to "admin").
//      - super_admin: full access including user/role management
//      - admin: stats, settings, projects, memory, knowledge, usage
//      - support: read-only access to stats, usage, and audit logs
//   4. Role mutations (grant/revoke) require super_admin and are performed
//      directly with the service-role client (Auth Admin API + profiles);
//      suspension is unavailable without the admin_users table and returns
//      a clear error. Self-modification is blocked.
//   5. All sensitive actions are logged to audit_logs with actor, action,
//      target, and outcome (the log_admin_event RPC does not exist here).
//
// Live-schema notes (this project has no admin_users, admin_events,
// api_usage_logs, memory_entries, knowledge_entries tables and no
// admin_stats / grant_admin_role / revoke_admin_role / set_admin_suspended
// / log_admin_event RPCs): stats are counted directly, memory reads the
// "memories" table, knowledge reads "knowledge_items", usage reads
// "usage_logs", and audit events read "audit_logs". Sections whose data
// cannot be read return a clear error, never fake data.

import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ADMIN_SETUP_KEY = Deno.env.get("ADMIN_SETUP_KEY") ?? "";

type AdminRole = "super_admin" | "admin" | "support";

interface AuthUser {
  id: string;
  email: string;
  role: AdminRole | null;
  suspended: boolean;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/admin-api/, "") || "/";

  try {
    // ---- SETUP: create the first admin ----
    if (path === "/setup" && req.method === "POST") {
      return handleSetup(req);
    }

    // ---- STATUS: public check whether an admin exists ----
    if (path === "/setup-status" && req.method === "GET") {
      const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
        auth: { persistSession: false },
      });
      const { data } = await admin.auth.admin.listUsers();
      const hasAdmin = (data?.users ?? []).some((u) =>
        (u.app_metadata?.is_admin as boolean) === true
      );
      return json({ setupRequired: !hasAdmin });
    }

    // Everything below requires an admin JWT.
    const authHeader = req.headers.get("Authorization") ?? "";
    const jwt = authHeader.replace("Bearer ", "");
    if (!jwt) return json({ error: "Unauthorized" }, 401);

    const adminClient = createClient(SUPABASE_URL, SERVICE_KEY, {
      auth: { persistSession: false },
    });
    const { data: ud, error: uerr } = await adminClient.auth.getUser(jwt);
    const user = ud?.user;
    if (uerr || !user) return json({ error: "Unauthorized" }, 401);

    // Verify admin claim (server-controlled, not user-editable).
    const isAdminClaim = (user.app_metadata?.is_admin as boolean) === true;
    if (!isAdminClaim) return json({ error: "Forbidden" }, 403);

    // Resolve the caller's role (admin_users table, with a safe fallback
    // to server-verified app_metadata when that table does not exist).
    const authUser = await resolveAdminUser(
      adminClient,
      user.id,
      user.email ?? "",
      (user.app_metadata ?? {}) as Record<string, unknown>
    );
    if (!authUser || authUser.suspended) {
      return json({ error: "Forbidden: admin account is suspended or not recognized" }, 403);
    }

    const role = authUser.role;

    // ---- STATS (admin, support) ----
    // The admin_stats RPC does not exist on this project, so the counts
    // are computed directly from the tables that do exist. If any count
    // query fails, a clear error is returned instead of fake numbers.
    if (path === "/stats" && req.method === "GET") {
      if (role === "support" || role === "admin" || role === "super_admin") {
        const dayStart = new Date();
        dayStart.setUTCHours(0, 0, 0, 0);
        const todayIso = dayStart.toISOString();
        // Full AdminStats contract (src/lib/types.ts): 12 fields. Every value
        // is computed from the live tables; an empty table yields 0 / [] —
        // never a fabricated number. (White-screen fix 2026-12-03: the
        // earlier /stats returned only 6 fields, so DashboardTab crashed on
        // total_cost_usd.toFixed(4) / total_tokens / recent_errors.length.)
        const counts = await Promise.all([
          adminClient.from("chat_threads").select("id", { count: "exact", head: true }),
          adminClient.from("chat_messages").select("id", { count: "exact", head: true }),
          adminClient.from("projects").select("id", { count: "exact", head: true }),
          adminClient.from("project_files").select("id", { count: "exact", head: true }),
          adminClient.from("memories").select("id", { count: "exact", head: true }),
          adminClient.from("usage_logs").select("id", { count: "exact", head: true }),
          adminClient.from("error_logs").select("id", { count: "exact", head: true }),
          adminClient.from("usage_logs").select("id", { count: "exact", head: true }).gte("created_at", todayIso),
          adminClient.from("error_logs").select("id", { count: "exact", head: true }).gte("created_at", todayIso),
        ]);
        const failed = counts.find((c) => c.error);
        if (failed) {
          return json({ error: "Dashboard statistics are unavailable: a required table could not be read." }, 400);
        }
        const usage = await adminClient
          .from("usage_logs")
          .select("prompt_tokens,completion_tokens,estimated_cost_usd");
        if (usage.error) {
          return json({ error: "Dashboard statistics are unavailable: usage_logs could not be read." }, 400);
        }
        const usageRows = usage.data ?? [];
        let totalTokens = 0;
        let totalCostUsd = 0;
        for (const row of usageRows) {
          totalTokens += (row.prompt_tokens ?? 0) + (row.completion_tokens ?? 0);
          totalCostUsd += Number(row.estimated_cost_usd ?? 0) || 0;
        }
        const recent = await adminClient
          .from("error_logs")
          .select("source,message,created_at")
          .order("created_at", { ascending: false })
          .limit(5);
        if (recent.error) {
          return json({ error: "Dashboard statistics are unavailable: error_logs could not be read." }, 400);
        }
        const stats = {
          total_threads: counts[0].count ?? 0,
          total_messages: counts[1].count ?? 0,
          total_projects: counts[2].count ?? 0,
          total_files: counts[3].count ?? 0,
          total_memory_entries: counts[4].count ?? 0,
          total_api_calls: counts[5].count ?? 0,
          error_count: counts[6].count ?? 0,
          total_tokens: totalTokens,
          total_cost_usd: totalCostUsd,
          calls_today: counts[7].count ?? 0,
          errors_today: counts[8].count ?? 0,
          recent_errors: (recent.data ?? []).map((e) => ({
            model: e.source ?? "unknown",
            error: e.message ?? "",
            created_at: e.created_at,
          })),
        };
        return json({ stats, role });
      }
      return json({ error: "Forbidden" }, 403);
    }

    // ---- SETTINGS GET (admin, support read-only) ----
    if (path === "/settings" && req.method === "GET") {
      if (role === "admin" || role === "super_admin" || role === "support") {
        const { data } = await adminClient
          .from("app_settings")
          .select("*")
          .eq("id", 1)
          .maybeSingle();
        return json({ settings: data, role });
      }
      return json({ error: "Forbidden" }, 403);
    }

    // ---- SETTINGS UPDATE (super_admin only) ----
    // Security hardening: only a super_admin may change app settings
    // (provider, model, system_prompt, fallback, tool toggles). A regular
    // admin can read settings (GET) but must not change them.
    if (path === "/settings" && req.method === "PUT") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can update settings" }, 403);
      }
      const body = await req.json();
      const allowed = [
        "app_name", "tagline", "theme", "accent_color",
        "chat_enabled", "voice_enabled", "app_builder_enabled",
        "provider", "model", "temperature", "max_tokens",
        "system_prompt", "show_usage_costs",
        "fallback_enabled", "fallback_provider", "fallback_model",
        "tool_web_search_enabled", "tool_memory_enabled",
        "cybersec_enabled", "cybersec_authorization_required",
        "tool_code_review_enabled", "tool_knowledge_enabled",
        "tool_deps_check_enabled",
      ];
      const patch: Record<string, unknown> = {};
      for (const k of allowed) if (k in body) patch[k] = body[k];
      patch.updated_at = new Date().toISOString();
      const { data, error } = await adminClient
        .from("app_settings")
        .update(patch)
        .eq("id", 1)
        .select()
        .maybeSingle();
      if (error) return json({ error: "Update failed" }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "update_settings", "app_settings", "config", "success", patch);
      return json({ settings: data });
    }

    // ---- GEMINI KEY TEST (super_admin only) ----
    // Security hardening: only a super_admin may test the provider keys
    // (the endpoint calls the provider with the server-side secret).
    if (path === "/test-key" && req.method === "POST") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can test keys" }, 403);
      }
      const key = Deno.env.get("GEMINI_API_KEY") ?? "";
      if (!key) return json({ ok: false, error: "No GEMINI_API_KEY secret is set." });
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${key}`
      );
      if (!r.ok) {
        const d = await r.json();
        return json({ ok: false, error: d?.error?.message ?? `HTTP ${r.status}` });
      }
      const d = await r.json();
      const models = (d.models ?? []).map((m: { name: string }) =>
        m.name.replace("models/", "")
      );
      return json({ ok: true, models });
    }

    // ---- GROQ KEY TEST (super_admin only) ----
    // Security hardening: only a super_admin may test the provider keys.
    if (path === "/test-groq-key" && req.method === "POST") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can test keys" }, 403);
      }
      const key = Deno.env.get("GROQ_API_KEY") ?? "";
      if (!key) return json({ ok: false, error: "No GROQ_API_KEY secret is set." });
      const r = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!r.ok) {
        let msg = `HTTP ${r.status}`;
        try { const d = await r.json(); msg = d?.error?.message ?? msg; } catch { /* ignore */ }
        return json({ ok: false, error: msg });
      }
      const d = await r.json();
      const models = (d.data ?? []).map((m: { id: string }) => m.id);
      return json({ ok: true, models });
    }

    // ---- LIST ALL PROJECTS (admin, super_admin) ----
    if (path === "/projects" && req.method === "GET") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      // NOTE: the "generated_files" relation does not exist on this
      // project (project files live in project_files), so the embed
      // is dropped; the frontend does not use the file count.
      const { data, error } = await adminClient
        .from("projects")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) return json({ error: "Failed to load projects" }, 400);
      return json({ projects: data });
    }

    // ---- DELETE PROJECT (super_admin only — destructive) ----
    if (path.startsWith("/projects/") && req.method === "DELETE") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can delete projects" }, 403);
      }
      const id = path.split("/")[2];
      const { error } = await adminClient.from("projects").delete().eq("id", id);
      if (error) return json({ error: "Delete failed" }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "delete_project", id, "project", "success", { id });
      return json({ ok: true });
    }

    // ---- LIST ALL MEMORY ENTRIES (admin, super_admin) ----
    if (path === "/memory" && req.method === "GET") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      // The live table is "memories" (memory_entries does not exist).
      // owner_label/thread_id have no column here, so they are null.
      const { data, error } = await adminClient
        .from("memories")
        .select("id, user_id, kind, content, created_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) return json({ error: "Failed to load memory entries" }, 400);
      return json({
        entries: (data ?? []).map((m) => ({
          id: m.id,
          user_id: m.user_id,
          owner_label: null,
          thread_id: null,
          content: m.content,
          kind: m.kind,
          created_at: m.created_at,
        })),
      });
    }

    // ---- DELETE MEMORY ENTRY (admin, super_admin) ----
    if (path.startsWith("/memory/") && !path.includes("clear-all") && req.method === "DELETE") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      const id = path.split("/")[2];
      const { error } = await adminClient
        .from("memories")
        .delete()
        .eq("id", id);
      if (error) return json({ error: "Delete failed" }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "delete_memory", id, "memory", "success", { id });
      return json({ ok: true });
    }

    // ---- CLEAR ALL MEMORY (super_admin only — destructive) ----
    if (path === "/memory/clear-all" && req.method === "DELETE") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can clear all memory" }, 403);
      }
      const { error } = await adminClient.from("memories").delete().neq("id", "00000000-0000-0000-0000-000000000000");
      if (error) return json({ error: "Clear failed" }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "clear_all_memory", "memories", "table", "success", null);
      return json({ ok: true });
    }

    // ---- LIST ALL KNOWLEDGE ENTRIES (admin, super_admin) ----
    if (path === "/knowledge" && req.method === "GET") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      // The live table is "knowledge_items" (knowledge_entries does not
      // exist). Fields with no column here (tags, is_shared, visibility,
      // document/chunk ids, owner_label, thread_id) are returned as
      // honest empty/null values, never invented.
      const { data, error } = await adminClient
        .from("knowledge_items")
        .select("id, user_id, title, subject, level, content, source_url, progress_percent, created_at, updated_at")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) return json({ error: "Failed to load knowledge entries" }, 400);
      return json({
        entries: (data ?? []).map((k) => ({
          id: k.id,
          user_id: k.user_id,
          owner_label: null,
          thread_id: null,
          title: k.title,
          content: k.content,
          tags: [],
          source: k.source_url,
          category: k.subject,
          visibility: "private",
          is_shared: false,
          document_id: null,
          chunk_index: null,
          total_chunks: null,
          level: k.level,
          progress_percent: k.progress_percent,
          created_at: k.created_at,
          updated_at: k.updated_at,
        })),
      });
    }

    // ---- ADD SHARED KNOWLEDGE ENTRY (admin, super_admin) ----
    if (path === "/knowledge" && req.method === "POST") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      const body = await req.json();
      const title = String(body.title ?? "").trim().slice(0, 200);
      const content = String(body.content ?? "").trim().slice(0, 50000);
      const source = String(body.source ?? "admin-shared").trim().slice(0, 64);
      const category = String(body.category ?? "admin-shared").trim().slice(0, 64);
      const tagsRaw = Array.isArray(body.tags) ? body.tags : [];
      const tags = tagsRaw.filter((t: unknown) => typeof t === "string").map((t: string) => String(t).slice(0, 64)).slice(0, 20);
      const isShared = body.is_shared === true;
      const visibility = isShared ? "shared" : "private";
      if (!title || !content) {
        return json({ error: "Title and content are required." }, 400);
      }
      // knowledge_items has no tags/visibility/is_shared columns, so
      // only the mappable fields are stored (title, content, subject,
      // source_url); the rest are intentionally not saved.
      const { data, error } = await adminClient
        .from("knowledge_items")
        .insert({
          user_id: authUser.id,
          title,
          content,
          subject: category,
          source_url: source,
          level: "intermediate",
          progress_percent: 0,
        })
        .select()
        .maybeSingle();
      if (error) return json({ error: "Insert failed." }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "add_knowledge", data?.id ?? "", "knowledge", "success", { title, is_shared: isShared });
      return json({ entry: data ? { id: data.id, user_id: data.user_id, owner_label: null, thread_id: null, title: data.title, content: data.content, tags: [], source: data.source_url, category: data.subject, visibility: "private", is_shared: false, document_id: null, chunk_index: null, total_chunks: null, level: data.level, progress_percent: data.progress_percent, created_at: data.created_at, updated_at: data.updated_at } : null });
    }

    // ---- EDIT KNOWLEDGE ENTRY (admin, super_admin) ----
    if (path.startsWith("/knowledge/") && !path.includes("clear-all") && req.method === "PUT") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      const id = path.split("/")[2];
      const body = await req.json();
      const patch: Record<string, unknown> = {};
      if (typeof body.title === "string") patch.title = body.title.trim().slice(0, 200);
      if (typeof body.content === "string") patch.content = body.content.trim().slice(0, 50000);
      if (typeof body.source === "string") patch.source_url = body.source.trim().slice(0, 64);
      if (typeof body.category === "string") patch.subject = body.category.trim().slice(0, 64);
      // NOTE: tags / is_shared have no column in knowledge_items and are
      // intentionally not stored.
      patch.updated_at = new Date().toISOString();
      const { data, error } = await adminClient
        .from("knowledge_items")
        .update(patch)
        .eq("id", id)
        .select()
        .maybeSingle();
      if (error) return json({ error: "Update failed." }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "edit_knowledge", id, "knowledge", "success", patch);
      return json({ entry: data ? { id: data.id, user_id: data.user_id, owner_label: null, thread_id: null, title: data.title, content: data.content, tags: [], source: data.source_url, category: data.subject, visibility: "private", is_shared: false, document_id: null, chunk_index: null, total_chunks: null, level: data.level, progress_percent: data.progress_percent, created_at: data.created_at, updated_at: data.updated_at } : null });
    }

    // ---- DELETE KNOWLEDGE ENTRY (admin, super_admin) ----
    if (path.startsWith("/knowledge/") && !path.includes("clear-all") && req.method === "DELETE") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      const id = path.split("/")[2];
      const { error } = await adminClient
        .from("knowledge_items")
        .delete()
        .eq("id", id);
      if (error) return json({ error: "Delete failed" }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "delete_knowledge", id, "knowledge", "success", { id });
      return json({ ok: true });
    }

    // ---- CLEAR ALL KNOWLEDGE (super_admin only — destructive) ----
    if (path === "/knowledge/clear-all" && req.method === "DELETE") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can clear all knowledge" }, 403);
      }
      const { error } = await adminClient.from("knowledge_items").delete().neq("id", "00000000-0000-0000-0000-000000000000");
      if (error) return json({ error: "Clear failed" }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "clear_all_knowledge", "knowledge_items", "table", "success", null);
      return json({ ok: true });
    }

    // ---- USAGE LOGS (admin, support) ----
    if (path === "/usage" && req.method === "GET") {
      if (role !== "admin" && role !== "super_admin" && role !== "support") {
        return json({ error: "Forbidden" }, 403);
      }
      const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
      const perPage = 50;
      const from = (page - 1) * perPage;
      const to = from + perPage - 1;
      // The live table is "usage_logs" (api_usage_logs does not exist).
      // total_tokens is derived (prompt + completion); feature is the
      // endpoint that was called. Both are real values, never invented.
      const { data, error, count } = await adminClient
        .from("usage_logs")
        .select("*", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(from, to);
      if (error) return json({ error: "Failed to load usage logs" }, 400);
      const logs = (data ?? []).map((l) => ({
        ...l,
        total_tokens: (l.prompt_tokens ?? 0) + (l.completion_tokens ?? 0),
        feature: l.endpoint ?? null,
      }));
      return json({ logs, total: count, page, perPage });
    }

    // ---- AUDIT EVENTS (admin, support) ----
    if (path === "/events" && req.method === "GET") {
      if (role !== "admin" && role !== "super_admin" && role !== "support") {
        return json({ error: "Forbidden" }, 403);
      }
      // The live table is "audit_logs" (admin_events does not exist).
      // outcome comes from the log metadata when present, otherwise
      // "success" (audit rows record actions that happened).
      const { data, error } = await adminClient
        .from("audit_logs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) return json({ error: "Failed to load audit logs" }, 400);
      const events = (data ?? []).map((a) => ({
        id: a.id,
        action: a.action,
        target_type: a.entity_type,
        target: a.entity_id,
        admin_id: a.user_id,
        outcome:
          a.metadata && typeof a.metadata === "object" && "outcome" in (a.metadata as Record<string, unknown>)
            ? String((a.metadata as Record<string, unknown>).outcome)
            : "success",
        created_at: a.created_at,
      }));
      return json({ events });
    }

    // ---- USERS LIST (super_admin only) ----
    if (path === "/users" && req.method === "GET") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can view users" }, 403);
      }
      const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
      const perPage = 50;
      const search = url.searchParams.get("search") ?? "";
      const {
        data: { users },
        error: le,
      } = await adminClient.auth.admin.listUsers({ page, perPage });
      if (le) return json({ error: "Failed to list users" }, 400);

      // Fetch admin roles for these users.
      const userIds = (users ?? []).map((u) => u.id);
      let adminRoles: Record<string, { role: string; suspended: boolean }> = {};
      if (userIds.length > 0) {
        const { data: auData } = await adminClient
          .from("admin_users")
          .select("user_id, role, suspended")
          .in("user_id", userIds);
        for (const au of auData ?? []) {
          adminRoles[au.user_id] = { role: au.role, suspended: au.suspended };
        }
      }

      // Filter by search query (email contains).
      let filtered = users ?? [];
      if (search) {
        const q = search.toLowerCase();
        filtered = filtered.filter((u) =>
          (u.email ?? "").toLowerCase().includes(q)
        );
      }

      const result = filtered.map((u) => ({
        id: u.id,
        email: u.email,
        created_at: u.created_at,
        last_sign_in_at: u.last_sign_in_at,
        banned: u.banned_until !== null && u.banned_until !== undefined,
        is_admin: (u.app_metadata?.is_admin as boolean) === true,
        // admin_users does not exist on this project, so fall back to
        // the server-verified app_metadata role for display.
        admin_role: adminRoles[u.id]?.role ?? ((u.app_metadata?.admin_role as string) ?? null),
        admin_suspended: adminRoles[u.id]?.suspended ?? false,
      }));

      return json({ users: result, page, perPage, role });
    }

    // ---- GRANT ADMIN ROLE (super_admin only) ----
    if (path === "/users/grant" && req.method === "POST") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can grant roles" }, 403);
      }
      const body = await req.json();
      const targetUserId: string = body.userId ?? "";
      const targetRole: string = body.role ?? "admin";
      if (!targetUserId) return json({ error: "userId is required" }, 400);
      if (!["super_admin", "admin", "support"].includes(targetRole)) {
        return json({ error: "Invalid role" }, 400);
      }
      if (targetUserId === authUser.id) {
        return json({ error: "Cannot modify your own role" }, 400);
      }
      // The grant_admin_role RPC does not exist on this project, so the
      // grant is performed directly (server-side, service-role client):
      // 1) merge the admin flags into the target's app_metadata
      //    (merge, never replace, so provider info is kept),
      // 2) set the profile role (DB-level admin for RLS is_admin()).
      // There is no admin_users table on this project, so no record is
      // written there (the code falls back to app_metadata). The profiles
      // update is checked: if it fails, the grant reports an error instead
      // of {ok:true} — a partial grant must never look successful.
      const { data: target, error: te } = await adminClient.auth.admin.getUserById(targetUserId);
      if (te || !target?.user) return json({ error: "User not found." }, 400);
      const nextMeta: Record<string, unknown> = {
        ...((target.user.app_metadata ?? {}) as Record<string, unknown>),
      };
      nextMeta["is_admin"] = true;
      nextMeta["admin_role"] = targetRole;
      const { error: ue } = await adminClient.auth.admin.updateUserById(targetUserId, {
        app_metadata: nextMeta,
      });
      if (ue) return json({ error: "Failed to grant admin role." }, 400);
      const { error: pe } = await adminClient.from("profiles").update({ role: "admin" }).eq("id", targetUserId);
      if (pe) {
        // The Auth metadata was already set above, but the DB-level role
        // was not — report the partial failure honestly instead of {ok:true}.
        // (The guard_profile_privileges() trigger can reject this update;
        // the fix is the Dashboard one-line UPDATE, not a silent success.)
        await logAdminEvent(adminClient, authUser.id, role, "grant_admin_role", targetUserId, "user", "error", { role: targetRole, error: pe.message });
        return json({ error: "Admin role granted in Auth, but the profile role could not be set. Please set profiles.role='admin' from the Supabase Dashboard." }, 500);
      }
      await logAdminEvent(adminClient, authUser.id, role, "grant_admin_role", targetUserId, "user", "success", { role: targetRole });
      return json({ ok: true });
    }

    // ---- REVOKE ADMIN ROLE (super_admin only) ----
    if (path === "/users/revoke" && req.method === "POST") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can revoke roles" }, 403);
      }
      const body = await req.json();
      const targetUserId: string = body.userId ?? "";
      if (!targetUserId) return json({ error: "userId is required" }, 400);
      if (targetUserId === authUser.id) {
        return json({ error: "Cannot revoke your own admin role" }, 400);
      }
      // The revoke_admin_role RPC does not exist on this project, so the
      // revoke is performed directly (server-side, service-role client).
      const { data: target, error: te } = await adminClient.auth.admin.getUserById(targetUserId);
      if (te || !target?.user) return json({ error: "User not found." }, 400);
      const nextMeta: Record<string, unknown> = {
        ...((target.user.app_metadata ?? {}) as Record<string, unknown>),
      };
      delete nextMeta["admin_role"];
      nextMeta["is_admin"] = false;
      const { error: ue } = await adminClient.auth.admin.updateUserById(targetUserId, {
        app_metadata: nextMeta,
      });
      if (ue) return json({ error: "Failed to revoke admin role." }, 400);
      // The profiles update is checked (unlike before): if it fails, the
      // Auth metadata change is ROLLED BACK so the user is not left in a
      // half-revoked state (app_metadata says not-admin, profiles still
      // 'admin', is_admin() still true). A partial revoke must never look
      // successful.
      const { error: pe } = await adminClient.from("profiles").update({ role: "user" }).eq("id", targetUserId);
      if (pe) {
        const { error: rbErr } = await adminClient.auth.admin.updateUserById(targetUserId, {
          app_metadata: (target.user.app_metadata ?? {}) as Record<string, unknown>,
        });
        await logAdminEvent(adminClient, authUser.id, role, "revoke_admin_role", targetUserId, "user", "error", { error: pe.message, rollback_failed: !!rbErr });
        if (rbErr) {
          return json({ error: "Admin role revoked in Auth, but the profile role could not be set AND the Auth rollback failed. The user may be in an inconsistent state (app_metadata not-admin, profiles still admin). Please set profiles.role='user' from the Supabase Dashboard." }, 500);
        }
        return json({ error: "Admin role revoked in Auth, but the profile role could not be set. The Auth change has been rolled back. Please try again." }, 500);
      }
      await adminClient.from("admin_users").delete().eq("user_id", targetUserId);
      await logAdminEvent(adminClient, authUser.id, role, "revoke_admin_role", targetUserId, "user", "success", {});
      return json({ ok: true });
    }

    // ---- SUSPEND / UNSUSPEND ADMIN (super_admin only) ----
    if (path === "/users/suspend" && req.method === "POST") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can suspend admins" }, 403);
      }
      const body = await req.json();
      const targetUserId: string = body.userId ?? "";
      const suspended: boolean = body.suspended ?? true;
      if (!targetUserId) return json({ error: "userId is required" }, 400);
      if (targetUserId === authUser.id) {
        return json({ error: "Cannot suspend your own account" }, 400);
      }
      // Suspension cannot be stored: the set_admin_suspended RPC and the
      // admin_users table (where "suspended" lives) do not exist on this
      // project. Return a clear error instead of pretending it worked.
      // Use Ban (auth-level) to block an account instead.
      return json({ error: `Suspension (${suspended ? "suspend" : "unsuspend"}) is unavailable: the admin_users table does not exist on this project. Use Ban to block an account.` }, 400);
    }

    // ---- BAN / UNBAN USER (super_admin only — auth-level ban) ----
    if (path === "/users/ban" && req.method === "POST") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can ban users" }, 403);
      }
      const body = await req.json();
      const targetUserId: string = body.userId ?? "";
      const banned: boolean = body.banned ?? true;
      if (!targetUserId) return json({ error: "userId is required" }, 400);
      if (targetUserId === authUser.id) {
        return json({ error: "Cannot ban your own account" }, 400);
      }
      const { error: be } = await adminClient.auth.admin.updateUserById(targetUserId, {
        ban_duration: banned ? "876000h" : "none",
      });
      if (be) {
        return json({ error: "Failed to update ban status" }, 400);
      }
      await logAdminEvent(adminClient, authUser.id, role, banned ? "ban_user" : "unban_user", targetUserId, "user", "success", { target: targetUserId });
      return json({ ok: true });
    }

    // ---- LIST ALL USER DOCUMENTS (admin, super_admin) ----
    if (path === "/documents" && req.method === "GET") {
      if (role !== "admin" && role !== "super_admin") {
        return json({ error: "Forbidden" }, 403);
      }
      const { data, error } = await adminClient
        .from("user_documents")
        .select("id, user_id, owner_label, title, file_name, file_type, file_size, chunk_count, status, error_message, created_at, updated_at")
        .order("created_at", { ascending: false })
        .limit(100);
      if (error) return json({ error: "Failed to load documents" }, 400);
      return json({ documents: data });
    }

    // ---- DELETE USER DOCUMENT (super_admin only — cascades to chunks) ----
    if (path.startsWith("/documents/") && req.method === "DELETE") {
      if (role !== "super_admin") {
        return json({ error: "Forbidden: only super admins can delete documents" }, 403);
      }
      const id = path.split("/")[2];
      // Get storage_path before deleting the record
      const { data: doc } = await adminClient
        .from("user_documents")
        .select("storage_path")
        .eq("id", id)
        .maybeSingle();
      if (doc?.storage_path) {
        await adminClient.storage.from("user-documents").remove([doc.storage_path]);
      }
      const { error } = await adminClient.from("user_documents").delete().eq("id", id);
      if (error) return json({ error: "Delete failed." }, 400);
      await logAdminEvent(adminClient, authUser.id, role, "delete_document", id, "document", "success", { id });
      return json({ ok: true });
    }

    return json({ error: "Not found" }, 404);
  } catch (err) {
    return json(
      { error: "Internal error" },
      500
    );
  }
});

// Resolve the caller's admin role.
// Primary source: the admin_users table (role + suspended).
// Fallback: the server-verified app_metadata from Supabase Auth.
//   The admin_users table does not exist on this project, so a lookup
//   there fails. In that case we trust ONLY app_metadata, which comes
//   from getUser() with the service-role client — it is server-controlled
//   and the user cannot change it. user_metadata and anything the client
//   sends are never trusted here.
//   This function is only reached after app_metadata.is_admin === true
//   was verified, so the fallback only decides WHICH admin role applies.
//   A missing/invalid admin_role in metadata defaults to "admin"
//   (least privilege); "super_admin" is never assumed.
async function resolveAdminUser(
  client: ReturnType<typeof createClient>,
  userId: string,
  email: string,
  appMetadata: Record<string, unknown>
): Promise<AuthUser | null> {
  const { data, error } = await client
    .from("admin_users")
    .select("role, suspended")
    .eq("user_id", userId)
    .maybeSingle();

  if (!error && data) {
    return {
      id: userId,
      email,
      role: data.role as AdminRole,
      suspended: data.suspended as boolean,
    };
  }

  if (!error && !data) {
    // Table exists but the user is not in it: seed as super_admin
    // (the original admin from the setup flow).
    const { error: ie } = await client
      .from("admin_users")
      .insert({ user_id: userId, role: "super_admin" });

    if (!ie) {
      return { id: userId, email, role: "super_admin", suspended: false };
    }

    // Insert may have failed due to a race; try to read again.
    const { data: retry } = await client
      .from("admin_users")
      .select("role, suspended")
      .eq("user_id", userId)
      .maybeSingle();
    if (retry) {
      return {
        id: userId,
        email,
        role: retry.role as AdminRole,
        suspended: retry.suspended as boolean,
      };
    }
    // Fall through to the metadata fallback below.
  }

  // admin_users is unavailable (table missing) or the seed failed:
  // resolve the role from server-verified app_metadata only.
  const metaRole = appMetadata?.admin_role;
  const role: AdminRole =
    metaRole === "super_admin" || metaRole === "admin" || metaRole === "support"
      ? metaRole
      : "admin";
  return { id: userId, email, role, suspended: false };
}

// Best-effort admin audit log into the existing audit_logs table.
// The log_admin_event RPC does not exist on this project, so the old
// rpc() calls failed silently and no admin action was ever recorded.
// This never throws and never fails the admin action it logs.
async function logAdminEvent(
  client: ReturnType<typeof createClient>,
  actorId: string,
  actorRole: string,
  action: string,
  target: string,
  targetType: string,
  outcome: string,
  detail: unknown
): Promise<void> {
  try {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target);
    await client.from("audit_logs").insert({
      user_id: actorId,
      actor_role: actorRole,
      action,
      entity_type: targetType,
      entity_id: isUuid ? target : null,
      metadata: { target, outcome, detail: detail ?? null },
    });
  } catch {
    // Audit logging must never break the admin action.
  }
}

async function handleSetup(req: Request): Promise<Response> {
  if (!ADMIN_SETUP_KEY) {
    return json(
      { error: "Admin setup is not available. ADMIN_SETUP_KEY secret is not set." },
      503
    );
  }
  const body = await req.json();
  const providedKey: string = body.setupKey ?? "";
  if (providedKey.length !== ADMIN_SETUP_KEY.length || !timingSafeEqual(providedKey, ADMIN_SETUP_KEY)) {
    return json({ error: "Invalid setup key." }, 403);
  }
  const email: string = body.email ?? "";
  const password: string = body.password ?? "";
  if (!email || !password) {
    return json({ error: "Email and password are required." }, 400);
  }
  if (password.length < 8) {
    return json({ error: "Password must be at least 8 characters." }, 400);
  }

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false },
  });

  const { data: existing } = await admin.auth.admin.listUsers();
  const hasAdmin = (existing?.users ?? []).some(
    (u) => (u.app_metadata?.is_admin as boolean) === true
  );
  if (hasAdmin) {
    return json({ error: "An admin already exists. Setup is locked." }, 409);
  }

  const { data: created, error: ce } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    app_metadata: { is_admin: true },
  });
  if (ce) return json({ error: "Failed to create admin account" }, 400);

  // Seed the admin_users table with super_admin role.
  if (created.user?.id) {
    await admin.from("admin_users").upsert({
      user_id: created.user.id,
      role: "super_admin",
    });
  }

  await logAdminEvent(admin, created.user?.id ?? "", "super_admin", "admin_setup", created.user?.id ?? "", "user", "success", { email });

  return json({ ok: true, userId: created.user?.id });
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function json(obj: unknown, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
