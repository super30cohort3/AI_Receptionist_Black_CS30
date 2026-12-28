-- ============================================================
-- NIVARA: the clinic confirms each person who joins with a code,
-- and doctors choose the one-hour slots they are available for.
-- People who already belong to a clinic are not affected.
-- ============================================================
begin;
set local lock_timeout = '5s';

-- A. Joining needs the clinic's confirmation -----------------
-- A used code with no decision is a person waiting. They have no membership
-- yet, so they can read nothing of the clinic.
alter table public.staff_invites
  add column joined_by uuid references auth.users(id) on delete cascade,
  add column joined_name text,
  add column decision text check (decision in ('confirmed','declined')),
  add column decided_by uuid references auth.users(id) on delete set null,
  add column decided_at timestamptz;
create unique index staff_invites_one_waiting_idx on public.staff_invites(clinic_id, joined_by)
  where joined_by is not null and decision is null;

-- Same checks as before, but it now asks to join instead of joining.
create or replace function public.accept_staff_invite(p_code text, p_full_name text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_name text := left(trim(coalesce(p_full_name, '')), 200);
  v public.staff_invites%rowtype;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if v_name = '' then raise exception 'Your name is required'; end if;

  select * into v from public.staff_invites
  where code_hash = private.invite_hash(p_code) for update;
  if not found or v.used_at is not null or v.expires_at <= now() then
    raise exception 'This code is wrong, already used or expired';
  end if;
  -- A code stops working if its creator could no longer invite this role.
  if not exists (
    select 1 from public.memberships
    where clinic_id = v.clinic_id and user_id = v.created_by
      and (role = 'owner' or (role = 'admin' and v.role <> 'admin'))) then
    raise exception 'This code is wrong, already used or expired';
  end if;
  if exists (select 1 from public.memberships
             where clinic_id = v.clinic_id and user_id = v_user) then
    raise exception 'You already belong to this clinic';
  end if;
  if exists (select 1 from public.staff_invites
             where clinic_id = v.clinic_id and joined_by = v_user and decision is null) then
    raise exception 'You are already waiting for this clinic to confirm you';
  end if;

  update public.staff_invites
  set used_at = now(), joined_by = v_user, joined_name = v_name where id = v.id;
  return v.clinic_id;
end $$;

-- What the person who used a code sees on the login page.
create function public.my_join_requests()
returns table (clinic_name text, role text, declined boolean)
language sql stable security definer set search_path = '' as $$
  select c.name, i.role, i.decision is not null
  from public.staff_invites i join public.clinics c on c.id = i.clinic_id
  where i.joined_by = (select auth.uid()) and i.decision is distinct from 'confirmed'
  order by i.used_at desc;
$$;

-- People waiting for this reviewer. Only the owner sees someone joining as admin.
create function public.list_join_requests(p_clinic_id uuid)
returns table (id uuid, full_name text, email text, role text, listed_doctor text, asked_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.id, i.joined_name, u.email::text, i.role, d.name, i.used_at
  from public.staff_invites i
  join auth.users u on u.id = i.joined_by
  left join public.doctors d on d.id = i.doctor_id
  where i.clinic_id = p_clinic_id and i.decision is null
    and private.has_clinic_role(p_clinic_id,
      case when i.role = 'admin' then array['owner'] else array['owner','admin'] end)
  order by i.used_at;
$$;

create function public.review_join_request(p_request_id uuid, p_decision text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.staff_invites%rowtype;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
  if p_decision is null or p_decision not in ('confirmed','declined') then
    raise exception 'Decision must be confirmed or declined';
  end if;
  select * into v from public.staff_invites
  where id = p_request_id and joined_by is not null for update;
  if not found or not private.has_clinic_role(v.clinic_id,
       case when v.role = 'admin' then array['owner'] else array['owner','admin'] end) then
    raise exception 'Only the clinic owner or an admin can confirm this person';
  end if;
  if v.decision is not null then
    raise exception 'This person has already been confirmed or declined';
  end if;

  if p_decision = 'confirmed' then
    if exists (select 1 from public.memberships
               where clinic_id = v.clinic_id and user_id = v.joined_by) then
      raise exception 'This person already belongs to the clinic';
    end if;
    insert into public.profiles(id, full_name) values (v.joined_by, v.joined_name)
    on conflict (id) do nothing;
    insert into public.memberships(clinic_id, user_id, role)
    values (v.clinic_id, v.joined_by, v.role);
    if v.role = 'doctor' then
      if v.doctor_id is null then
        insert into public.doctors(clinic_id, user_id, name)
        values (v.clinic_id, v.joined_by, v.joined_name);
      else
        update public.doctors set user_id = v.joined_by, active = true
        where id = v.doctor_id and clinic_id = v.clinic_id and user_id is null;
        if not found then raise exception 'That doctor already has a login'; end if;
      end if;
    end if;
  else
    insert into public.security_audit(clinic_id, actor_id, action, subject_id, detail)
    values (v.clinic_id, (select auth.uid()), 'join_declined', v.joined_by, v.role);
  end if;

  update public.staff_invites
  set decision = p_decision, decided_by = (select auth.uid()), decided_at = now()
  where id = v.id;
end $$;

-- B. Doctors choose their slots ------------------------------
-- A day may now have several blocks of hours, such as 9 to 12 and 2 to 5.
-- The booking check already accepts a slot that fits inside any one block.
alter table public.doctor_availability
  drop constraint doctor_availability_doctor_id_weekday_key,
  add constraint doctor_availability_block_key unique (doctor_id, weekday, starts_at);

-- Replaces a doctor's whole week. p_week maps a weekday (Sunday is 0) to the
-- hours when a slot starts, for example {"1": [9, 10, 14]}.
create function public.save_doctor_slots(p_doctor_id uuid, p_week jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_clinic uuid;
begin
  select clinic_id into v_clinic from public.doctors where id = p_doctor_id;
  if v_clinic is null or not (private.has_clinic_role(v_clinic, array['owner','admin'])
       or private.is_assigned_doctor(v_clinic, p_doctor_id)) then
    raise exception 'Only the doctor, the clinic owner or an admin can change these slots';
  end if;
  if p_week is null or jsonb_typeof(p_week) <> 'object'
     or exists (select 1 from jsonb_each(p_week) d
                where d.key !~ '^[0-6]$' or jsonb_typeof(d.value) <> 'array') then
    raise exception 'Please choose the slots again';
  end if;
  -- The last slot starts at 10 PM, because a booking may not reach midnight.
  if exists (select 1 from jsonb_each(p_week) d
             cross join lateral jsonb_array_elements_text(d.value) h(hour)
             where h.hour is null or h.hour !~ '^([0-9]|1[0-9]|2[0-2])$') then
    raise exception 'Please choose the slots again';
  end if;

  perform private.lock_doctor(p_doctor_id);
  delete from public.doctor_availability where doctor_id = p_doctor_id;
  -- A break is now simply a slot that is not chosen.
  delete from public.doctor_lunch_breaks where doctor_id = p_doctor_id;
  -- Neighbouring hours become one block.
  insert into public.doctor_availability(clinic_id, doctor_id, weekday, starts_at, ends_at)
  select v_clinic, p_doctor_id, day, make_time(min(hour), 0, 0), make_time(max(hour) + 1, 0, 0)
  from (
    select day, hour, hour - row_number() over (partition by day order by hour) as block
    from (select distinct d.key::int as day, h.hour::int as hour
          from jsonb_each(p_week) d
          cross join lateral jsonb_array_elements_text(d.value) h(hour)) chosen
  ) numbered
  group by day, block;
end $$;

-- Every slot in a doctor's hours on a date, booked or not.
create function private.doctor_day_slots(p_clinic_id uuid, p_doctor_id uuid, p_date date)
returns setof timestamptz
language sql stable security definer set search_path = '' as $$
  with hours as (
    select a.starts_at as s, a.ends_at as e, b.starts_at as bs, b.ends_at as be
    from public.doctor_availability a
    left join public.doctor_lunch_breaks b
      on b.doctor_id = a.doctor_id and b.weekday = a.weekday
    where a.clinic_id = p_clinic_id and a.doctor_id = p_doctor_id
      and a.weekday = extract(dow from p_date)
  ), windows as (
    -- Hourly slots restart after lunch.
    select s, least(e, coalesce(bs, e)) as e from hours
    union all
    select greatest(s, be), e from hours where be is not null
  )
  select distinct (g at time zone c.timezone)
  from windows w
  cross join public.clinics c
  cross join lateral generate_series(
    p_date + w.s, p_date + w.e - interval '60 minutes', interval '60 minutes') g
  where c.id = p_clinic_id and w.e > w.s;
$$;

-- Slots Nixi may offer. Same result as before, using the shared list above.
create or replace function public.get_available_slots(p_clinic_id uuid, p_doctor_id uuid, p_date date)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null
     and not private.has_clinic_role(p_clinic_id, array['owner','admin','receptionist'])
     and not private.is_assigned_doctor(p_clinic_id, p_doctor_id) then
    raise exception 'Not authorized';
  end if;
  return query
  select st, st + interval '60 minutes'
  from private.doctor_day_slots(p_clinic_id, p_doctor_id, p_date) st
  where private.slot_problem(p_clinic_id, p_doctor_id, st, null, true) is null
  order by st;
end $$;

-- The slot table for one day. A doctor gets only their own column.
-- slot_start is null for a doctor with no slots that day.
create function public.get_day_slots(p_clinic_id uuid, p_date date)
returns table (doctor_id uuid, doctor_name text, slot_start timestamptz, state text)
language sql stable security definer set search_path = '' as $$
  select d.id, d.name, st,
    case when st is null then null
      when exists (select 1 from public.appointments a
        where (a.doctor_id = d.id or a.doctor_user_id = d.user_id)
          and a.status in ('confirmed','completed')
          and a.starts_at < st + interval '60 minutes' and a.ends_at > st) then 'booked'
      when st <= now() then 'past'
      when private.slot_problem(p_clinic_id, d.id, st, null, true) is null then 'free'
      else 'waiting' end
  from public.doctors d
  left join lateral private.doctor_day_slots(p_clinic_id, d.id, p_date) st on true
  where d.clinic_id = p_clinic_id and d.active
    and (private.has_clinic_role(p_clinic_id, array['owner','admin','receptionist'])
         or private.is_assigned_doctor(p_clinic_id, d.id))
  order by d.name, d.id, st;
$$;

-- C. Grants --------------------------------------------------
revoke all on function private.doctor_day_slots(uuid, uuid, date)
  from public, anon, authenticated, service_role;
revoke all on function
  public.my_join_requests(), public.list_join_requests(uuid),
  public.review_join_request(uuid, text), public.save_doctor_slots(uuid, jsonb),
  public.get_day_slots(uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function
  public.my_join_requests(), public.list_join_requests(uuid),
  public.review_join_request(uuid, text), public.save_doctor_slots(uuid, jsonb),
  public.get_day_slots(uuid, date)
  to authenticated;

commit;
