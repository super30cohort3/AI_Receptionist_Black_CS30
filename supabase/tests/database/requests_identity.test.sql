begin;
create extension if not exists pgtap;
select no_plan();

-- 11 owner-doctor, 12 doctor, 13 receptionist, 14 outsider
insert into auth.users(id, email) select ('00000000-0000-0000-0000-0000000000' || n)::uuid, n || '@t.test'
from unnest(array['11','12','13','14']) n;
create function pg_temp.u(n text) returns uuid language sql immutable as
  $$ select ('00000000-0000-0000-0000-0000000000' || n)::uuid $$;
create temp table k(name text primary key, id uuid);
create temp table t(d date);
insert into t select current_date + 14 + ((8 - extract(isodow from current_date + 14)::int) % 7);
grant select, insert on k to authenticated, service_role;
grant select on t to authenticated, service_role;
create function pg_temp.i(n text) returns uuid language sql as $$ select id from k where name = n $$;
create function pg_temp.at(h text) returns timestamptz language sql as
  $$ select (d + h::time) at time zone 'Asia/Kolkata' from t $$;
create function pg_temp.login(n text) returns void language sql as
  $$ select set_config('request.jwt.claim.sub', case when n is null then '' else pg_temp.u(n)::text end, true) $$;

insert into k values ('c', gen_random_uuid()), ('own', gen_random_uuid()), ('doc', gen_random_uuid()),
  ('pat', gen_random_uuid()), ('ap', gen_random_uuid()), ('pat2', gen_random_uuid()), ('ap2', gen_random_uuid());
insert into public.clinics(id, name, city, created_by) values (pg_temp.i('c'), 'O', 'Delhi', pg_temp.u('11'));
insert into public.memberships(clinic_id, user_id, role) values
  (pg_temp.i('c'), pg_temp.u('11'), 'owner'), (pg_temp.i('c'), pg_temp.u('12'), 'doctor'),
  (pg_temp.i('c'), pg_temp.u('13'), 'receptionist');
select lives_ok($$ insert into public.doctors(id, clinic_id, user_id, name)
  values (pg_temp.i('own'), pg_temp.i('c'), pg_temp.u('11'), 'Owner') $$, 'owner can be a doctor');
insert into public.doctors(id, clinic_id, user_id, name) values (pg_temp.i('doc'), pg_temp.i('c'), pg_temp.u('12'), 'D');
select throws_like($$ insert into public.doctors(clinic_id, user_id, name)
  values (pg_temp.i('c'), pg_temp.u('13'), 'R') $$, '%doctor member%', 'receptionist cannot be linked as doctor');
insert into public.doctor_availability(clinic_id, doctor_id, weekday, starts_at, ends_at)
  select pg_temp.i('c'), pg_temp.i(n), 1, '09:00', '17:00' from unnest(array['own','doc']) n;
insert into public.patients(id, clinic_id, full_name, phone) values
  (pg_temp.i('pat'), pg_temp.i('c'), 'Asha', '9876543210'),
  (pg_temp.i('pat2'), pg_temp.i('c'), 'Ravi', '9876500002');
insert into public.appointments(id, clinic_id, patient_id, doctor_id, starts_at, ends_at) values
  (pg_temp.i('ap'), pg_temp.i('c'), pg_temp.i('pat'), pg_temp.i('own'), pg_temp.at('10:00'), pg_temp.at('11:00')),
  (pg_temp.i('ap2'), pg_temp.i('c'), pg_temp.i('pat2'), pg_temp.i('doc'), pg_temp.at('10:00'), pg_temp.at('11:00'));

select pg_temp.login('11');
set local role authenticated;
select ok(private.is_assigned_doctor(pg_temp.i('c'), pg_temp.i('own')), 'owner is assigned to own record');
select ok(not private.is_assigned_doctor(pg_temp.i('c'), pg_temp.i('doc')), 'but not to another doctor''s');
select pg_temp.login('12');
select is((select string_agg(full_name, ',') from public.patients), 'Ravi', 'other doctor sees only own patient');
select throws_ok($$ select public.create_staff_change_request(pg_temp.u('13'), pg_temp.i('c'), 'new') $$,
  '42501', null, 'staff function is not callable from a browser');
select throws_ok($$ select * from public.identity_challenges $$, '42501', null, 'codes are unreadable');
reset role;

select pg_temp.login(null);
set local role service_role;
select throws_ok($$ select private.create_change_request(pg_temp.i('c'), 'cancel', 'Asha', '9876543210', pg_temp.i('ap')) $$,
  '42501', null, 'server key cannot reach the core');
select throws_like($$ select public.create_staff_change_request(pg_temp.u('12'), pg_temp.i('c'), 'new') $$,
  'Not authorized%', 'doctor is not a request creator');
select throws_like($$ select public.create_staff_change_request(pg_temp.u('14'), pg_temp.i('c'), 'new') $$,
  'Not authorized%', 'outsider refused');
select lives_ok($$ insert into k select 'n1', public.create_staff_change_request(pg_temp.u('13'), pg_temp.i('c'), 'new',
  'Meena', '9876500003', null, pg_temp.i('doc'), null, pg_temp.at('15:00')) $$, 'receptionist creates a request');
