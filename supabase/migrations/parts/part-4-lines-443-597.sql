-- ============================================================
-- RLS: সব ১৯টি টেবিলে Enable
-- ============================================================
alter table public.profiles        enable row level security;
alter table public.chat_threads    enable row level security;
alter table public.chat_messages   enable row level security;
alter table public.memories        enable row level security;
alter table public.knowledge_items enable row level security;
alter table public.documents       enable row level security;
alter table public.agent_tasks     enable row level security;
alter table public.agent_steps     enable row level security;
alter table public.agent_approvals enable row level security;
alter table public.agent_tool_calls enable row level security;
alter table public.projects        enable row level security;
alter table public.project_files   enable row level security;
alter table public.project_builds  enable row level security;
alter table public.usage_logs      enable row level security;
alter table public.usage_quotas    enable row level security;
alter table public.audit_logs      enable row level security;
alter table public.error_logs      enable row level security;
alter table public.system_settings enable row level security;
alter table public.backup_jobs     enable row level security;

-- ---------- Owner-only নীতি (User Data Isolation) ----------
-- প্যাটার্ন: প্রতিটি user-scoped টেবিলে
--   using (auth.uid() = user_id) with check (auth.uid() = user_id)
-- profiles-এর ক্ষেত্রে user_id-এর বদলে id।

drop policy if exists "profiles_own" on public.profiles;
create policy "profiles_own" on public.profiles
  for all using (auth.uid() = id or public.is_admin())
  -- [PATCH P-01] Admin যাতে অন্য User-এর Profile ঠিক করতে পারে;
  -- role/plan পরিবর্তন তবু Guard Trigger-এ আটকাবে (Admin ছাড়া)।
  with check (auth.uid() = id or public.is_admin());

drop policy if exists "threads_own" on public.chat_threads;
create policy "threads_own" on public.chat_threads
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "messages_own" on public.chat_messages;
create policy "messages_own" on public.chat_messages
  for all using (auth.uid() = user_id)
  -- [PATCH P-03] Parent Thread Ownership: অন্যের Thread-এ নিজের
  -- user_id দিয়ে Message ঢোকানো যাবে না।
  with check (auth.uid() = user_id
    and exists (select 1 from public.chat_threads t
                where t.id = thread_id and t.user_id = auth.uid()));

drop policy if exists "memories_own" on public.memories;
create policy "memories_own" on public.memories
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "knowledge_own" on public.knowledge_items;
create policy "knowledge_own" on public.knowledge_items
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "documents_own" on public.documents;
create policy "documents_own" on public.documents
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "agent_tasks_own" on public.agent_tasks;
create policy "agent_tasks_own" on public.agent_tasks
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "agent_steps_own" on public.agent_steps;
create policy "agent_steps_own" on public.agent_steps
  for all using (auth.uid() = user_id)
  -- [PATCH P-02] Parent Task Ownership বাধ্যতামূলক।
  with check (auth.uid() = user_id
    and exists (select 1 from public.agent_tasks t
                where t.id = task_id and t.user_id = auth.uid()));

drop policy if exists "agent_approvals_own" on public.agent_approvals;
create policy "agent_approvals_own" on public.agent_approvals
  for all using (auth.uid() = user_id)
  -- [PATCH P-02] Task Ownership + Step অবশ্যই একই Task-এর হতে হবে।
  with check (auth.uid() = user_id
    and exists (select 1 from public.agent_tasks t
                where t.id = task_id and t.user_id = auth.uid())
    and (step_id is null
         or exists (select 1 from public.agent_steps s
                    where s.id = step_id and s.task_id = task_id)));

drop policy if exists "tool_calls_own" on public.agent_tool_calls;
create policy "tool_calls_own" on public.agent_tool_calls
  for all using (auth.uid() = user_id)
  -- [PATCH P-02] Task Ownership + Step-Task সামঞ্জস্য বাধ্যতামূলক।
  with check (auth.uid() = user_id
    and exists (select 1 from public.agent_tasks t
                where t.id = task_id and t.user_id = auth.uid())
    and (step_id is null
         or exists (select 1 from public.agent_steps s
                    where s.id = step_id and s.task_id = task_id)));

drop policy if exists "projects_own" on public.projects;
create policy "projects_own" on public.projects
  for all using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "project_files_own" on public.project_files;
create policy "project_files_own" on public.project_files
  for all using (auth.uid() = user_id)
  -- [PATCH P-04] Parent Project Ownership বাধ্যতামূলক।
  with check (auth.uid() = user_id
    and exists (select 1 from public.projects p
                where p.id = project_id and p.user_id = auth.uid()));

drop policy if exists "project_builds_own" on public.project_builds;
create policy "project_builds_own" on public.project_builds
  for all using (auth.uid() = user_id)
  -- [PATCH P-04] Parent Project Ownership বাধ্যতামূলক।
  with check (auth.uid() = user_id
    and exists (select 1 from public.projects p
                where p.id = project_id and p.user_id = auth.uid()));

drop policy if exists "usage_logs_own_read" on public.usage_logs;
create policy "usage_logs_own_read" on public.usage_logs
  for select using (auth.uid() = user_id or public.is_admin());
-- usage_logs-এ Insert শুধু Service Role (Edge Function) দিয়ে;
-- ক্লায়েন্টের জন্য কোনো Insert Policy নেই = Default Deny।

drop policy if exists "quotas_own_read" on public.usage_quotas;
create policy "quotas_own_read" on public.usage_quotas
  for select using (auth.uid() = user_id or public.is_admin());
drop policy if exists "quotas_admin_write" on public.usage_quotas;
create policy "quotas_admin_write" on public.usage_quotas
  for update using (public.is_admin()) with check (public.is_admin());

-- ---------- Admin-only টেবিল ----------
drop policy if exists "audit_admin_read" on public.audit_logs;
create policy "audit_admin_read" on public.audit_logs
  for select using (public.is_admin());

drop policy if exists "errors_admin_read" on public.error_logs;
create policy "errors_admin_read" on public.error_logs
  for select using (public.is_admin());
drop policy if exists "errors_own_insert" on public.error_logs;
create policy "errors_own_insert" on public.error_logs
  for insert with check (auth.uid() = user_id);

drop policy if exists "settings_all_read" on public.system_settings;
create policy "settings_all_read" on public.system_settings
  for select using (auth.role() = 'authenticated');
drop policy if exists "settings_admin_write" on public.system_settings;
create policy "settings_admin_write" on public.system_settings
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "backups_admin" on public.backup_jobs;
create policy "backups_admin" on public.backup_jobs
  for all using (public.is_admin()) with check (public.is_admin());
