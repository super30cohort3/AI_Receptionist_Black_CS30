begin;
create extension if not exists pgtap;
select plan(7);

select has_table('public', 'registrations', 'registrations exists');
select columns_are('public', 'registrations', array[
  'id','created_at','full_name','business_name','mobile','email','category','city','language','details']);
select ok((select relrowsecurity from pg_class where oid = 'public.registrations'::regclass), 'RLS is on');
select policies_are('public', 'registrations', array[]::name[], 'no public policies');
select ok(has_table_privilege('service_role', 'public.registrations', 'insert'), 'server can insert');

set local role service_role;
select lives_ok($$ insert into public.registrations
  (full_name,business_name,mobile,email,category,city,language,details)
  values ('Test','Test Clinic','9000000000','t@example.com','Clinic','Delhi','Hindi','{}') $$,
  'API-shaped insert works');
reset role;

set local role anon;
select throws_ok($$ insert into public.registrations
  (full_name,business_name,mobile,email,category,city,language)
  values ('x','x','x','x','x','x','x') $$, '42501', null, 'anonymous insert is refused');
reset role;

select * from finish();
rollback;
