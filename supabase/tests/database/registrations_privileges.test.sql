begin;
create extension if not exists pgtap;
select plan(11);

select ok(not has_table_privilege(r, 'public.registrations', p), r || ' has no ' || p)
from unnest(array['anon','authenticated']) r
cross join unnest(array['select','insert','update','delete','truncate']) p;

select ok(has_table_privilege('service_role', 'public.registrations', 'insert'), 'server can still insert');

select * from finish();
rollback;
