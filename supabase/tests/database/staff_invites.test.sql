begin;
create extension if not exists pgtap;
select no_plan();

-- 31 owner, 32 admin, 33 receptionist, 34 doctor, 35 listed doctor, 36 outsider, 37 spare
insert into auth.users(id, email) select ('00000000-0000-0000-0000-0000000000' || n)::uuid, n || '@t.test'
from unnest(array['31','32','33','34','35','36','37']) n;
create function pg_temp.u(n text) returns uuid language sql immutable as
  $$ select ('00000000-0000-0000-0000-0000000000' || n)::uuid $$;
create function pg_temp.login(n text) returns void language sql as
  $$ select set_config('request.jwt.claim.sub', pg_temp.u(n)::text, true) $$;
create temp table k(name text primary key, id uuid, code text);
grant select, insert on k to authenticated;
create function pg_temp.i(n text) returns uuid language sql as $$ select id from k where name = n $$;
create function pg_temp.c(n text) returns text language sql as $$ select code from k where name = n $$;

select pg_temp.login('31');
set local role authenticated;
insert into k select 'clinic', public.create_clinic('Invites', 'Delhi');
insert into k(name, code) select 'admin', public.create_staff_invite(pg_temp.i('clinic'), 'admin');
insert into k(name, code) select 'admin2', public.create_staff_invite(pg_temp.i('clinic'), 'admin');
select matches(pg_temp.c('admin'), '^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$', 'owner gets a readable code');
select throws_like($$ select public.create_staff_invite(pg_temp.i('clinic'), 'owner') $$,
  'Invalid staff role', 'nobody can invite an owner');
select throws_ok($$ select * from public.staff_invites $$, '42501', null, 'invites cannot be read directly');

select pg_temp.login('32');
select lives_ok($$ select public.accept_staff_invite(lower(pg_temp.c('admin')), 'Asha Admin') $$,
  'admin joins, and small letters work');
select throws_like($$ select public.create_staff_invite(pg_temp.i('clinic'), 'admin') $$,
  'Only the clinic owner%', 'admin cannot invite an admin');
insert into k(name, code) select 'desk', public.create_staff_invite(pg_temp.i('clinic'), 'receptionist');
insert into k(name, code) select 'late', public.create_staff_invite(pg_temp.i('clinic'), 'receptionist');
insert into k(name, code) select 'doc', public.create_staff_invite(pg_temp.i('clinic'), 'doctor');
insert into k(name, code) select 'orphan', public.create_staff_invite(pg_temp.i('clinic'), 'receptionist');
insert into public.doctors(clinic_id, name) values (pg_temp.i('clinic'), 'Dr. Listed');
insert into k select 'listed', id from public.doctors where name = 'Dr. Listed';
insert into k(name, code) select 'doc2', public.create_staff_invite(pg_temp.i('clinic'), 'doctor', pg_temp.i('listed'));
select throws_like($$ select public.create_staff_invite(pg_temp.i('clinic'), 'receptionist', pg_temp.i('listed')) $$,
  'That doctor%', 'only a doctor invite can link a doctor');

select pg_temp.login('33');
select throws_like($$ select public.accept_staff_invite(pg_temp.c('admin'), 'R') $$,
  'This code is wrong%', 'a code works once');
select throws_like($$ select public.accept_staff_invite('nope', 'R') $$, 'This code is wrong%', 'wrong code');
select throws_like($$ select public.accept_staff_invite(pg_temp.c('desk'), ' ') $$, 'Your name%', 'name needed');
select is(public.accept_staff_invite(pg_temp.c('desk'), 'Ravi Desk'), pg_temp.i('clinic'), 'receptionist joins');
select throws_like($$ select public.accept_staff_invite(pg_temp.c('late'), 'Ravi Desk') $$,
  'You already belong%', 'a member cannot join twice');
select throws_like($$ select public.create_staff_invite(pg_temp.i('clinic'), 'receptionist') $$,
  'Only the clinic owner or an admin%', 'receptionist cannot invite');
select is((select count(*)::int from public.list_clinic_staff(pg_temp.i('clinic'))), 0, 'receptionist gets no staff list');

select pg_temp.login('34');
select lives_ok($$ select public.accept_staff_invite(pg_temp.c('doc'), 'Dr. New') $$, 'doctor joins');
select is((select name from public.doctors where user_id = pg_temp.u('34')), 'Dr. New', 'new doctor is listed');
select pg_temp.login('35');
select lives_ok($$ select public.accept_staff_invite(pg_temp.c('doc2'), 'Someone') $$, 'listed doctor joins');
select is((select id from public.doctors where user_id = pg_temp.u('35')), pg_temp.i('listed'), 'login linked to listed doctor');

select pg_temp.login('36');
select throws_like($$ select public.create_staff_invite(pg_temp.i('clinic'), 'receptionist') $$,
  'Only the clinic owner or an admin%', 'outsider cannot invite');
select is((select count(*)::int from public.list_clinic_staff(pg_temp.i('clinic'))), 0, 'outsider gets no staff list');

select pg_temp.login('31');
select is((select count(*)::int from public.list_clinic_staff(pg_temp.i('clinic'))), 5, 'owner sees all staff');
select is((select full_name from public.list_clinic_staff(pg_temp.i('clinic')) where user_id = pg_temp.u('33')),
  'Ravi Desk', 'staff list has names');
select lives_ok($$ select public.remove_clinic_member(pg_temp.i('clinic'), pg_temp.u('32')) $$, 'owner removes the admin');

select pg_temp.login('37');
select throws_like($$ select public.accept_staff_invite(pg_temp.c('orphan'), 'X') $$,
  'This code is wrong%', 'codes from a removed admin stop working');
reset role;
update public.staff_invites set expires_at = now() - interval '1 second';
set local role authenticated;
select throws_like($$ select public.accept_staff_invite(pg_temp.c('admin2'), 'X') $$,
  'This code is wrong%', 'an expired code is refused');
reset role;
set local role anon;
select throws_ok($$ select public.accept_staff_invite('x', 'X') $$, '42501', null, 'sign-in is needed');
reset role;

select * from finish();
rollback;
