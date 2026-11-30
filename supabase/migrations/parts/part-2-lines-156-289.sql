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

