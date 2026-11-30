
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
