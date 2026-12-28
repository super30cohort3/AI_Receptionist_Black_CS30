-- Read-only security checks. Run in the Supabase SQL editor or with psql.
-- Every query is SELECT-only and safe on production.

-- 1. Public tables without Row Level Security.
select c.relname as table_without_rls
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p')
  and not c.relrowsecurity
order by 1;

-- 2. Browser roles with privileges on tables (should be intentional only).
select grantee, table_name, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public'
  and grantee in ('anon', 'authenticated')
group by grantee, table_name
order by grantee, table_name;

-- 3. SECURITY DEFINER functions executable by PUBLIC, anon or authenticated.
select p.proname, pg_get_function_identity_arguments(p.oid) as args,
  has_function_privilege('public', p.oid, 'execute') as public_exec,
  has_function_privilege('anon', p.oid, 'execute') as anon_exec,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_exec,
  p.proconfig as settings
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prosecdef
order by n.nspname, p.proname;

-- 4. SECURITY DEFINER functions without a fixed search_path.
select n.nspname, p.proname
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prosecdef
  and not exists (
    select 1 from unnest(coalesce(p.proconfig, '{}')) s where s like 'search_path=%'
  )
order by 1, 2;

-- 5. RLS policies that reference auth.uid() through a subselect (recommended pattern).
select schemaname, tablename, policyname, cmd, roles
from pg_policies
where schemaname = 'public'
order by tablename, policyname;
