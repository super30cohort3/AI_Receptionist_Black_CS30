begin;
create extension if not exists pgtap;
select no_plan();

-- 41 owner, 42 and 43 doctors, 44 receptionist, 45 outsider
insert into auth.users(id, email) select ('00000000-0000-0000-0000-0000000000' || n)::uuid, n || '@s.test'
from unnest(array['41','42','43','44','45']) n;
create function pg_temp.u(n text) returns uuid language sql immutable as
  $$ select ('00000000-0000-0000-0000-0000000000' || n)::uuid $$;
create function pg_temp.login(n text) returns void language sql as
  $$ select set_config('request.jwt.claim.sub', pg_temp.u(n)::text, true) $$;
create temp table k(name text primary key, id uuid);
grant select, insert on k to authenticated;
create function pg_temp.i(n text) returns uuid language sql as $$ select id from k where name = n $$;
-- d is a Monday at least a week away.
create temp table t as select (date_trunc('week', now() + interval '14 days'))::date as d;
grant select on t to authenticated, service_role;
grant select on k to service_role;
create function pg_temp.at(h text) returns timestamptz language sql as
  $$ select (d + h::time) at time zone 'Asia/Kolkata' from t $$;
create function pg_temp.states(doc text) returns text language sql as $$
  select string_agg(to_char(slot_start at time zone 'Asia/Kolkata', 'HH24:MI') || ' ' || state, ', ' order by slot_start)
  from public.get_day_slots(pg_temp.i('c'), (select d from t)) where doctor_id = pg_temp.i(doc) $$;

select pg_temp.login('41');
set local role authenticated;
insert into k select 'c', public.create_clinic('Slots', 'Delhi');
select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('42'), 'doctor');
select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('43'), 'doctor');
select public.add_clinic_member(pg_temp.i('c'), pg_temp.u('44'), 'receptionist');
insert into public.doctors(clinic_id, user_id, name) values
  (pg_temp.i('c'), pg_temp.u('42'), 'Dr. A'), (pg_temp.i('c'), pg_temp.u('43'), 'Dr. B');
insert into k select 'a', id from public.doctors where name = 'Dr. A';
insert into k select 'b', id from public.doctors where name = 'Dr. B';
insert into public.doctor_availability(clinic_id, doctor_id, weekday, starts_at, ends_at)
  values (pg_temp.i('c'), pg_temp.i('b'), 1, '09:00', '15:00');
insert into public.doctor_lunch_breaks(clinic_id, doctor_id, weekday, starts_at, ends_at)
  values (pg_temp.i('c'), pg_temp.i('b'), 1, '11:00', '13:30');
select is(pg_temp.states('b'), '09:00 free, 10:00 free, 13:30 free', 'hours saved the old way still work');

select pg_temp.login('42');
select lives_ok($$ select public.save_doctor_slots(pg_temp.i('a'), '{"1":[10,9,14,9,16,22],"3":[8]}') $$, 'doctor saves own slots');
select results_eq($$ select weekday::int, starts_at, ends_at from public.doctor_availability order by 1, 2 $$,
  $$ values (1,'09:00'::time,'11:00'::time), (1,'14:00','15:00'), (1,'16:00','17:00'), (1,'22:00','23:00'), (3,'08:00','09:00') $$,
  'neighbouring hours are joined and gaps stay');
select is((select array_agg(to_char(slot_start at time zone 'Asia/Kolkata', 'HH24') order by slot_start)
  from public.get_available_slots(pg_temp.i('c'), pg_temp.i('a'), (select d from t))),
  array['09','10','14','16','22'], 'Nixi is offered exactly the chosen slots');
select is((select count(distinct doctor_id)::int from public.get_day_slots(pg_temp.i('c'), (select d from t))), 1,
  'a doctor sees only their own column');
select throws_like($$ select public.save_doctor_slots(pg_temp.i('b'), '{}') $$, 'Only the doctor%', 'not another doctor');
select throws_like($$ select public.save_doctor_slots(pg_temp.i('a'), '{"1":[23]}') $$, 'Please choose%', 'no slot reaching midnight');
select throws_like($$ select public.save_doctor_slots(pg_temp.i('a'), '{"7":[9]}') $$, 'Please choose%', 'no eighth day');
select throws_like($$ select public.save_doctor_slots(pg_temp.i('a'), '{"1":[null]}') $$, 'Please choose%', 'no empty hour');
select throws_like($$ select public.save_doctor_slots(pg_temp.i('a'), '{"1":9}') $$, 'Please choose%', 'hours must be a list');
select is((select count(*)::int from public.doctor_availability), 5, 'a refused save changes nothing');

select pg_temp.login('44');
select throws_like($$ select public.save_doctor_slots(pg_temp.i('a'), '{}') $$, 'Only the doctor%', 'receptionist cannot change slots');
select pg_temp.login('45');
select is((select count(*)::int from public.get_day_slots(pg_temp.i('c'), (select d from t))), 0, 'outsider sees no slots');

-- A gap cannot be booked. A request holds its slot, and accepting it books the slot.
select pg_temp.login('41');
reset role;
select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
select throws_like($$ select public.create_new_request(pg_temp.i('c'), 'P', '9000000001', pg_temp.i('a'), pg_temp.at('11:00')) $$,
  '%outside the doctor working hours%', 'a slot in the gap is refused');
select throws_like($$ select public.create_new_request(pg_temp.i('c'), 'P', '9000000001', pg_temp.i('a'), pg_temp.at('10:30')) $$,
  '%outside the doctor working hours%', 'a slot running into the gap is refused');
select lives_ok($$ select public.create_new_request(pg_temp.i('c'), 'P', '9000000001', pg_temp.i('a'), pg_temp.at('14:00')) $$, 'a chosen slot is fine');
reset role;
insert into k select 'r', id from public.pending_changes where doctor_id = pg_temp.i('a');
select pg_temp.login('44');
set local role authenticated;
select is(pg_temp.states('a'), '09:00 free, 10:00 free, 14:00 waiting, 16:00 free, 22:00 free', 'a held slot is waiting');
select pg_temp.login('41');
select lives_ok($$ select public.review_pending_change(pg_temp.i('r'), 'accepted') $$, 'accept it');
select is(pg_temp.states('a'), '09:00 free, 10:00 free, 14:00 booked, 16:00 free, 22:00 free', 'an accepted slot is booked');

select lives_ok($$ select public.save_doctor_slots(pg_temp.i('b'), '{"1":[12]}') $$, 'owner can set a doctor''s slots');
select is(pg_temp.states('b'), '12:00 free', 'saving clears the old lunch break');
select lives_ok($$ select public.save_doctor_slots(pg_temp.i('b'), '{}') $$, 'all slots can be cleared');
select results_eq($$ select slot_start, state from public.get_day_slots(pg_temp.i('c'), (select d from t)) where doctor_id = pg_temp.i('b') $$,
  $$ values (null::timestamptz, null::text) $$, 'a doctor without slots is still listed');
reset role;
set local role anon;
select throws_ok($$ select * from public.get_day_slots(gen_random_uuid(), current_date) $$, '42501', null, 'sign-in is needed');
reset role;

select * from finish();
rollback;
