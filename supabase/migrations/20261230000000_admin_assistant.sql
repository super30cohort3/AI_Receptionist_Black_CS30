-- ============================================================
-- NIVARA: admin assistant reporting (read-only)
-- Nixi's admin assistant reports only from real clinic data.
-- Every function here checks that the signed-in user is an
-- owner or admin of the clinic. No table stores chat messages,
-- languages, response times, feedback or handoffs yet, so those
-- are reported as "not recorded" by the server, never estimated.
-- Apply BEFORE deploying the admin assistant code.
-- ============================================================
begin;
set local lock_timeout = '5s';

-- 1. Indexes for period reports --------------------------------
create index if not exists pending_changes_clinic_created_idx
  on public.pending_changes(clinic_id, created_at);
create index if not exists pending_changes_clinic_reviewed_idx
  on public.pending_changes(clinic_id, reviewed_at) where reviewed_at is not null;
create index if not exists pending_changes_clinic_expires_idx
  on public.pending_changes(clinic_id, expires_at);
create index if not exists appointments_clinic_created_idx
  on public.appointments(clinic_id, created_at);
create index if not exists patients_clinic_created_idx
  on public.patients(clinic_id, created_at);
create index if not exists identity_challenges_clinic_created_idx
  on public.identity_challenges(clinic_id, created_at);

-- 2. Clinic context for the assistant ----------------------------
-- Returns the clinic name, timezone and creation time only when
-- the caller is an owner or admin of that clinic.
create or replace function public.admin_clinic_context(p_clinic_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_result jsonb;
begin
  if v_user is null then
    raise exception 'Authentication required';
  end if;
  if p_clinic_id is null then
    raise exception 'Invalid clinic';
  end if;
  if not private.has_clinic_role(p_clinic_id, array['owner', 'admin']) then
    raise exception 'Only clinic owners and admins can use the admin assistant';
  end if;
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'timezone', c.timezone, 'created_at', c.created_at)
  into v_result
  from public.clinics c
  where c.id = p_clinic_id;
  if v_result is null then
    raise exception 'Clinic not found';
  end if;
  return v_result;
end $$;

revoke all on function public.admin_clinic_context(uuid)
  from public, anon, service_role;
grant execute on function public.admin_clinic_context(uuid) to authenticated;

