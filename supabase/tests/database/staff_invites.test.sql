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
-- Runs as the current login, which must be allowed to confirm that person.
create function pg_temp.decide(n text, d text) returns void language sql as $$
  select public.review_join_request(
    (select id from public.list_join_requests((select id from k where name = 'clinic')) where email = n || '@t.test'), d) $$;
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
  'admin asks to join, and small letters work');
select is((select count(*)::int from public.memberships), 0, 'no membership before the clinic confirms');
select is((select count(*)::int from public.clinics), 0, 'a waiting person cannot see the clinic');
select results_eq($$ select clinic_name, role, declined from public.my_join_requests() $$,
  $$ values ('Invites', 'admin', false) $$, 'they can see that they are waiting');
select throws_like($$ select public.accept_staff_invite(pg_temp.c('admin2'), 'Asha Admin') $$,
  'You are already waiting%', 'one request at a time');
select is((select count(*)::int from public.list_join_requests(pg_temp.i('clinic'))), 0, 'they cannot list requests');
select pg_temp.login('31');
insert into k select 'askadmin', id from public.list_join_requests(pg_temp.i('clinic'));
select results_eq($$ select full_name, email, role from public.list_join_requests(pg_temp.i('clinic')) $$,
  $$ values ('Asha Admin', '32@t.test', 'admin') $$, 'owner sees who is waiting');
select pg_temp.login('32');
select throws_like($$ select public.review_join_request(pg_temp.i('askadmin'), 'confirmed') $$,
  'Only the clinic owner%', 'nobody confirms themselves');
select pg_temp.login('31');
select throws_like($$ select public.review_join_request(pg_temp.i('askadmin'), 'maybe') $$, 'Decision must%', 'known decisions only');
select lives_ok($$ select pg_temp.decide('32', 'confirmed') $$, 'owner confirms the admin');
select throws_like($$ select public.review_join_request(pg_temp.i('askadmin'), 'declined') $$,
  '%already been confirmed%', 'a decision is final');
select pg_temp.login('32');
select is((select count(*)::int from public.my_join_requests()), 0, 'a confirmed person is no longer waiting');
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
select is(public.accept_staff_invite(pg_temp.c('desk'), 'Ravi Desk'), pg_temp.i('clinic'), 'receptionist asks to join');
select pg_temp.login('32');
select lives_ok($$ select pg_temp.decide('33', 'confirmed') $$, 'admin confirms a receptionist');
select pg_temp.login('33');
select throws_like($$ select public.accept_staff_invite(pg_temp.c('late'), 'Ravi Desk') $$,
  'You already belong%', 'a member cannot join twice');
select throws_like($$ select public.create_staff_invite(pg_temp.i('clinic'), 'receptionist') $$,
  'Only the clinic owner or an admin%', 'receptionist cannot invite');
select is((select count(*)::int from public.list_clinic_staff(pg_temp.i('clinic'))), 0, 'receptionist gets no staff list');

select pg_temp.login('34');
select lives_ok($$ select public.accept_staff_invite(pg_temp.c('doc'), 'Dr. New') $$, 'doctor asks to join');
select pg_temp.login('32');
select is((select count(*)::int from public.doctors where name = 'Dr. New'), 0, 'not listed as a doctor yet');
select lives_ok($$ select pg_temp.decide('34', 'confirmed') $$, 'admin confirms the doctor');
select pg_temp.login('34');
select is((select name from public.doctors where user_id = pg_temp.u('34')), 'Dr. New', 'new doctor is listed');
select pg_temp.login('35');
select lives_ok($$ select public.accept_staff_invite(pg_temp.c('doc2'), 'Someone') $$, 'listed doctor asks to join');
select pg_temp.login('32');
select is((select listed_doctor from public.list_join_requests(pg_temp.i('clinic'))), 'Dr. Listed', 'reviewer sees which doctor');
select lives_ok($$ select pg_temp.decide('35', 'confirmed') $$, 'admin confirms the listed doctor');
select pg_temp.login('35');
select is((select id from public.doctors where user_id = pg_temp.u('35')), pg_temp.i('listed'), 'login linked to listed doctor');

-- An admin must not see or confirm someone joining as admin. A declined person gets nothing.
select pg_temp.login('36');
select lives_ok($$ select public.accept_staff_invite(pg_temp.c('admin2'), 'Outsider') $$, 'someone else gets an admin code');
select pg_temp.login('31');
insert into k select 'ask36', id from public.list_join_requests(pg_temp.i('clinic'));
select pg_temp.login('32');
select is((select count(*)::int from public.list_join_requests(pg_temp.i('clinic'))), 0, 'admin does not see it');
select throws_like($$ select public.review_join_request(pg_temp.i('ask36'), 'confirmed') $$,
  'Only the clinic owner%', 'admin cannot confirm an admin');
select pg_temp.login('31');
select lives_ok($$ select pg_temp.decide('36', 'declined') $$, 'owner declines');
select is((select count(*)::int from public.security_audit where action = 'join_declined'), 1, 'declining is audited');
select pg_temp.login('36');
select is((select declined from public.my_join_requests()), true, 'the person can see it was declined');
select is((select count(*)::int from public.memberships), 0, 'a declined person has no membership');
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
update public.staff_invites set expires_at = now() - interval '1 second', used_at = null, created_by = pg_temp.u('31');
set local role authenticated;
select throws_like($$ select public.accept_staff_invite(pg_temp.c('admin2'), 'X') $$,
  'This code is wrong%', 'an expired code is refused');
reset role;
set local role anon;
select throws_ok($$ select public.accept_staff_invite('x', 'X') $$, '42501', null, 'sign-in is needed');
reset role;

select * from finish();
rollback;
