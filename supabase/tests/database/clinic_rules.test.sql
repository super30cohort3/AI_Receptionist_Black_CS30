begin;
create extension if not exists pgtap;
select no_plan();

insert into auth.users(id, email) select ('00000000-0000-0000-0000-0000000000' || n)::uuid, n || '@t.test'
from unnest(array['01','02','03','04','05','06','07']) n;
-- 01 owner, 02 admin, 03 doctor A, 04 doctor B, 05 receptionist, 06 other clinic, 07 no membership
create temp table k(name text primary key, id uuid);
create temp table t(d date);
insert into t select current_date + 14 + ((8 - extract(isodow from current_date + 14)::int) % 7);
grant select, insert on k to authenticated, service_role;
grant select on t to authenticated, service_role;
create function pg_temp.u(n text) returns void language sql as
  $$ select set_config('request.jwt.claim.sub', case when n is null then '' else '00000000-0000-0000-0000-0000000000' || n end, true) $$;
create function pg_temp.i(n text) returns uuid language sql as $$ select id from k where name = n $$;
create function pg_temp.at(h text, plus int default 0) returns timestamptz language sql as
  $$ select (d + plus + h::time) at time zone 'Asia/Kolkata' from t $$;
-- Exercises the internal core; public entry points are tested separately.
create function pg_temp.core(typ text, pname text, phone text, appt uuid, doc uuid default null, st timestamptz default null)
returns uuid language plpgsql security definer as $$ begin
  perform set_config('nivara.identity_method', case when typ = 'new' then '' else 'in_person' end, true);
  return private.create_change_request(pg_temp.i('c'), typ, pname, phone, appt, doc, null, st);
end $$;
create function pg_temp.req(n text, typ text, appt text, doc text, h text, pname text default 'Asha')
returns void language sql as $$
  insert into k select n, pg_temp.core(typ, pname, '9876543210',
    pg_temp.i(appt), pg_temp.i(doc), pg_temp.at(h)) $$;

select pg_temp.u('01');
set local role authenticated;
insert into k select 'c', public.create_clinic('One', 'Delhi');
select public.add_clinic_member(pg_temp.i('c'), '00000000-0000-0000-0000-000000000002', 'admin');
select public.add_clinic_member(pg_temp.i('c'), '00000000-0000-0000-0000-000000000003', 'doctor');
select public.add_clinic_member(pg_temp.i('c'), '00000000-0000-0000-0000-000000000004', 'doctor');
select public.add_clinic_member(pg_temp.i('c'), '00000000-0000-0000-0000-000000000005', 'receptionist');
reset role;
insert into k values ('a', gen_random_uuid()), ('b', gen_random_uuid());
insert into public.doctors(id, clinic_id, user_id, name) values
 (pg_temp.i('a'), pg_temp.i('c'), '00000000-0000-0000-0000-000000000003', 'A'),
 (pg_temp.i('b'), pg_temp.i('c'), '00000000-0000-0000-0000-000000000004', 'B');
select throws_like($$ insert into public.doctors(clinic_id, user_id, name)
  values (pg_temp.i('c'), '00000000-0000-0000-0000-000000000007', 'X') $$,
  '%doctor member%', 'login without doctor membership cannot be linked');

set local role authenticated;
select pg_temp.u('03');
select lives_ok($$ insert into public.doctor_availability(clinic_id, doctor_id, weekday, starts_at, ends_at)
  values (pg_temp.i('c'), pg_temp.i('a'), 1, '09:00', '17:00') $$, 'doctor sets own hours');
select lives_ok($$ insert into public.doctor_lunch_breaks(clinic_id, doctor_id, weekday, starts_at, ends_at)
  values (pg_temp.i('c'), pg_temp.i('a'), 1, '13:00', '14:00') $$, 'doctor sets own lunch');
select throws_ok($$ insert into public.doctor_lunch_breaks(clinic_id, doctor_id, weekday, starts_at, ends_at)
  values (pg_temp.i('c'), pg_temp.i('b'), 1, '13:00', '14:00') $$, '42501', null, 'not another doctor''s lunch');
select pg_temp.u('04');
insert into public.doctor_availability(clinic_id, doctor_id, weekday, starts_at, ends_at)
  values (pg_temp.i('c'), pg_temp.i('b'), 1, '09:00', '17:00');
select is((select count(*)::int from public.doctor_availability), 1, 'doctor sees only own hours');
reset role;

select pg_temp.u(null);
set local role service_role;
select results_eq($$ select (slot_start at time zone 'Asia/Kolkata')::time
  from public.get_available_slots(pg_temp.i('c'), pg_temp.i('a'), (select d from t)) $$,
  $$ values ('09:00'::time),('10:00'),('11:00'),('12:00'),('14:00'),('15:00'),('16:00') $$,
  'slots skip lunch and stay inside hours');