select throws_like($$ select public.create_staff_change_request(pg_temp.u('13'), pg_temp.i('c'), 'cancel',
  p_appointment_id => pg_temp.i('ap')) $$, 'Identity verification%', 'no cancel without verification');

-- one-time code
select is(public.start_identity_check(gen_random_uuid(), repeat('a',64), pg_temp.i('c'), 'Wrong', '9876543210',
  (select d from t), 'cancel'), null, 'phone alone does not start a check');
insert into k values ('ch', gen_random_uuid());
select is(public.start_identity_check(pg_temp.i('ch'), repeat('a',64), pg_temp.i('c'), 'asha', '+91 98765 43210',
  (select d from t), 'cancel'), '9876543210', 'code goes to the number on file');
select throws_like($$ select public.create_verified_change_request(pg_temp.i('ch')) $$,
  'Identity verification%', 'unverified challenge refused');
select ok(not public.confirm_identity_check(pg_temp.i('ch'), repeat('b',64)), 'wrong code fails');
select ok(public.confirm_identity_check(pg_temp.i('ch'), repeat('a',64)), 'right code passes');
select throws_like($$ select public.create_staff_change_request(pg_temp.u('13'), pg_temp.i('c'), 'cancel',
  p_appointment_id => pg_temp.i('ap2'), p_identity_method => 'otp', p_challenge_id => pg_temp.i('ch')) $$,
  '%does not match%', 'code is bound to one appointment');
select lives_ok($$ insert into k select 'r', public.create_verified_change_request(pg_temp.i('ch')) $$, 'verified cancel request');
select throws_like($$ select public.create_verified_change_request(pg_temp.i('ch')) $$,
  'Identity verification%', 'verification is single use');

insert into k values ('ch2', gen_random_uuid());
select public.start_identity_check(pg_temp.i('ch2'), repeat('a',64), pg_temp.i('c'), 'Ravi', '9876500002', (select d from t), 'reschedule');
select public.confirm_identity_check(pg_temp.i('ch2'), repeat('b',64)) from generate_series(1,5);
select ok(not public.confirm_identity_check(pg_temp.i('ch2'), repeat('a',64)), 'locked after five wrong codes');
select public.start_identity_check(gen_random_uuid(), repeat('a',64), pg_temp.i('c'), 'Ravi', '9876500002', (select d from t), 'cancel')
from generate_series(1,2);
select is(public.start_identity_check(gen_random_uuid(), repeat('a',64), pg_temp.i('c'), 'Ravi', '9876500002',
  (select d from t), 'cancel'), null, 'fourth code in an hour refused');

select lives_ok($$ select public.create_staff_change_request(pg_temp.u('13'), pg_temp.i('c'), 'reschedule',
  p_appointment_id => pg_temp.i('ap2'), p_proposed_start => pg_temp.at('12:00'), p_identity_method => 'in_person') $$,
  'staff can attest an in-person patient');
select public.create_new_request(pg_temp.i('c'), 'S', '9876500009', pg_temp.i('doc'), pg_temp.at(h))
from unnest(array['09:00','11:00','13:00']) h;
select throws_like($$ select public.create_new_request(pg_temp.i('c'), 'S', '9876500009', pg_temp.i('doc'), pg_temp.at('16:00')) $$,
  'Too many%', 'one number cannot hoard slots');
reset role;

select results_eq($$ select identity_method, created_by from public.pending_changes where id = pg_temp.i('n1') $$,
  $$ values (null::text, pg_temp.u('13')) $$, 'creator recorded');
select is((select identity_method from public.pending_changes where id = pg_temp.i('r')), 'otp', 'method recorded');

set local role authenticated;
select pg_temp.login('13');
select throws_like($$ select public.review_pending_change(pg_temp.i('n1'), 'accepted') $$,
  'Only the assigned%', 'receptionist cannot approve own request');
select pg_temp.login('12');
select throws_like($$ select public.review_pending_change(pg_temp.i('r'), 'accepted') $$,
  'Only the assigned%', 'doctor cannot approve the owner-doctor''s request');
select pg_temp.login('11');
select lives_ok($$ select public.review_pending_change(pg_temp.i('r'), 'accepted') $$, 'owner-doctor approves');
reset role;

-- expiry
delete from public.identity_challenges;
insert into public.identity_challenges(id, clinic_id, appointment_id, action, code_hash, expires_at)
  values ('00000000-0000-0000-0000-00000000e001', pg_temp.i('c'), pg_temp.i('ap2'), 'cancel', repeat('a',64), now() - interval '1 second');
set local role service_role;
select ok(not public.confirm_identity_check('00000000-0000-0000-0000-00000000e001', repeat('a',64)), 'expired code fails');
reset role;
update public.identity_challenges set verified_at = now() - interval '11 minutes';
set local role service_role;
select throws_like($$ select public.create_verified_change_request('00000000-0000-0000-0000-00000000e001') $$,
  'Identity verification%', 'expired verification cannot be used');
reset role;

update public.patients set phone = '9000000001' where id = pg_temp.i('pat2');
delete from public.identity_challenges;
set local role service_role;
select is(public.start_identity_check(gen_random_uuid(), repeat('a',64), pg_temp.i('c'), 'Ravi', '9000000001',
  (select d from t), 'cancel'), null, 'freshly changed number gets no code');
reset role;

select * from finish();
rollback;
