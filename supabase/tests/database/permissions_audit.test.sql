begin;
create extension if not exists pgtap;
select no_plan();

-- 21 owner, 22 admin, 23 receptionist, 24 doctor, 25 spare, 26 spare
insert into auth.users(id, email) select ('00000000-0000-0000-0000-0000000000' || n)::uuid, n || '@t.test'
from unnest(array['21','22','23','24','25','26']) n;
create function pg_temp.u(n text) returns uuid language sql immutable as
  $$ select ('00000000-0000-0000-0000-0000000000' || n)::uuid $$;
create function pg_temp.login(n text) returns void language sql as
  $$ select set_config('request.jwt.claim.sub', pg_temp.u(n)::text, true) $$;
create temp table k(name text primary key, id uuid);
grant select, insert on k to authenticated;
create function pg_temp.i(n text) returns uuid language sql as $$ select id from k where name = n $$;

select pg_temp.login('21');
set local role authenticated;
insert into k select 'c', public.create_clinic('Perm', 'Delhi');
select lives_ok($$ select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('22'), 'admin') $$, 'owner appoints admin');
select pg_temp.login('22');
select lives_ok($$ select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('23'), 'receptionist') $$, 'admin adds receptionist');
select lives_ok($$ select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('24'), 'doctor') $$, 'admin adds doctor');
select throws_like($$ select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('25'), 'admin') $$,
  'Only the clinic owner%', 'admin cannot appoint an admin');
select throws_like($$ select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('25'), 'owner') $$,
  'Invalid staff role', 'nobody can add an owner');
select throws_like($$ select public.remove_clinic_member(pg_temp.i('c'), pg_temp.u('21')) $$,
  'Owner membership%', 'owner cannot be removed');
select lives_ok($$ insert into public.patients(clinic_id, full_name, phone)
  values (pg_temp.i('c'), 'P', '9876543210') $$, 'admin manages patients');
select pg_temp.login('23');
select throws_like($$ select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('26'), 'doctor') $$,
  'Not authorized%', 'receptionist cannot add staff');
select lives_ok($$ update public.patients set phone = '9876543211' where clinic_id = pg_temp.i('c') $$,
  'receptionist updates a patient');
select is((select count(*)::int from public.security_audit), 0, 'receptionist cannot read the audit trail');
select pg_temp.login('21');
select is((select count(*)::int from public.security_audit where action = 'member_insert'), 4, 'staff additions audited');
select is((select actor_id from public.security_audit where action = 'patient_phone_changed'),
  pg_temp.u('23'), 'phone change records who did it');
select throws_ok($$ delete from public.security_audit $$, '42501', null, 'audit trail is append-only');
select throws_ok($$ update public.patients set phone_changed_at = null $$, '42501', null, 'cooldown cannot be cleared');
reset role;
set local role service_role;
select throws_ok($$ delete from public.decision_audit $$, '42501', null, 'server key cannot erase decisions');
reset role;

-- A reviewer who is no longer staff when the decision is saved is refused.
insert into public.doctors(id, clinic_id, name) values (pg_temp.u('98'), pg_temp.i('c'), 'D');
insert into public.pending_changes(id, clinic_id, request_type, patient_name, patient_phone, doctor_id, proposed_start, proposed_end)
  values (pg_temp.u('99'), pg_temp.i('c'), 'new', 'P', '9876543210', pg_temp.u('98'), now() + interval '2 days', now() + interval '2 days 1 hour');
select throws_like($$ update public.pending_changes set status = 'accepted', reviewed_by = pg_temp.u('25')
  where id = pg_temp.u('99') $$, 'Only the assigned%', 'removed reviewer cannot save a decision');

-- 24 hour expiry
select ok((select expires_at - created_at = interval '24 hours' from public.pending_changes where id = pg_temp.u('99')),
  'requests expire after 24 hours');
update public.pending_changes set expires_at = now() - interval '1 second' where id = pg_temp.u('99');
set local role service_role;
select ok(public.expire_pending_changes() >= 1, 'expiry job function marks old requests');
reset role;
select is((select status from public.pending_changes where id = pg_temp.u('99')), 'expired', 'request is expired');

select * from finish();
rollback;
