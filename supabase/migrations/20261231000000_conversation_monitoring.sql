-- ============================================================
-- NIVARA: customer conversation monitoring (chat transcripts)
-- Stores the real messages exchanged between customers and Nixi on the
-- website chat, so clinic owners and admins can read them on /conversations.
-- Only the signed-in owner or admin of the conversation's clinic can read them.
-- Writes happen only from trusted server code with the service role key.
-- Apply BEFORE deploying the conversation monitoring code.
-- ============================================================
begin;
set local lock_timeout = '5s';

-- 1. Tables ------------------------------------------------------
-- A conversation starts before a clinic is known (the customer chooses the
-- clinic during the chat). clinic_id stays null until Nixi shows a booking
-- form or the customer sends the booking form. Conversations with no clinic
-- are not visible to any clinic.
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid references public.clinics(id) on delete cascade,
  customer_name text,
  customer_phone text,
  customer_email text,
  -- Stored states. "inactive" is derived from last_message_at in the
  -- read functions; "completed" is set only when the linked booking request
  -- is accepted; "escalated" is reserved for a future human handoff.
  status text not null default 'active'
    check (status in ('active', 'completed', 'escalated')),
  -- Script type seen in customer messages: 'hindi' = Devanagari script,
  -- 'roman' = English or Hinglish in Latin script. Null when not detected.
  language text check (language in ('hindi', 'roman')),
  channel text not null default 'web_chat' check (channel in ('web_chat')),
  pending_change_id uuid references public.pending_changes(id) on delete set null,
  started_at timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (customer_name is null or length(customer_name) between 1 and 200)
    and (customer_phone is null or length(customer_phone) between 1 and 32)
    and (customer_email is null or length(customer_email) between 3 and 254)
  )
);

create table public.conversation_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_type text not null
    check (sender_type in ('customer', 'nixi', 'system', 'human_agent')),
  content text not null check (length(content) between 1 and 4000),
  message_type text not null default 'text'
    check (message_type in ('text', 'booking_form', 'system_event')),
  channel text not null default 'web_chat',
  -- Set by the browser for customer messages, so a retried request cannot
  -- save the same customer message twice.
  client_message_id text check (client_message_id is null or length(client_message_id) between 8 and 100),
  reply_to_message_id uuid references public.conversation_messages(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default now()
);

create unique index conversation_messages_client_id_idx
  on public.conversation_messages(conversation_id, client_message_id)
  where client_message_id is not null;
create index conversation_messages_conversation_time_idx
  on public.conversation_messages(conversation_id, created_at, id);
create index conversations_clinic_last_idx
  on public.conversations(clinic_id, last_message_at desc)
  where clinic_id is not null;
create index conversations_pending_change_idx
  on public.conversations(pending_change_id)
  where pending_change_id is not null;

-- 2. Row Level Security ------------------------------------------
alter table public.conversations enable row level security;
alter table public.conversation_messages enable row level security;

create policy conversations_read_owner_admin
on public.conversations for select to authenticated
using (private.has_clinic_role(clinic_id, array['owner', 'admin']));

create or replace function private.can_view_conversation(p_conversation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.conversations c
    where c.id = p_conversation_id
      and c.clinic_id is not null
      and private.has_clinic_role(c.clinic_id, array['owner', 'admin'])
  );
$$;

revoke all on function private.can_view_conversation(uuid) from public, anon;
grant execute on function private.can_view_conversation(uuid) to authenticated;

create policy conversation_messages_read_owner_admin
on public.conversation_messages for select to authenticated
using (private.can_view_conversation(conversation_id));

-- Only the trusted server writes. Owners and admins can read, never edit
-- or delete, original messages through this interface.
revoke all on public.conversations, public.conversation_messages
  from public, anon, authenticated;
grant select on public.conversations, public.conversation_messages
  to authenticated;
grant all on public.conversations, public.conversation_messages
  to service_role;

-- 3. Triggers ----------------------------------------------------
-- Every new message moves the conversation's last activity forward.
create function private.touch_conversation() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations
  set last_message_at = greatest(last_message_at, new.created_at),
      updated_at = now()
  where id = new.conversation_id;
  return null;
end $$;

create trigger conversation_messages_touch
after insert on public.conversation_messages
for each row execute function private.touch_conversation();

-- Completed only on real evidence: the linked booking request was accepted.
create function private.complete_conversation_on_accept() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations
  set status = 'completed', updated_at = now()
  where pending_change_id = new.id
    and clinic_id = new.clinic_id
    and status <> 'completed';
  return null;
end $$;

create trigger conversations_complete_on_accept
after update of status on public.pending_changes
for each row when (new.status = 'accepted')
execute function private.complete_conversation_on_accept();