select throws_like($$ select pg_temp.req('x','new',null,'a','12:30') $$, '%lunch%', 'lunch overlap refused');
select throws_like($$ select pg_temp.req('x','new',null,'a','16:30') $$, '%working hours%', 'after hours refused');
select lives_ok($$ select pg_temp.req('r1','new',null,'a','10:00') $$, 'Nixi creates a request');
select throws_like($$ select pg_temp.req('x','new',null,'a','10:00') $$, '%held%', 'pending request holds the slot');
select throws_ok($$ insert into public.appointments(clinic_id, patient_id, doctor_id, starts_at, ends_at)
  values (pg_temp.i('c'), gen_random_uuid(), pg_temp.i('a'), now(), now() + interval '1 hour') $$,
  '42501', null, 'server key cannot confirm directly');
select throws_ok($$ select public.review_pending_change(pg_temp.i('r1'), 'accepted') $$,
  null, null, 'server key cannot approve');
reset role;
select is((select count(*)::int from public.appointments where clinic_id = pg_temp.i('c')), 0, 'request alone confirms nothing');

set local role authenticated;
select pg_temp.u('05');
select throws_like($$ select public.review_pending_change(pg_temp.i('r1'), 'accepted') $$, 'Only the assigned%', 'receptionist cannot approve');
select throws_like($$ select public.review_pending_change(pg_temp.i('r1'), 'rejected') $$, 'Only the assigned%', 'receptionist cannot reject');
select throws_ok($$ select public.create_new_request(pg_temp.i('c'), 'P', '9876500000', pg_temp.i('a'), pg_temp.at('15:00')) $$,
  '42501', null, 'logged-in users cannot bypass the API');
select pg_temp.u('04');
select throws_like($$ select public.review_pending_change(pg_temp.i('r1'), 'accepted') $$, 'Only the assigned%', 'other doctor cannot approve');
reset role;

-- schedule changes after the request are rechecked
update public.doctor_lunch_breaks set starts_at = '10:00', ends_at = '11:00' where doctor_id = pg_temp.i('a');
set local role authenticated;
select pg_temp.u('03');
select throws_like($$ select public.review_pending_change(pg_temp.i('r1'), 'accepted') $$, '%lunch%', 'lunch rechecked at approval');
reset role;
update public.doctor_lunch_breaks set starts_at = '13:00', ends_at = '14:00' where doctor_id = pg_temp.i('a');
update public.doctor_availability set starts_at = '11:00' where doctor_id = pg_temp.i('a');
set local role authenticated;
select throws_like($$ select public.review_pending_change(pg_temp.i('r1'), 'accepted') $$, '%working hours%', 'hours rechecked at approval');
reset role;
update public.doctor_availability set starts_at = '09:00' where doctor_id = pg_temp.i('a');
set local role authenticated;
insert into k select 'ap', public.review_pending_change(pg_temp.i('r1'), 'accepted');
select is((select status from public.appointments where id = pg_temp.i('ap')), 'confirmed', 'approval confirms the appointment');
select throws_like($$ select public.review_pending_change(pg_temp.i('r1'), 'accepted') $$, '%already%', 'cannot approve twice');

-- reschedule to another doctor
select pg_temp.u('01');
select pg_temp.req('r2','reschedule','ap','b','11:00');
select pg_temp.u('04');
select is((select count(*)::int from public.pending_changes where id = pg_temp.i('r2')), 0, 'proposed doctor cannot see it');
select throws_like($$ select public.review_pending_change(pg_temp.i('r2'), 'accepted') $$, 'Only the assigned%', 'proposed doctor cannot approve');
select pg_temp.u('03');
select throws_like($$ select public.review_pending_change(pg_temp.i('r2'), 'accepted') $$, '%change of doctor%', 'current doctor cannot reassign');
select pg_temp.u('02');
select lives_ok($$ select public.review_pending_change(pg_temp.i('r2'), 'accepted') $$, 'admin approves reassignment');
select pg_temp.u('03');
select is((select count(*)::int from public.patients), 0, 'previous doctor loses patient access');
select pg_temp.u('04');
select is((select count(*)::int from public.patients), 1, 'new doctor sees patient');

-- cancellation
select pg_temp.u('01');
select throws_like($$ select pg_temp.core('cancel', 'Asha', '9000000000', pg_temp.i('ap')) $$,
  'No upcoming%', 'cancel needs the matching phone');
insert into k select 'r3', pg_temp.core('cancel', 'Asha', '9876543210', pg_temp.i('ap'));
select throws_ok($$ select pg_temp.core('cancel', 'Asha', '9876543210', pg_temp.i('ap')) $$,
  '23505', null, 'one open request per appointment');
