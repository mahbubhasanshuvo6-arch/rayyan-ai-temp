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

