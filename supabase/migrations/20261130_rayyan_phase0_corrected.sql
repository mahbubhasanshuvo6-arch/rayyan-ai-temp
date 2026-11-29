-- ============================================================
-- Rayyan AI — Phase 0 Foundation Migration
-- Version: 2.1 (Security-Reviewed, Non-Destructive Correction) | Date: 2026-11-29
-- v2.1 পরিবর্তন: Security Review-এর Patch P-01..P-08 প্রয়োগ করা হয়েছে।
-- কোনো Table/Data Drop নেই; সব Patch-এর Rollback Security Review PDF-এ।
-- সতর্কতা: এই ফাইল এখনো কোনো Database-এ Execute করা হয়নি।
-- Database: Supabase Cloud (PostgreSQL 15+)
-- ভাষা নোট: স্কিমা ও কমেন্ট ইংরেজিতে (টেকনিক্যাল স্ট্যান্ডার্ড),
-- UI/উত্তর বাংলায় হবে অ্যাপ্লিকেশন লেয়ারে।
--
-- ১৯টি টেবিল:
--  1 profiles            11 projects
--  2 chat_threads        12 project_files
--  3 chat_messages       13 project_builds
--  4 memories            14 usage_logs
--  5 knowledge_items     15 usage_quotas
--  6 documents           16 audit_logs
--  7 agent_tasks         17 error_logs
--  8 agent_steps         18 system_settings
--  9 agent_approvals     19 backup_jobs
-- 10 agent_tool_calls
--
-- নিরাপত্তা নীতি: সব টেবিলে RLS ON, API Key কখনো এই DB-তে
-- প্লেইন টেক্সটে নয়, সব Secret শুধু Server-side Vault-এ।
-- ============================================================

create extension if not exists "pgcrypto";
create extension if not exists "uuid-ossp";
-- Supabase-তে pgvector সাধারণত extensions স্কিমায় থাকে:
create extension if not exists "vector" with schema extensions;
-- memories.embedding-এর জন্য নিচে extensions.vector ব্যবহার করা হয়েছে

-- ---------- Helper functions ----------
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;

-- [PATCH P-07] is_admin() plpgsql করা হয়েছে: SQL-language function-এর
-- Body Creation-এর সময়ই যাচাই হয়, আর এই Function profiles টেবিলের
-- আগেই তৈরি — Clean DB-তে 'relation profiles does not exist' Error-এর
-- ঝুঁকি ছিল। plpgsql Body Lazy-validate হয়, তাই Order-safe।
create or replace function public.is_admin()
returns boolean language plpgsql stable security definer
set search_path = public as $$
begin
  return exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
end; $$;

create or replace function public.current_user_id()
returns uuid language sql stable as $$
  select auth.uid();
$$;