select pg_temp.u('04');
select lives_ok($$ select public.review_pending_change(pg_temp.i('r3'), 'accepted') $$, 'assigned doctor approves cancel');
select is((select status from public.appointments where id = pg_temp.i('ap')), 'cancelled', 'appointment cancelled');

-- rejection, expiry, shared phone
select pg_temp.u('01');
select pg_temp.req('r4','new',null,'a','15:00','Ravi');
select pg_temp.u('03');
select lives_ok($$ select public.review_pending_change(pg_temp.i('r4'), 'rejected') $$, 'doctor rejects');
select pg_temp.u('01');
select pg_temp.req('r5','new',null,'a','15:00','Ravi');
select pg_temp.req('r6','new',null,'a','16:00','Meena');
reset role;
update public.pending_changes set expires_at = now() - interval '1 minute' where id = pg_temp.i('r5');
set local role authenticated;
select throws_like($$ select public.review_pending_change(pg_temp.i('r5'), 'accepted') $$, '%expired%', 'expired cannot be approved');
select public.review_pending_change(pg_temp.i('r6'), 'accepted');
select is((select count(*)::int from public.patients where phone = '9876543210'), 2, 'shared phone keeps separate patients');
select is((select count(*)::int from public.decision_audit), 5, 'every decision audited');

-- column permissions and isolation
select throws_ok($$ update public.clinics set created_by = gen_random_uuid() $$, '42501', null, 'created_by is protected');
select throws_ok($$ update public.profiles set created_at = now() $$, '42501', null, 'profile timestamps protected');
select throws_ok($$ update public.doctors set clinic_id = clinic_id $$, '42501', null, 'doctor cannot change clinic');
select throws_like($$ update public.clinics set timezone = 'Nowhere' $$, '%timezone%', 'bad timezone refused');
select pg_temp.u('06');
select public.create_clinic('Two', 'Pune');
select is((select count(*)::int from public.clinics), 1, 'other owner sees one clinic');
select is((select count(*)::int from public.patients) + (select count(*)::int from public.appointments)
  + (select count(*)::int from public.pending_changes) + (select count(*)::int from public.doctors)
  + (select count(*)::int from public.doctor_lunch_breaks) + (select count(*)::int from public.decision_audit),
  0, 'no cross-clinic rows');
select throws_like($$ select * from public.get_available_slots(pg_temp.i('c'), pg_temp.i('a'), (select d from t)) $$,
  'Not authorized', 'no cross-clinic slots');
reset role;

-- database constraints, even for privileged code
select throws_ok($$ update public.appointments set ends_at = starts_at + interval '30 minutes' where clinic_id = pg_temp.i('c') $$, '23514', null, '60 minutes enforced');
select throws_ok($$ update public.services set duration_minutes = 30 $$ || '; insert into public.services(clinic_id,name,duration_minutes) values (pg_temp.i(''c''),''s'',30)', '23514', null, '30 minute service refused');
select throws_ok($$ insert into public.appointments(clinic_id, patient_id, doctor_id, starts_at, ends_at)
  select clinic_id, patient_id, doctor_id, starts_at + interval '30 minutes', ends_at + interval '30 minutes'
  from public.appointments where status = 'confirmed' and clinic_id = pg_temp.i('c') $$, '23P01', null, 'overlap refused');

-- same person working at two clinics
insert into k select 'c2', id from public.clinics where name = 'Two';
insert into public.memberships(clinic_id, user_id, role) values (pg_temp.i('c2'), '00000000-0000-0000-0000-000000000003', 'doctor');
insert into k values ('a2', gen_random_uuid());
insert into public.doctors(id, clinic_id, user_id, name) values (pg_temp.i('a2'), pg_temp.i('c2'), '00000000-0000-0000-0000-000000000003', 'A');
insert into public.patients(clinic_id, full_name, phone) values (pg_temp.i('c2'), 'Z', '9111111111');
select throws_ok($$ insert into public.appointments(clinic_id, patient_id, doctor_id, starts_at, ends_at)
  select pg_temp.i('c2'), (select id from public.patients where phone = '9111111111' and clinic_id = pg_temp.i('c2')), pg_temp.i('a2'), starts_at, ends_at
  from public.appointments where status = 'confirmed' and doctor_id = pg_temp.i('a') $$,
  '23P01', null, 'no double booking across clinics');

delete from public.memberships where clinic_id = pg_temp.i('c') and user_id = '00000000-0000-0000-0000-000000000004';
select ok((select user_id is null and not active from public.doctors where id = pg_temp.i('b')), 'removed doctor is unlinked');

select * from finish();
rollback;
