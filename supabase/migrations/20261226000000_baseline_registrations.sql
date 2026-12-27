-- Baseline: records the existing public.registrations table as the first migration.
-- On a database that already matches supabase/schema.sql, the table and its rows
-- are left as they are. On a fresh database, it creates the table.
begin;

set local lock_timeout = '5s';

create table if not exists public.registrations (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz default now(),
  full_name text not null,
  business_name text not null,
  mobile text not null,
  email text not null,
  category text not null,
  city text not null,
  language text not null
);

alter table public.registrations add column if not exists details jsonb;

-- Stop (and roll back) if an existing table has drifted from what the API expects.
do $$
declare
  problem text;
begin
  select string_agg(e.col, ', ') into problem
  from (values
    ('id','uuid'), ('created_at','timestamp with time zone'),
    ('full_name','text'), ('business_name','text'), ('mobile','text'),
    ('email','text'), ('category','text'), ('city','text'),
    ('language','text'), ('details','jsonb')
  ) as e(col, typ)
  where not exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'registrations'
      and c.column_name = e.col and c.data_type = e.typ
  );

  if problem is not null then
    raise exception 'registrations differs from the expected shape: %', problem;
  end if;
end $$;

alter table public.registrations enable row level security;

-- The registration API inserts with the server key. Newer Supabase projects do
-- not grant this automatically; where the grant already exists, nothing changes.
grant insert on table public.registrations to service_role;

commit;