-- 4. Read functions for owners and admins ------------------------

-- Server-side list with search, filters, sorting and pagination.
create or replace function public.admin_list_conversations(
  p_clinic_id uuid,
  p_search text default null,
  p_status text default null,
  p_language text default null,
  p_has_appointment boolean default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_sort text default 'recent',
  p_limit integer default 25,
  p_offset integer default 0
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text;
  v_pattern text;
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_total bigint;
  v_rows jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;
  if p_clinic_id is null
     or not private.has_clinic_role(p_clinic_id, array['owner', 'admin']) then
    raise exception 'Only clinic owners and admins can view conversations';
  end if;
  if p_sort is null or p_sort not in ('recent', 'oldest', 'messages') then
    raise exception 'Invalid sort order';
  end if;
  if p_status is not null
     and p_status not in ('active', 'inactive', 'completed', 'escalated') then
    raise exception 'Invalid conversation status';
  end if;
  if p_language is not null and p_language not in ('hindi', 'roman') then
    raise exception 'Invalid language';
  end if;
  if p_from is not null and p_to is not null and p_to <= p_from then
    raise exception 'The end time must be after the start time';
  end if;

  if v_search is not null then
    v_pattern := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_digits := nullif(regexp_replace(v_search, '\D', '', 'g'), '');
  end if;

  with base as (
    select
      c.id, c.customer_name, c.customer_phone, c.customer_email,
      c.language, c.channel, c.started_at, c.last_message_at,
      case
        when c.status = 'escalated' then 'escalated'
        when c.status = 'completed' then 'completed'
        when c.last_message_at > now() - interval '30 minutes' then 'active'
        else 'inactive'
      end as view_status,
      (select count(*) from public.conversation_messages m
        where m.conversation_id = c.id) as message_count,
      (select m.content from public.conversation_messages m
        where m.conversation_id = c.id
        order by m.created_at desc, m.id desc limit 1) as last_message,
      (select m.sender_type from public.conversation_messages m
        where m.conversation_id = c.id
        order by m.created_at desc, m.id desc limit 1) as last_sender,
      pc.status as request_status,
      pc.appointment_id
    from public.conversations c
    left join public.pending_changes pc
      on pc.id = c.pending_change_id and pc.clinic_id = c.clinic_id
    where c.clinic_id = p_clinic_id
      and (
        v_pattern is null
        or c.customer_name ilike v_pattern
        or c.customer_phone ilike v_pattern
        or c.customer_email ilike v_pattern
        or (v_digits is not null and c.customer_phone like '%' || v_digits || '%')
      )
      and (
        p_status is null
        or (case
              when c.status = 'escalated' then 'escalated'
              when c.status = 'completed' then 'completed'
              when c.last_message_at > now() - interval '30 minutes' then 'active'
              else 'inactive'
            end) = p_status
      )
      and (p_language is null or c.language = p_language)
      and (
        p_has_appointment is null
        or (pc.appointment_id is not null) = p_has_appointment
      )
      and (p_from is null or c.last_message_at >= p_from)
      and (p_to is null or c.last_message_at < p_to)
  )
  select count(*) into v_total from base;

  with base as (
    select
      c.id, c.customer_name, c.customer_phone, c.customer_email,
      c.language, c.channel, c.started_at, c.last_message_at,
      case
        when c.status = 'escalated' then 'escalated'
        when c.status = 'completed' then 'completed'
        when c.last_message_at > now() - interval '30 minutes' then 'active'
        else 'inactive'
      end as view_status,
      (select count(*) from public.conversation_messages m
        where m.conversation_id = c.id) as message_count,
      (select m.content from public.conversation_messages m
        where m.conversation_id = c.id
        order by m.created_at desc, m.id desc limit 1) as last_message,
      (select m.sender_type from public.conversation_messages m
        where m.conversation_id = c.id
        order by m.created_at desc, m.id desc limit 1) as last_sender,
      pc.status as request_status,
      pc.appointment_id
    from public.conversations c
    left join public.pending_changes pc
      on pc.id = c.pending_change_id and pc.clinic_id = c.clinic_id
    where c.clinic_id = p_clinic_id
      and (
        v_pattern is null
        or c.customer_name ilike v_pattern
        or c.customer_phone ilike v_pattern
        or c.customer_email ilike v_pattern
        or (v_digits is not null and c.customer_phone like '%' || v_digits || '%')
      )
      and (
        p_status is null
        or (case
              when c.status = 'escalated' then 'escalated'
              when c.status = 'completed' then 'completed'
              when c.last_message_at > now() - interval '30 minutes' then 'active'
              else 'inactive'
            end) = p_status
      )
      and (p_language is null or c.language = p_language)
      and (
        p_has_appointment is null
        or (pc.appointment_id is not null) = p_has_appointment
      )
      and (p_from is null or c.last_message_at >= p_from)
      and (p_to is null or c.last_message_at < p_to)
  ), page as (
    select * from base
    order by
      case when p_sort = 'recent' then last_message_at end desc,
      case when p_sort = 'oldest' then last_message_at end asc,
      case when p_sort = 'messages' then message_count end desc,
      last_message_at desc,
      id desc
    limit v_limit offset v_offset
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id,
    'customer_name', customer_name,
    'customer_phone', customer_phone,
    'customer_email', customer_email,
    'language', language,
    'channel', channel,
    'status', view_status,
    'started_at', started_at,
    'last_message_at', last_message_at,
    'message_count', message_count,
    'last_message', left(coalesce(last_message, ''), 200),
    'last_sender', last_sender,
    'has_appointment', appointment_id is not null,
    'request_status', request_status,
    'appointment_id', appointment_id
  ) order by
    case when p_sort = 'recent' then last_message_at end desc,
    case when p_sort = 'oldest' then last_message_at end asc,
    case when p_sort = 'messages' then message_count end desc,
    last_message_at desc,
    id desc), '[]'::jsonb)
  into v_rows
  from page;

  return jsonb_build_object('total', v_total, 'conversations', v_rows);