-- ============================================================
-- 1. profiles — auth.users-এর সম্প্রসারণ, role ও পছন্দ
-- ============================================================
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  display_name text,
  avatar_url text,
  role text not null default 'user' check (role in ('user','admin')),
  preferred_language text not null default 'bn'
    check (preferred_language in ('bn','en')),
  timezone text default 'Asia/Dhaka',
  plan text not null default 'free' check (plan in ('free','pro')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create or replace trigger trg_profiles_updated before update on public.profiles
  for each row execute function public.set_updated_at();

-- [PATCH P-01] Privilege-Escalation Guard: RLS WITH CHECK পুরোনো
-- (OLD) মানের সঙ্গে তুলনা করতে পারে না, তাই role/plan পরিবর্তন
-- আটকাতে আলাদা BEFORE UPDATE Trigger লাগে। Admin বা Service Role
-- ছাড়া কেউ নিজের (বা অন্যের) role/plan বদলাতে পারবে না।
-- Trigger নামের বর্ণানুক্রমে এটি trg_profiles_updated-এর আগে চলে।
create or replace function public.guard_profile_privileges()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  if (new.role is distinct from old.role
      or new.plan is distinct from old.plan)
     and not (coalesce(auth.role(), '') = 'service_role'
              or public.is_admin()) then
    raise exception 'role/plan can only be changed by an admin or service role'
      using errcode = '42501';
  end if;
  return new;
end; $$;
revoke all on function public.guard_profile_privileges() from public;
drop trigger if exists trg_guard_profile_privileges on public.profiles;
create trigger trg_guard_profile_privileges
  before update on public.profiles
  for each row execute function public.guard_profile_privileges();

-- নতুন সাইনআপে স্বয়ংক্রিয় প্রোফাইল
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'display_name',''))
  on conflict (id) do nothing;
  insert into public.usage_quotas (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end; $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- 2-3. Chat — Supabase Cloud-ই মূল Storage
-- LocalStorage শুধু Offline Draft/Fallback (অ্যাপ লেয়ারে)
-- ============================================================
create table if not exists public.chat_threads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'নতুন চ্যাট',
  language text not null default 'bn' check (language in ('bn','en')),
  model_provider text check (model_provider in ('gemini','groq','openrouter')),
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_threads_user_updated
  on public.chat_threads(user_id, updated_at desc);
create or replace trigger trg_threads_updated before update on public.chat_threads
  for each row execute function public.set_updated_at();

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.chat_threads(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user','assistant','system','tool')),
  content text not null,
  provider text check (provider in ('gemini','groq','openrouter')),
  model text,
  prompt_tokens int not null default 0 check (prompt_tokens >= 0),
  completion_tokens int not null default 0 check (completion_tokens >= 0),
  sources jsonb not null default '[]'::jsonb,
  status text not null default 'complete'
    check (status in ('pending','complete','failed')),
  created_at timestamptz not null default now()
);
create index if not exists idx_messages_thread_created
  on public.chat_messages(thread_id, created_at);
create index if not exists idx_messages_user
  on public.chat_messages(user_id);

-- ============================================================
-- 4. memories — Long-term Memory (ব্যবহারকারীর অনুমোদিত তথ্য)
-- 5. knowledge_items — Learning / Knowledge Base
-- 6. documents — PDF / Word / Excel মেটাডেটা (ফাইল Storage-এ)
-- ============================================================
create table if not exists public.memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in
    ('preference','fact','project','goal','instruction')),
  content text not null,
  embedding extensions.vector(768),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_memories_user
  on public.memories(user_id, is_active);
create or replace trigger trg_memories_updated before update on public.memories
  for each row execute function public.set_updated_at();

