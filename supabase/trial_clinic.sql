-- One-time trial setup. Run in the Supabase SQL editor AFTER the migrations, and
-- after creating your own login under Authentication > Users. Edit the 3 values.
do $$
declare
  v_email text := 'YOUR_LOGIN_EMAIL';
  v_clinic_name text := 'Demo Clinic';
  v_doctor text := 'Dr. Demo';
  v_user uuid; v_clinic uuid; v_doc uuid;
begin
  select id into v_user from auth.users where email = v_email;
  if v_user is null then raise exception 'No login found for %', v_email; end if;
  perform set_config('request.jwt.claim.sub', v_user::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_user)::text, true);
  v_clinic := public.create_clinic(v_clinic_name, 'Delhi');
  insert into public.doctors(clinic_id, name) values (v_clinic, v_doctor) returning id into v_doc;
  -- Monday to Saturday, 10:00 to 17:00, lunch 13:00 to 14:00
  insert into public.doctor_availability(clinic_id, doctor_id, weekday, starts_at, ends_at)
    select v_clinic, v_doc, d, '10:00', '17:00' from generate_series(1, 6) d;
  insert into public.doctor_lunch_breaks(clinic_id, doctor_id, weekday, starts_at, ends_at)
    select v_clinic, v_doc, d, '13:00', '14:00' from generate_series(1, 6) d;
  raise notice 'WHATSAPP_CLINIC_ID = %', v_clinic;
end $$;

select id as whatsapp_clinic_id, name from public.clinics;

-- To see and approve requests until there is a staff screen:
-- select id, patient_name, patient_phone, proposed_start from public.pending_changes where status = 'pending';
-- begin;
--   select set_config('request.jwt.claim.sub', (select id::text from auth.users where email = 'YOUR_LOGIN_EMAIL'), true);
--   select public.review_pending_change('REQUEST_ID', 'accepted');
-- commit;
