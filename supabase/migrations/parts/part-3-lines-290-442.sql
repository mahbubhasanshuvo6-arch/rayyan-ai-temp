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