end $$;

revoke all on function
  public.admin_list_conversations(uuid, text, text, text, boolean, timestamptz, timestamptz, text, integer, integer)
  from public, anon, service_role;
grant execute on function
  public.admin_list_conversations(uuid, text, text, text, boolean, timestamptz, timestamptz, text, integer, integer)
  to authenticated;

-- One conversation with details, appointment link and a page of messages.
-- Older messages are loaded by passing the oldest loaded created_at and id.
create or replace function public.admin_get_conversation(
  p_clinic_id uuid,
  p_conversation_id uuid,
  p_limit integer default 50,
  p_before timestamptz default null,
  p_before_id uuid default null
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_conversation jsonb;
  v_messages jsonb;
  v_has_more boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;
  if p_clinic_id is null
     or not private.has_clinic_role(p_clinic_id, array['owner', 'admin']) then
    raise exception 'Only clinic owners and admins can view conversations';
  end if;
  if p_conversation_id is null then
    raise exception 'Conversation not found';
  end if;

  select jsonb_build_object(
    'id', c.id,
    'customer_name', c.customer_name,
    'customer_phone', c.customer_phone,
    'customer_email', c.customer_email,
    'customer_id', a.patient_id,
    'status', case
      when c.status = 'escalated' then 'escalated'
      when c.status = 'completed' then 'completed'
      when c.last_message_at > now() - interval '30 minutes' then 'active'
      else 'inactive'
    end,
    'language', c.language,
    'channel', c.channel,
    'started_at', c.started_at,
    'last_message_at', c.last_message_at,
    'message_count', (select count(*) from public.conversation_messages m
      where m.conversation_id = c.id),
    'request', case when pc.id is null then null else jsonb_build_object(
      'id', pc.id, 'request_type', pc.request_type, 'status', pc.status,
      'patient_name', pc.patient_name, 'patient_phone', pc.patient_phone,
      'patient_email', pc.patient_email, 'proposed_start', pc.proposed_start,
      'created_at', pc.created_at, 'reviewed_at', pc.reviewed_at) end,
    'appointment', case when a.id is null then null else jsonb_build_object(
      'id', a.id, 'starts_at', a.starts_at, 'status', a.status,
      'created_at', a.created_at, 'doctor', d.name, 'service', s.name) end
  )
  into v_conversation
  from public.conversations c
  left join public.pending_changes pc
    on pc.id = c.pending_change_id and pc.clinic_id = c.clinic_id
  left join public.appointments a
    on a.id = pc.appointment_id and a.clinic_id = c.clinic_id
  left join public.doctors d
    on d.id = a.doctor_id and d.clinic_id = c.clinic_id
  left join public.services s
    on s.id = a.service_id and s.clinic_id = c.clinic_id
  where c.id = p_conversation_id and c.clinic_id = p_clinic_id;

  if v_conversation is null then
    raise exception 'Conversation not found';
  end if;

  with page as (
    select m.id, m.sender_type, m.content, m.message_type, m.channel,
      m.metadata, m.reply_to_message_id, m.created_at
    from public.conversation_messages m
    where m.conversation_id = p_conversation_id
      and (
        p_before is null
        or (m.created_at, m.id) < (
          p_before,
          coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)
        )
      )
    order by m.created_at desc, m.id desc
    limit v_limit + 1
  ), numbered as (
    select *, row_number() over (order by created_at desc, id desc) as rn
    from page
  )
  select
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'sender_type', sender_type, 'content', content,
        'message_type', message_type, 'channel', channel,
        'metadata', metadata, 'reply_to_message_id', reply_to_message_id,
        'created_at', created_at) order by created_at asc, id asc)
      from numbered where rn <= v_limit
    ), '[]'::jsonb),
    (select count(*) > v_limit from page)
  into v_messages, v_has_more;

  return jsonb_build_object(
    'conversation', v_conversation,
    'messages', v_messages,
    'has_more', v_has_more
  );
