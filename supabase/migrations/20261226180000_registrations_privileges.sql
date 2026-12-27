-- Remove browser-role access to public.registrations.
-- Changes privileges only: no rows, columns or policies are touched.
-- The registration API writes with the service role, which is not affected.
begin;

set local lock_timeout = '5s';

-- A table-level revoke also removes the matching column-level grants.
revoke all privileges on table public.registrations from public, anon, authenticated;

-- A grant made by a different grantor survives the revoke above. Fail loudly if so.
do $$
declare
  leftover text;
begin
  select string_agg(r || ':' || p, ', ') into leftover
  from unnest(array['anon','authenticated']) r
  cross join unnest(array['select','insert','update','delete','truncate','references','trigger']) p
  where has_table_privilege(r, 'public.registrations', p)
     or (p in ('select','insert','update','references')
         and has_any_column_privilege(r, 'public.registrations', p));

  if leftover is not null then
    raise exception 'registrations is still accessible: %', leftover;
  end if;
end $$;

commit;