create table if not exists public.knowledge_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  subject text,
  level text not null default 'beginner'
    check (level in ('beginner','intermediate','advanced')),
  content text not null default '',
  source_url text,
  progress_percent int not null default 0
    check (progress_percent between 0 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_knowledge_user
  on public.knowledge_items(user_id, subject);
create or replace trigger trg_knowledge_updated before update on public.knowledge_items
  for each row execute function public.set_updated_at();

create table if not exists public.documents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  file_name text not null,
  file_type text not null check (file_type in ('pdf','docx','xlsx','txt')),
  storage_path text not null,
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  status text not null default 'uploaded'
    check (status in ('uploaded','processing','ready','failed')),
  summary text,
  extracted_text text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_documents_user
  on public.documents(user_id, created_at desc);
create or replace trigger trg_documents_updated before update on public.documents
  for each row execute function public.set_updated_at();

-- ============================================================
-- 7-10. Agent System — Task, Steps, Approvals, Tool Calls
-- নীতি: Allowlist-এর বাইরে Tool নয়, ঝুঁকিপূর্ণ ধাপে Approval
-- বাধ্যতামূলক, প্রতিটি ফলাফল Verification-এর পর Complete।
-- ============================================================
create table if not exists public.agent_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  goal text not null,
  plan jsonb not null default '[]'::jsonb,
  status text not null default 'planned' check (status in
    ('planned','running','waiting_approval','verifying',
     'completed','failed','cancelled')),
  result_summary text,
  verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_agent_tasks_user
  on public.agent_tasks(user_id, status, created_at desc);
create or replace trigger trg_agent_tasks_updated before update on public.agent_tasks
  for each row execute function public.set_updated_at();

create table if not exists public.agent_steps (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.agent_tasks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  step_no int not null,
  description text not null,
  status text not null default 'pending' check (status in
    ('pending','running','completed','failed','skipped')),
  output jsonb not null default '{}'::jsonb,
  error text,
  started_at timestamptz, finished_at timestamptz,
  created_at timestamptz not null default now(),
  unique (task_id, step_no)
);
create index if not exists idx_agent_steps_task
  on public.agent_steps(task_id, step_no);

create table if not exists public.agent_approvals (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.agent_tasks(id) on delete cascade,
  step_id uuid references public.agent_steps(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  action_summary text not null,
  risk_level text not null default 'medium'
    check (risk_level in ('low','medium','high')),
  decision text not null default 'pending'
    check (decision in ('pending','approved','rejected')),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_approvals_user_pending
  on public.agent_approvals(user_id, decision);

create table if not exists public.agent_tool_calls (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.agent_tasks(id) on delete cascade,
  step_id uuid references public.agent_steps(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  tool_name text not null check (tool_name in
    ('web_search','web_fetch','file_read','code_sandbox',
     'db_query','document_parse')), -- Allowlist: এর বাইরে নয়
  input jsonb not null default '{}'::jsonb,
  output jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending','running','completed','failed','blocked')),
  duration_ms int,
  created_at timestamptz not null default now()
);
create index if not exists idx_tool_calls_task
  on public.agent_tool_calls(task_id, created_at);

-- ============================================================
-- 11-13. App Builder — Project, Files, Builds
-- Live Preview: ব্রাউজার Sandbox (iframe sandbox, CSP সহ)
-- ZIP Export: Server-side Edge Function দিয়ে তৈরি
-- Build: সার্ভার/CI-তে, কখনো ক্লায়েন্টে Secret দিয়ে নয়
-- ============================================================
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  project_type text not null default 'web'
    check (project_type in ('web','android','webapp')),
  description text not null default '',
  status text not null default 'draft'
    check (status in ('draft','building','ready','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_projects_user
  on public.projects(user_id, updated_at desc);
create or replace trigger trg_projects_updated before update on public.projects
  for each row execute function public.set_updated_at();

create table if not exists public.project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  path text not null,
  content text not null default '',
  language text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, path)
);
create index if not exists idx_project_files_project
  on public.project_files(project_id);
create or replace trigger trg_project_files_updated before update on public.project_files
  for each row execute function public.set_updated_at();

create table if not exists public.project_builds (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  build_type text not null check (build_type in ('preview','zip','apk')),
  status text not null default 'queued' check (status in
    ('queued','running','succeeded','failed')),
  artifact_path text, -- Storage path; APK হলে CI artifact-এর রেফারেন্স
  log text not null default '',
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists idx_builds_project
  on public.project_builds(project_id, created_at desc);

-- ============================================================
-- 14-15. Usage ও খরচ নিয়ন্ত্রণ
-- ============================================================
create table if not exists public.usage_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in
    ('gemini','groq','openrouter','tavily')),
  model text,
  endpoint text,
  prompt_tokens int not null default 0,
  completion_tokens int not null default 0,
  estimated_cost_usd numeric(12,6) not null default 0,
  status text not null default 'success'
    check (status in ('success','failed','fallback')),
  created_at timestamptz not null default now()
);
create index if not exists idx_usage_user_created
  on public.usage_logs(user_id, created_at desc);
create index if not exists idx_usage_provider
  on public.usage_logs(provider, created_at desc);

create table if not exists public.usage_quotas (
  user_id uuid primary key references auth.users(id) on delete cascade,
  daily_token_limit int not null default 100000,
  monthly_cost_limit_usd numeric(10,2) not null default 5.00,
  tokens_used_today int not null default 0,
  cost_used_month_usd numeric(12,6) not null default 0,
  quota_day date not null default current_date,
  updated_at timestamptz not null default now()
);
create or replace trigger trg_quotas_updated before update on public.usage_quotas
  for each row execute function public.set_updated_at();

-- ============================================================
-- 16-19. Audit, Errors, System Settings, Backups
-- ============================================================
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  actor_role text,
  action text not null,
  entity_type text, entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  ip_address inet,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_created
  on public.audit_logs(created_at desc);

create table if not exists public.error_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  source text not null check (source in
    ('client','edge_function','agent','builder')),
  message text not null,
  detail jsonb not null default '{}'::jsonb,
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_errors_created
  on public.error_logs(created_at desc);

create table if not exists public.system_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  description text,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create or replace trigger trg_settings_updated before update on public.system_settings
  for each row execute function public.set_updated_at();

insert into public.system_settings (key, value, description) values
 ('ai_fallback_order','["gemini","groq","openrouter"]'::jsonb,
  'AI Provider Gateway fallback order'),
 ('maintenance_mode','false'::jsonb,'Maintenance flag'),
 ('max_upload_mb','25'::jsonb,'Document upload limit (MB)')
on conflict (key) do nothing;

create table if not exists public.backup_jobs (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid references auth.users(id) on delete set null,
  backup_type text not null default 'database'
    check (backup_type in ('database','storage','full')),
  status text not null default 'queued' check (status in
    ('queued','running','succeeded','failed','restored')),
  storage_path text,
  size_bytes bigint,
  note text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists idx_backups_created
  on public.backup_jobs(created_at desc);
-- নোট: আসল Backup চলবে Supabase Scheduled Backup / pg_dump
-- দিয়ে; এই টেবিল শুধু Job-এর হিসাব রাখে। PITR পেইড ফিচার —
-- ব্যবহারকারীর অনুমতি ছাড়া চালু করা হবে না।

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

-- ============================================================
-- Views, Quota Check ও Architecture নোট
-- ============================================================
-- [PATCH P-05] security_invoker এখন সত্যিই প্রয়োগ করা হয়েছে।
-- আগের সংস্করণে alter view লাইনটি Comment ছিল, ফলে View চলত
-- Owner (postgres)-এর অধিকারে এবং RLS Bypass হয়ে সব User-এর
-- Usage দেখা যাওয়ার ঝুঁকি ছিল। Defence-in-depth হিসেবে
-- user_id = auth.uid() শর্তও যোগ করা হয়েছে (PG 15+ প্রয়োজন)।
create or replace view public.v_my_usage_today
with (security_invoker = true) as
select user_id, provider,
  sum(prompt_tokens + completion_tokens) as tokens,
  sum(estimated_cost_usd) as cost_usd, count(*) as calls
from public.usage_logs
where created_at >= date_trunc('day', now())
  and user_id = auth.uid()
group by user_id, provider;
alter view public.v_my_usage_today set (security_invoker = true);
revoke all on public.v_my_usage_today from anon;
grant select on public.v_my_usage_today to authenticated;

-- [PATCH P-06] check_quota Hardening:
-- (ক) Caller Authorization: Service Role, নিজে, বা Admin ছাড়া
--     অন্যের Quota পরীক্ষা করা যাবে না (আগে SECURITY DEFINER
--     Function-এ কোনো Caller Check ছিল না এবং Postgres-এর
--     Default অনুযায়ী EXECUTE ছিল PUBLIC)।
-- (খ) Logic Fix: দিন বদলালেও Monthly Cost Limit আগে যাচাই হয়
--     (আগে quota_day পুরোনো হলেই Monthly Limit না দেখে true যেত)।
-- সতর্কতা: এটি Check মাত্র; Race (TOCTOU) ঠেকাতে Edge Function-কে
-- Usage সংরক্ষণের সময় Atomic Update/Row Lock ব্যবহার করতে হবে।
create or replace function public.check_quota(p_user uuid, p_tokens int)
returns boolean language plpgsql stable security definer
set search_path = public as $$
declare q public.usage_quotas%rowtype;
begin
  if not (coalesce(auth.role(), '') = 'service_role'
          or auth.uid() = p_user
          or public.is_admin()) then
    raise exception 'check_quota: not authorized for this user'
      using errcode = '42501';
  end if;
  select * into q from public.usage_quotas where user_id = p_user;
  if not found then return false; end if;
  if q.cost_used_month_usd >= q.monthly_cost_limit_usd then
    return false;
  end if;
  if q.quota_day < current_date then
    return p_tokens <= q.daily_token_limit;
  end if;
  return (q.tokens_used_today + p_tokens) <= q.daily_token_limit;
end; $$;
revoke all on function public.check_quota(uuid, int) from public;
grant execute on function public.check_quota(uuid, int)
  to authenticated, service_role;

-- ============================================================
-- ARCHITECTURE (এই Migration-এর বাইরে, Phase 0 Deliverable)
-- [AI Gateway] Edge Function `ai-chat`: JWT যাচাই -> Quota Check
--   -> Gemini -> (ব্যর্থ হলে) Groq -> OpenRouter -> usage_logs-এ
--   লগ + chat_messages-এ সংরক্ষণ। Key শুধু Server Secret-এ।
-- [Agent] Edge Function `agent-run`: Plan -> Approval Gate ->
--   Allowlist Tool (স্যান্ডবক্স) -> Step Log -> Result Verify।
--   ব্যর্থ ধাপে Task Recovery: শেষ Completed Step থেকে Resume।
-- [App Builder] Preview: Sandbox iframe + CSP; ZIP: Edge Function
--   `project-export` (project_files -> ZIP -> Storage, Signed URL);
--   Build: GitHub Actions / সার্ভার Job -> project_builds।
-- [Android] Capacitor + GitHub Actions: JDK + Android SDK ->
--   Signed APK (Keystore Secret CI-তে) -> Artifact। এই SQL থেকে
--   সরাসরি APK তৈরি হয় না।
-- [Backup] Supabase Daily Backup + সাপ্তাহিক pg_dump (Storage-তে),
--   backup_jobs-এ রেকর্ড; Restore পরীক্ষা Staging-এ।
-- [CI] GitHub Actions: এই Migration Staging-এ প্রয়োগ, RLS Test,
--   Typecheck, Build — কোনোটা Fail হলে Deploy বন্ধ।
--
-- ============================================================
-- [PATCH P-07] handle_new_user পুনঃনিশ্চিতকরণ
-- মূল ফাইলে Function-টি usage_quotas টেবিল তৈরির আগেই সংজ্ঞায়িত।
-- plpgsql Lazy Validation-এ Creation সফল হলেও, Migration মাঝপথে
-- ব্যর্থ হলে Trigger সক্রিয় অথচ Quota Table অনুপস্থিত থাকতে
-- পারত এবং প্রতিটি Signup ব্যর্থ হতো। সব Table তৈরির পরে এখানে
-- একই Function আবার সংজ্ঞায়িত করে Dependency Order নিশ্চিত
-- করা হলো। Trigger Function সরাসরি Call করা থেকেও বন্ধ।
-- ============================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer
set search_path = public as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data->>'display_name',''))
  on conflict (id) do nothing;
  insert into public.usage_quotas (user_id) values (new.id)
  on conflict (user_id) do nothing;
  return new;
end; $$;
revoke all on function public.handle_new_user() from public;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- [PATCH P-08] Explicit Grants
-- মূল Migration কোনো GRANT দেয়নি; Supabase Default Privileges-এর
-- ওপর পুরোপুরি নির্ভর করা ভঙ্গুর। RLS-ই আসল প্রাচীর, Grant শুধু
-- Table-level প্রবেশাধিকার। anon-এর প্রবেশ সম্পূর্ণ বন্ধ, কারণ
-- Rayyan AI-তে Login ছাড়া কোনো User Data পড়ার কথা নয়।
-- ============================================================
grant usage on schema public to authenticated, service_role;
grant select, insert, update, delete
  on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
revoke all on all tables in schema public from anon;
grant select on public.v_my_usage_today to authenticated;

-- ============================================================
-- RLS TEST CHECKLIST (Staging-এ চালিয়ে যাচাই করতে হবে —
-- এই ফাইল চালানো মানেই Test Pass নয়)
--  [ ] User A লগইনে User B-এর chat_threads পড়তে পারে না (0 rows)
--  [ ] User A, User B-এর user_id দিয়ে Insert করতে পারে না (RLS error)
--  [ ] অননুমোদিত (anon) কোনো user-scoped টেবিল পড়তে পারে না
--  [ ] Admin audit_logs / backup_jobs পড়তে পারে, সাধারণ User পারে না
--  [ ] usage_logs-এ ক্লায়েন্ট Insert ব্যর্থ হয়, Edge Function পারে
--  [ ] নতুন Signup-এ profiles + usage_quotas স্বয়ংক্রিয় তৈরি হয়
--  [ ] Account Delete-এ সব user-scoped ডেটা Cascade মুছে যায়
--  [ ] check_quota() সীমা ছাড়ালে false দেয়
--
-- PHASE 0 STATUS: এই Migration = Deliverable #2 (SQL)।
-- বাকি Deliverable (Architecture Doc, Gateway, Agent, Builder,
-- APK Pipeline, Backup Runbook ও বাস্তব Test Results) আলাদা
-- ফাইলে দিতে হবে। Staging-এ প্রয়োগ ও উপরের Test Pass না হলে
-- Phase 0-কে Complete ঘোষণা করা যাবে না।
-- ============================================================