-- 3. Period report for one clinic --------------------------------
-- p_from is inclusive, p_to is exclusive. All counting rules are
-- fixed here so every answer uses the same definitions.
create or replace function public.admin_assistant_report(
  p_clinic_id uuid,
  p_from timestamptz,
  p_to timestamptz
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;
  if not private.has_clinic_role(p_clinic_id, array['owner', 'admin']) then
    raise exception 'Only clinic owners and admins can use the admin assistant';
  end if;
  if p_from is null or p_to is null then
    raise exception 'A start and end time are required';
  end if;
  if p_to <= p_from then
    raise exception 'The end time must be after the start time';
  end if;
  if p_to - p_from > interval '10 years' then
    raise exception 'The date range is too long';
  end if;

  select c.timezone into v_tz from public.clinics c where c.id = p_clinic_id;
  if v_tz is null then
    raise exception 'Clinic not found';
  end if;

  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to, 'timezone', v_tz),

    'interactions', jsonb_build_object(
      'calls', (
        select count(*) from public.call_logs cl
        where cl.clinic_id = p_clinic_id and cl.call_time >= p_from and cl.call_time < p_to),
      'unique_callers', (
        select count(distinct cl.caller_phone) from public.call_logs cl
        where cl.clinic_id = p_clinic_id and cl.call_time >= p_from and cl.call_time < p_to
          and cl.caller_phone is not null and btrim(cl.caller_phone) <> ''),
      'calls_with_summary', (
        select count(*) from public.call_logs cl
        where cl.clinic_id = p_clinic_id and cl.call_time >= p_from and cl.call_time < p_to
          and cl.summary is not null and btrim(cl.summary) <> ''),
      'avg_call_duration_seconds', (
        select round(avg(cl.duration_seconds)::numeric, 1) from public.call_logs cl
        where cl.clinic_id = p_clinic_id and cl.call_time >= p_from and cl.call_time < p_to
          and cl.duration_seconds is not null),
      'total_call_duration_seconds', (
        select coalesce(sum(cl.duration_seconds), 0)::bigint from public.call_logs cl
        where cl.clinic_id = p_clinic_id and cl.call_time >= p_from and cl.call_time < p_to),
      'recent_call_summaries', coalesce((
        select jsonb_agg(jsonb_build_object(
          'time', t.call_time, 'summary', left(t.summary, 240)) order by t.call_time desc)
        from (
          select cl.call_time, cl.summary from public.call_logs cl
          where cl.clinic_id = p_clinic_id and cl.call_time >= p_from and cl.call_time < p_to
            and cl.summary is not null and btrim(cl.summary) <> ''
          order by cl.call_time desc limit 5
        ) t), '[]'::jsonb),
      'customers_who_sent_requests', (
        select count(distinct pc.patient_phone) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to),
      'new_patients_added', (
        select count(*) from public.patients pt
        where pt.clinic_id = p_clinic_id and pt.created_at >= p_from and pt.created_at < p_to)
    ),

    'bookings', jsonb_build_object(
      'requests_created', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to),
      'nixi_requests_created', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to
          and pc.created_by is null),
      'staff_requests_created', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to
          and pc.created_by is not null),
      'new_requests_created', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to
          and pc.request_type = 'new'),
      'nixi_new_requests_created', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to
          and pc.request_type = 'new' and pc.created_by is null),
      'reschedule_requests_created', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to
          and pc.request_type = 'reschedule'),
      'cancel_requests_created', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.created_at >= p_from and pc.created_at < p_to
          and pc.request_type = 'cancel'),
      'new_accepted', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'new' and pc.status = 'accepted'
          and pc.reviewed_at >= p_from and pc.reviewed_at < p_to),
      'nixi_new_accepted', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'new' and pc.status = 'accepted'
          and pc.created_by is null
          and pc.reviewed_at >= p_from and pc.reviewed_at < p_to),
      'new_rejected', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'new' and pc.status = 'rejected'
          and pc.reviewed_at >= p_from and pc.reviewed_at < p_to),
      'new_expired', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'new' and pc.status = 'expired'
          and pc.expires_at >= p_from and pc.expires_at < p_to),
      'new_pending_now', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'new' and pc.status = 'pending'
          and pc.expires_at > now()),
      'new_pending_overdue', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'new' and pc.status = 'pending'
          and pc.expires_at <= now()),
      'reschedules_accepted', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'reschedule' and pc.status = 'accepted'
          and pc.reviewed_at >= p_from and pc.reviewed_at < p_to),
      'reschedules_rejected', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'reschedule' and pc.status = 'rejected'
          and pc.reviewed_at >= p_from and pc.reviewed_at < p_to),
      'reschedules_expired', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'reschedule' and pc.status = 'expired'
          and pc.expires_at >= p_from and pc.expires_at < p_to),
      'reschedules_pending_now', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'reschedule'
          and pc.status = 'pending' and pc.expires_at > now()),
      'cancels_accepted', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'cancel' and pc.status = 'accepted'
          and pc.reviewed_at >= p_from and pc.reviewed_at < p_to),
      'cancels_rejected', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'cancel' and pc.status = 'rejected'
          and pc.reviewed_at >= p_from and pc.reviewed_at < p_to),
      'cancels_expired', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'cancel' and pc.status = 'expired'
          and pc.expires_at >= p_from and pc.expires_at < p_to),
      'cancels_pending_now', (
        select count(*) from public.pending_changes pc
        where pc.clinic_id = p_clinic_id and pc.request_type = 'cancel'
          and pc.status = 'pending' and pc.expires_at > now()),
      'appointments_created', (
        select count(*) from public.appointments a
        where a.clinic_id = p_clinic_id and a.created_at >= p_from and a.created_at < p_to),
      'appointments_confirmed_current', (
        select count(*) from public.appointments a
        where a.clinic_id = p_clinic_id and a.created_at >= p_from and a.created_at < p_to
          and a.status = 'confirmed'),
      'appointments_completed_current', (
        select count(*) from public.appointments a
        where a.clinic_id = p_clinic_id and a.created_at >= p_from and a.created_at < p_to
          and a.status = 'completed'),
      'appointments_cancelled_current', (
        select count(*) from public.appointments a
        where a.clinic_id = p_clinic_id and a.created_at >= p_from and a.created_at < p_to
          and a.status = 'cancelled'),
      'appointments_completed_in_period', (
        select count(*) from public.appointments a
        where a.clinic_id = p_clinic_id and a.status = 'completed'
          and a.starts_at >= p_from and a.starts_at < p_to),
      'appointments_cancelled_total', (
        select count(*) from public.appointments a
        where a.clinic_id = p_clinic_id and a.status = 'cancelled'),
      'upcoming_count', (
        select count(*) from public.appointments a
        where a.clinic_id = p_clinic_id and a.status = 'confirmed' and a.starts_at > now()),
      'upcoming_appointments', coalesce((
        select jsonb_agg(jsonb_build_object(
          'starts_at', t.starts_at, 'doctor', t.doctor, 'service', t.service,
          'patient_first_name', t.patient) order by t.starts_at)
        from (
          select a.starts_at, d.name as doctor, s.name as service,
            split_part(pt.full_name, ' ', 1) as patient
          from public.appointments a
          join public.doctors d on d.id = a.doctor_id and d.clinic_id = a.clinic_id
          join public.patients pt on pt.id = a.patient_id and pt.clinic_id = a.clinic_id
          left join public.services s on s.id = a.service_id and s.clinic_id = a.clinic_id
          where a.clinic_id = p_clinic_id and a.status = 'confirmed' and a.starts_at > now()
          order by a.starts_at limit 10
        ) t), '[]'::jsonb),
      'busiest_day', (
        select jsonb_build_object('date', d::text, 'bookings', n)
        from (
          select (a.created_at at time zone v_tz)::date as d, count(*) as n
          from public.appointments a
          where a.clinic_id = p_clinic_id and a.created_at >= p_from and a.created_at < p_to
          group by 1 order by n desc, d asc limit 1
        ) x),
      'top_start_slots', coalesce((
        select jsonb_agg(jsonb_build_object('slot', t.slot, 'bookings', t.n) order by t.n desc, t.slot)
        from (
          select to_char(a.starts_at at time zone v_tz, 'HH24:00') as slot, count(*) as n
          from public.appointments a
          where a.clinic_id = p_clinic_id and a.created_at >= p_from and a.created_at < p_to
          group by 1 order by n desc, slot asc limit 5
        ) t), '[]'::jsonb)
    ),

    'services', jsonb_build_object(
      'active_services', (
        select count(*) from public.services s
        where s.clinic_id = p_clinic_id and s.active),
      'top_requested', coalesce((
        select jsonb_agg(jsonb_build_object('service', t.name, 'requests', t.n) order by t.n desc, t.name)
        from (
          select coalesce(s.name, 'No service chosen') as name, count(*) as n
          from public.pending_changes pc
          left join public.services s on s.id = pc.service_id and s.clinic_id = pc.clinic_id
          where pc.clinic_id = p_clinic_id and pc.request_type = 'new'
            and pc.created_at >= p_from and pc.created_at < p_to
          group by 1 order by n desc, name asc limit 5
        ) t), '[]'::jsonb),
      'top_booked', coalesce((
        select jsonb_agg(jsonb_build_object('service', t.name, 'bookings', t.n) order by t.n desc, t.name)
        from (
          select coalesce(s.name, 'No service chosen') as name, count(*) as n
          from public.pending_changes pc
          left join public.services s on s.id = pc.service_id and s.clinic_id = pc.clinic_id
          where pc.clinic_id = p_clinic_id and pc.request_type = 'new' and pc.status = 'accepted'
            and pc.reviewed_at >= p_from and pc.reviewed_at < p_to
          group by 1 order by n desc, name asc limit 10
        ) t), '[]'::jsonb),
      'zero_booking_services', coalesce((
        select jsonb_agg(s.name order by s.name)
        from public.services s
        where s.clinic_id = p_clinic_id and s.active
          and not exists (
            select 1 from public.pending_changes pc
            where pc.clinic_id = p_clinic_id and pc.service_id = s.id
              and pc.request_type = 'new' and pc.status = 'accepted'
              and pc.reviewed_at >= p_from and pc.reviewed_at < p_to)
      ), '[]'::jsonb)
    ),

    'operations', jsonb_build_object(
      'identity_checks_started', (
        select count(*) from public.identity_challenges ic
        where ic.clinic_id = p_clinic_id and ic.created_at >= p_from and ic.created_at < p_to),
      'identity_checks_verified', (
        select count(*) from public.identity_challenges ic
        where ic.clinic_id = p_clinic_id
          and ic.verified_at >= p_from and ic.verified_at < p_to),
      'identity_wrong_code_attempts', (
        select coalesce(sum(ic.attempts), 0)::integer from public.identity_challenges ic
        where ic.clinic_id = p_clinic_id and ic.created_at >= p_from and ic.created_at < p_to),
      'identity_challenges_expired_unverified', (
        select count(*) from public.identity_challenges ic
        where ic.clinic_id = p_clinic_id and ic.verified_at is null and ic.expires_at <= now()
          and ic.created_at >= p_from and ic.created_at < p_to),
      'notifications_sent', (
        select count(*) from public.notification_outbox o
        join public.pending_changes pc on pc.id = o.request_id and pc.clinic_id = p_clinic_id
        where o.status = 'sent' and o.sent_at >= p_from and o.sent_at < p_to),
      'notifications_failed_for_period_requests', (
        select count(*) from public.notification_outbox o
        join public.pending_changes pc on pc.id = o.request_id and pc.clinic_id = p_clinic_id
        where o.status = 'failed'
          and pc.created_at >= p_from and pc.created_at < p_to),
      'notifications_failed_total', (
        select count(*) from public.notification_outbox o
        join public.pending_changes pc on pc.id = o.request_id and pc.clinic_id = p_clinic_id
        where o.status = 'failed'),
      'notifications_pending_backlog', (
        select count(*) from public.notification_outbox o
        join public.pending_changes pc on pc.id = o.request_id and pc.clinic_id = p_clinic_id
        where o.status = 'pending')
    )
  ) into v_result;

  return v_result;
end $$;

revoke all on function public.admin_assistant_report(uuid, timestamptz, timestamptz)
  from public, anon, service_role;
grant execute on function public.admin_assistant_report(uuid, timestamptz, timestamptz)
  to authenticated;

commit;