end $$;

revoke all on function public.admin_get_conversation(uuid, uuid, integer, timestamptz, uuid)
  from public, anon, service_role;
grant execute on function public.admin_get_conversation(uuid, uuid, integer, timestamptz, uuid)
  to authenticated;

-- Short list for Nixi's admin assistant: summaries and links only, never
-- full transcripts. Contact details are masked by the server before the AI sees them.
create or replace function public.admin_find_conversations(
  p_clinic_id uuid,
  p_search text default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_has_appointment boolean default null,
  p_limit integer default 10
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_pattern text;
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 20);
  v_rows jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;
  if p_clinic_id is null
     or not private.has_clinic_role(p_clinic_id, array['owner', 'admin']) then
    raise exception 'Only clinic owners and admins can view conversations';
  end if;
  if p_from is not null and p_to is not null and p_to <= p_from then
    raise exception 'The end time must be after the start time';
  end if;
  if v_search is not null then
    v_pattern := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id,
    'customer_name', t.customer_name,
    'customer_phone', t.customer_phone,
    'customer_email', t.customer_email,
    'status', t.view_status,
    'language', t.language,
    'started_at', t.started_at,
    'last_message_at', t.last_message_at,
    'message_count', t.message_count,
    'last_message', left(coalesce(t.last_message, ''), 160),
    'has_appointment', t.appointment_id is not null,
    'appointment_status', t.appointment_status
  ) order by t.last_message_at desc, t.id desc), '[]'::jsonb)
  into v_rows
  from (
    select c.id, c.customer_name, c.customer_phone, c.customer_email,
      c.language, c.started_at, c.last_message_at,
      case
        when c.status = 'escalated' then 'escalated'
        when c.status = 'completed' then 'completed'
        when c.last_message_at > now() - interval '30 minutes' then 'active'
        else 'inactive'
      end as view_status,
      (select count(*) from public.conversation_messages m
        where m.conversation_id = c.id) as message_count,
      (select m.content from public.conversation_messages m
        where m.conversation_id = c.id
        order by m.created_at desc, m.id desc limit 1) as last_message,
      pc.appointment_id,
      a.status as appointment_status
    from public.conversations c
    left join public.pending_changes pc
      on pc.id = c.pending_change_id and pc.clinic_id = c.clinic_id
    left join public.appointments a
      on a.id = pc.appointment_id and a.clinic_id = c.clinic_id
    where c.clinic_id = p_clinic_id
      and (v_pattern is null
           or c.customer_name ilike v_pattern
           or c.customer_phone ilike v_pattern
           or c.customer_email ilike v_pattern
           or (select m.content from public.conversation_messages m
               where m.conversation_id = c.id and m.sender_type = 'customer'
                 and m.content ilike v_pattern limit 1) is not null)
      and (p_from is null or c.last_message_at >= p_from)
      and (p_to is null or c.last_message_at < p_to)
      and (p_has_appointment is null
           or (pc.appointment_id is not null) = p_has_appointment)
    order by c.last_message_at desc, c.id desc
    limit v_limit
  ) t;

  return v_rows;
end $$;

revoke all on function
  public.admin_find_conversations(uuid, text, timestamptz, timestamptz, boolean, integer)
  from public, anon, service_role;
grant execute on function
  public.admin_find_conversations(uuid, text, timestamptz, timestamptz, boolean, integer)
  to authenticated;

-- 5. Grants for trigger functions --------------------------------
revoke all on function private.touch_conversation(),
  private.complete_conversation_on_accept()
  from public, anon, authenticated, service_role;

commit;

-- 6. Realtime ------------------------------------------------------
-- Owners and admins subscribe to live changes; RLS still filters the rows.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'conversations'
  ) then
    alter publication supabase_realtime add table public.conversations;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'conversation_messages'
  ) then
    alter publication supabase_realtime add table public.conversation_messages;
  end if;
exception when others then
  raise notice 'Realtime tables not added: %', sqlerrm;
end $$;
