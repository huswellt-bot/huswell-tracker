-- Attendance, salary and the HR account.
--
-- Sales & Pricing Officers time in and out with a small photo. HR and the
-- General Manager see every record, correct times, approve requests and mark
-- salaries as paid. Pay is calculated here only, so every screen, the Excel
-- file and the paid amount agree.
--
-- Work day: Monday to Friday, 8:00 AM to 5:00 PM in Manila, with an unpaid
-- 12:00 to 1:00 PM lunch. Everything after 5:00 PM and on weekends is overtime
-- and is paid only up to the approved minutes that were really worked.

alter type public.member_role add value if not exists 'hr';

begin;

-- Used by the Overtime request type below.
alter table public.employee_requests add column if not exists overtime_minutes integer;

-- Pay settings. A change applies from its date, so past pay stays the same.
create table if not exists public.attendance_settings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  effective_from date not null,
  hourly_rate numeric(10,2) not null check (hourly_rate > 0),
  overtime_hourly_rate numeric(10,2) not null check (overtime_hourly_rate > 0),
  grace_minutes integer not null default 0 check (grace_minutes between 0 and 120),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, effective_from)
);

create table if not exists public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete restrict,
  work_date date not null,
  time_in timestamptz not null,
  time_out timestamptz,
  time_in_photo_path text,
  time_out_photo_path text,
  is_manual boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id, work_date),
  check (time_out is null or time_out > time_in)
);
create index if not exists attendance_records_org_date_idx
  on public.attendance_records (organization_id, work_date);

-- What HR or the GM changed. The earlier times stay here.
create table if not exists public.attendance_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  record_id uuid not null references public.attendance_records(id) on delete cascade,
  old_time_in timestamptz,
  old_time_out timestamptz,
  new_time_in timestamptz not null,
  new_time_out timestamptz,
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  changed_by uuid references auth.users(id) on delete set null,
  changed_by_name text not null,
  created_at timestamptz not null default now()
);
create index if not exists attendance_changes_record_idx
  on public.attendance_changes (record_id, created_at);

-- A paid salary keeps its amounts. While it is not reopened, its days are locked.
create table if not exists public.attendance_salary_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete restrict,
  period_start date not null,
  period_end date not null,
  regular_minutes integer not null,
  overtime_minutes integer not null,
  regular_pay numeric(12,2) not null,
  overtime_pay numeric(12,2) not null,
  total_pay numeric(12,2) not null,
  paid_on date not null,
  paid_by uuid references auth.users(id) on delete set null,
  paid_by_name text not null,
  created_at timestamptz not null default now(),
  reopened_at timestamptz,
  reopened_by uuid references auth.users(id) on delete set null,
  reopen_reason text,
  check (period_end >= period_start),
  check ((reopened_at is null) = (reopen_reason is null))
);
create unique index if not exists attendance_salary_payments_active_idx
  on public.attendance_salary_payments (organization_id, user_id, period_start)
  where reopened_at is null;

-- Attendance starts today with the agreed rates and no grace period.
insert into public.attendance_settings (organization_id, effective_from, hourly_rate, overtime_hourly_rate, grace_minutes)
select id, (now() at time zone 'Asia/Manila')::date, 90, 90, 0
from public.organizations
on conflict (organization_id, effective_from) do nothing;

create or replace function private.attendance_can_manage(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  select private.has_text_role(p_organization_id, array['owner', 'admin', 'hr']);
$$;

/* One person at a time per officer. Pay settings take the wider lock. */
create or replace function private.attendance_lock(p_organization_id uuid, p_user_id uuid)
returns void
language sql
security definer
set search_path to 'public', 'private'
as $$
  select pg_advisory_xact_lock_shared(hashtextextended('attendance:' || p_organization_id, 0));
  select pg_advisory_xact_lock(hashtextextended('attendance:' || p_organization_id || ':' || p_user_id, 0));
$$;

create or replace function private.attendance_is_paid(p_organization_id uuid, p_user_id uuid, p_date date)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  select exists (
    select 1 from public.attendance_salary_payments payment
    where payment.organization_id = p_organization_id
      and payment.user_id = p_user_id
      and payment.reopened_at is null
      and p_date between payment.period_start and payment.period_end
  );
$$;

create or replace function private.attendance_person_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  select coalesce(
    (select nullif(btrim(profile.full_name), '') from public.profiles profile where profile.id = p_user_id),
    'Unknown user'
  );
$$;

/* Whole minutes that two spans share. */
create or replace function private.attendance_overlap(p_from timestamp, p_to timestamp, p_start timestamp, p_end timestamp)
returns integer
language sql
immutable
set search_path to 'public', 'private'
as $$
  select greatest(0, floor(extract(epoch from least(p_to, p_end) - greatest(p_from, p_start)) / 60))::integer;
$$;

/* The pay rules, for one day. */
create or replace function private.attendance_pay(
  p_date date,
  p_time_in timestamptz,
  p_time_out timestamptz,
  p_approved_overtime integer,
  p_hourly_rate numeric,
  p_overtime_hourly_rate numeric,
  p_grace_minutes integer
)
returns table (
  regular_minutes integer,
  overtime_minutes integer,
  late_minutes integer,
  regular_pay numeric,
  overtime_pay numeric
)
language plpgsql
immutable
set search_path to 'public', 'private'
as $$
declare
  v_in timestamp := date_trunc('minute', p_time_in at time zone 'Asia/Manila');
  v_out timestamp := date_trunc('minute', p_time_out at time zone 'Asia/Manila');
  v_start timestamp := p_date + time '08:00';
  v_lunch timestamp := p_date + time '12:00';
  v_back timestamp := p_date + time '13:00';
  v_end timestamp := p_date + time '17:00';
  v_weekend boolean := extract(isodow from p_date) > 5;
  v_worked_overtime integer := 0;
begin
  regular_minutes := 0;
  overtime_minutes := 0;
  late_minutes := 0;
  if v_in is not null and not v_weekend then
    if v_in > v_start and v_in <= v_start + make_interval(mins => coalesce(p_grace_minutes, 0)) then
      v_in := v_start;
    end if;
    late_minutes := private.attendance_overlap(v_start, v_in, v_start, v_lunch)
      + private.attendance_overlap(v_start, v_in, v_back, v_end);
  end if;
  if v_in is not null and v_out is not null then
    if v_weekend then
      v_worked_overtime := private.attendance_overlap(v_in, v_out, v_in, v_out)
        - private.attendance_overlap(v_in, v_out, v_lunch, v_back);
    else
      regular_minutes := private.attendance_overlap(v_in, v_out, v_start, v_lunch)
        + private.attendance_overlap(v_in, v_out, v_back, v_end);
      v_worked_overtime := private.attendance_overlap(v_in, v_out, v_end, v_out);
    end if;
    overtime_minutes := least(v_worked_overtime, greatest(coalesce(p_approved_overtime, 0), 0));
  end if;
  regular_pay := round(regular_minutes * p_hourly_rate / 60, 2);
  overtime_pay := round(overtime_minutes * p_overtime_hourly_rate / 60, 2);
  return next;
end;
$$;

/* Every officer and day in a range. The callers below check who may see it. */
create or replace function private.attendance_day_rows(
  p_organization_id uuid,
  p_user_id uuid,
  p_start date,
  p_end date
)
returns table (
  user_id uuid,
  full_name text,
  work_date date,
  record_id uuid,
  time_in timestamptz,
  time_out timestamptz,
  time_in_photo_path text,
  time_out_photo_path text,
  is_manual boolean,
  day_status text,
  requests jsonb,
  late_minutes integer,
  regular_minutes integer,
  overtime_minutes integer,
  regular_pay numeric,
  overtime_pay numeric,
  is_paid boolean
)
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  with clock as (
    select (now() at time zone 'Asia/Manila') as local_now
  ), started as (
    select min(setting.effective_from) as first_day
    from public.attendance_settings setting
    where setting.organization_id = p_organization_id
  ), people as (
    select member.user_id, (member.created_at at time zone 'Asia/Manila')::date as joined_on
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.role::text = 'sales_pricing_officer'
      and (p_user_id is null or member.user_id = p_user_id)
    union
    -- Someone who is no longer an officer keeps their past records.
    select record.user_id, min(record.work_date)
    from public.attendance_records record
    where record.organization_id = p_organization_id
      and record.work_date between p_start and p_end
      and (p_user_id is null or record.user_id = p_user_id)
      and not exists (
        select 1 from public.organization_members member
        where member.organization_id = p_organization_id
          and member.user_id = record.user_id
          and member.role::text = 'sales_pricing_officer'
      )
    group by record.user_id
  )
  select
    people.user_id,
    private.attendance_person_name(people.user_id),
    day.work_date,
    record.id,
    record.time_in,
    record.time_out,
    record.time_in_photo_path,
    record.time_out_photo_path,
    coalesce(record.is_manual, false),
    case
      when record.id is not null and record.time_out is null and day.work_date = clock.local_now::date then 'working'
      when record.id is not null and record.time_out is null then 'incomplete'
      when record.id is not null and pay.late_minutes > 0 then 'late'
      when record.id is not null then 'present'
      when request.day_off_type is not null then request.day_off_type
      when extract(isodow from day.work_date) > 5 then 'day_off'
      when day.work_date > clock.local_now::date then 'upcoming'
      when day.work_date < greatest(people.joined_on, started.first_day) then 'not_started'
      when day.work_date = clock.local_now::date and clock.local_now::time < time '17:00' then 'not_in'
      else 'absent'
    end,
    request.items,
    pay.late_minutes,
    pay.regular_minutes,
    pay.overtime_minutes,
    pay.regular_pay,
    pay.overtime_pay,
    private.attendance_is_paid(p_organization_id, people.user_id, day.work_date)
  from people
  cross join clock
  cross join started
  cross join lateral (
    select series::date as work_date from generate_series(p_start::timestamp, p_end::timestamp, interval '1 day') series
  ) day
  left join public.attendance_records record
    on record.organization_id = p_organization_id
   and record.user_id = people.user_id
   and record.work_date = day.work_date
  left join lateral (
    select setting.hourly_rate, setting.overtime_hourly_rate, setting.grace_minutes
    from public.attendance_settings setting
    where setting.organization_id = p_organization_id
    -- The newest setting that had started; before the first one, the first one.
    order by (setting.effective_from <= day.work_date) desc,
      case when setting.effective_from <= day.work_date then setting.effective_from end desc,
      setting.effective_from
    limit 1
  ) setting on true
  cross join lateral (
    select
      coalesce(jsonb_agg(jsonb_build_object(
        'id', letter.id, 'request_no', letter.request_no, 'type', letter.request_type,
        'leave_type', letter.leave_type, 'status', letter.status, 'overtime_minutes', letter.overtime_minutes
      ) order by letter.created_at), '[]'::jsonb) as items,
      coalesce(sum(letter.overtime_minutes) filter (where letter.status = 'approved' and letter.request_type = 'overtime'), 0)::integer as overtime,
      (array_agg(case letter.request_type when 'leave_of_absence' then 'leave' else letter.request_type end order by letter.created_at)
        filter (where letter.status = 'approved' and letter.request_type in ('leave_of_absence', 'absence', 'holiday')))[1] as day_off_type
    from public.employee_requests letter
    where letter.organization_id = p_organization_id
      and letter.requested_by = people.user_id
      and letter.status in ('approved', 'pending')
      and day.work_date between letter.start_date and letter.end_date
  ) request
  cross join lateral private.attendance_pay(
    day.work_date, record.time_in, record.time_out, request.overtime,
    coalesce(setting.hourly_rate, 90), coalesce(setting.overtime_hourly_rate, 90), coalesce(setting.grace_minutes, 0)
  ) pay;
$$;

/* 1 to 15, or 16 to the end of the month. */
create or replace function private.attendance_period_end(p_period_start date)
returns date
language plpgsql
immutable
set search_path to 'public', 'private'
as $$
begin
  if extract(day from p_period_start) = 1 then
    return p_period_start + 14;
  elsif extract(day from p_period_start) = 16 then
    return (date_trunc('month', p_period_start::timestamp) + interval '1 month - 1 day')::date;
  end if;
  raise exception 'A pay period starts on the 1st or the 16th';
end;
$$;

/* Officers always get their own rows. HR and the GM may ask for anyone. */
create or replace function private.attendance_scope(p_organization_id uuid, p_user_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $$
begin
  if private.attendance_can_manage(p_organization_id) then
    return p_user_id;
  end if;
  if private.has_text_role(p_organization_id, array['sales_pricing_officer'])
     and (p_user_id is null or p_user_id = (select auth.uid())) then
    return (select auth.uid());
  end if;
  raise exception 'You don''t have permission to see this attendance';
end;
$$;

create or replace function public.attendance_days(
  p_organization_id uuid,
  p_start date,
  p_end date,
  p_user_id uuid default null
)
returns table (
  user_id uuid,
  full_name text,
  work_date date,
  record_id uuid,
  time_in timestamptz,
  time_out timestamptz,
  time_in_photo_path text,
  time_out_photo_path text,
  is_manual boolean,
  day_status text,
  requests jsonb,
  late_minutes integer,
  regular_minutes integer,
  overtime_minutes integer,
  regular_pay numeric,
  overtime_pay numeric,
  is_paid boolean
)
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $$
#variable_conflict use_column
declare
  v_user uuid := private.attendance_scope(p_organization_id, p_user_id);
begin
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 31 then
    raise exception 'Choose a period of up to one month';
  end if;
  return query
    select * from private.attendance_day_rows(p_organization_id, v_user, p_start, p_end) day_row
    order by day_row.work_date, day_row.full_name, day_row.user_id;
end;
$$;

create or replace function public.attendance_salary(
  p_organization_id uuid,
  p_period_start date,
  p_user_id uuid default null
)
returns table (
  user_id uuid,
  full_name text,
  period_end date,
  days_worked integer,
  incomplete_days integer,
  late_minutes integer,
  regular_minutes integer,
  overtime_minutes integer,
  regular_pay numeric,
  overtime_pay numeric,
  total_pay numeric,
  payment_id uuid,
  paid_on date,
  paid_by_name text
)
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $$
#variable_conflict use_column
declare
  v_user uuid := private.attendance_scope(p_organization_id, p_user_id);
  v_end date := private.attendance_period_end(p_period_start);
begin
  return query
    select
      total.user_id, total.full_name, v_end, total.days_worked, total.incomplete_days, total.late_minutes,
      coalesce(payment.regular_minutes, total.regular_minutes),
      coalesce(payment.overtime_minutes, total.overtime_minutes),
      coalesce(payment.regular_pay, total.regular_pay),
      coalesce(payment.overtime_pay, total.overtime_pay),
      coalesce(payment.total_pay, total.regular_pay + total.overtime_pay),
      payment.id, payment.paid_on, payment.paid_by_name
    from (
      select
        day_row.user_id, day_row.full_name,
        count(day_row.record_id)::integer as days_worked,
        count(*) filter (where day_row.day_status = 'incomplete')::integer as incomplete_days,
        sum(day_row.late_minutes)::integer as late_minutes,
        sum(day_row.regular_minutes)::integer as regular_minutes,
        sum(day_row.overtime_minutes)::integer as overtime_minutes,
        sum(day_row.regular_pay) as regular_pay,
        sum(day_row.overtime_pay) as overtime_pay
      from private.attendance_day_rows(p_organization_id, v_user, p_period_start, v_end) day_row
      group by day_row.user_id, day_row.full_name
    ) total
    left join public.attendance_salary_payments payment
      on payment.organization_id = p_organization_id
     and payment.user_id = total.user_id
     and payment.period_start = p_period_start
     and payment.reopened_at is null
    order by total.full_name, total.user_id;
end;
$$;

/* What the circle in the top bar shows. */
create or replace function public.attendance_today(p_organization_id uuid)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'private'
as $$
  select jsonb_build_object(
    'now', now(),
    'work_date', (now() at time zone 'Asia/Manila')::date,
    'time_in', record.time_in,
    'time_out', record.time_out
  )
  from (select 1) one
  left join public.attendance_records record
    on record.organization_id = p_organization_id
   and record.user_id = (select auth.uid())
   and record.work_date = (now() at time zone 'Asia/Manila')::date
  where private.has_text_role(p_organization_id, array['sales_pricing_officer']);
$$;

/* Records the time of this call. The time on the phone or computer is never used. */
create or replace function public.attendance_clock(
  p_organization_id uuid,
  p_action text,
  p_photo_path text
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz;
  v_date date;
  v_record public.attendance_records%rowtype;
begin
  if not private.has_text_role(p_organization_id, array['sales_pricing_officer']) then
    raise exception 'Only a Sales & Pricing Officer can time in';
  end if;
  if p_action is null or p_action not in ('in', 'out') then
    raise exception 'Choose Time In or Time Out';
  end if;
  perform private.attendance_lock(p_organization_id, v_user);
  v_now := clock_timestamp();
  v_date := (v_now at time zone 'Asia/Manila')::date;

  if p_photo_path is null
     or split_part(p_photo_path, '/', 1) <> p_organization_id::text
     or split_part(p_photo_path, '/', 2) <> v_user::text
     or not exists (
       select 1 from storage.objects object
       where object.bucket_id = 'attendance-photos'
         and object.name = p_photo_path
         and object.created_at > v_now - interval '10 minutes'
     )
     or exists (
       select 1 from public.attendance_records used
       where p_photo_path in (used.time_in_photo_path, used.time_out_photo_path)
     ) then
    raise exception 'Take a new photo first';
  end if;
  if private.attendance_is_paid(p_organization_id, v_user, v_date) then
    raise exception 'This pay period is already paid. Please contact HR';
  end if;

  select * into v_record
  from public.attendance_records record
  where record.organization_id = p_organization_id
    and record.user_id = v_user
    and record.work_date = v_date
  for update;

  if p_action = 'in' then
    if v_record.id is not null then
      raise exception 'You already timed in today';
    end if;
    insert into public.attendance_records (organization_id, user_id, work_date, time_in, time_in_photo_path)
    values (p_organization_id, v_user, v_date, v_now, p_photo_path);
  else
    if v_record.id is null then
      raise exception 'Time in first before you time out';
    end if;
    if v_record.time_out is not null then
      raise exception 'You already timed out today';
    end if;
    if v_record.time_in >= v_now then
      raise exception 'Your Time In is later than now. Please contact HR';
    end if;
    update public.attendance_records
    set time_out = v_now, time_out_photo_path = p_photo_path, updated_at = now()
    where id = v_record.id;
  end if;
  return public.attendance_today(p_organization_id);
end;
$$;

/* HR or the GM enters or corrects a day, for example after a forgotten Time Out. */
create or replace function public.attendance_set_time(
  p_organization_id uuid,
  p_user_id uuid,
  p_work_date date,
  p_time_in time,
  p_time_out time,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
declare
  v_record public.attendance_records%rowtype;
  v_in timestamptz;
  v_out timestamptz;
  v_id uuid;
begin
  if not private.attendance_can_manage(p_organization_id) then
    raise exception 'Only HR or the General Manager can set attendance times';
  end if;
  if p_work_date is null or p_time_in is null then
    raise exception 'Enter the date and Time In';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null or length(btrim(p_reason)) > 1000 then
    raise exception 'Enter a reason of up to 1000 characters';
  end if;
  perform private.attendance_lock(p_organization_id, p_user_id);

  select * into v_record
  from public.attendance_records record
  where record.organization_id = p_organization_id
    and record.user_id = p_user_id
    and record.work_date = p_work_date
  for update;
  if v_record.id is null and not exists (
    select 1 from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = p_user_id
      and member.role::text = 'sales_pricing_officer'
  ) then
    raise exception 'Choose a Sales & Pricing Officer';
  end if;
  if private.attendance_is_paid(p_organization_id, p_user_id, p_work_date) then
    raise exception 'This pay period is already paid. Reopen the salary before changing it';
  end if;

  v_in := (p_work_date + p_time_in) at time zone 'Asia/Manila';
  v_out := (p_work_date + p_time_out) at time zone 'Asia/Manila';
  -- A time that was not changed keeps its exact seconds.
  if date_trunc('minute', v_record.time_in) = v_in then v_in := v_record.time_in; end if;
  if date_trunc('minute', v_record.time_out) = v_out then v_out := v_record.time_out; end if;
  if v_in > now() or v_out > now() then
    raise exception 'The time cannot be in the future';
  end if;
  if v_out <= v_in then
    raise exception 'Time Out must be later than Time In';
  end if;
  if v_record.id is not null and v_record.time_in = v_in and v_record.time_out is not distinct from v_out then
    raise exception 'Change the Time In or Time Out first';
  end if;

  if v_record.id is null then
    insert into public.attendance_records (organization_id, user_id, work_date, time_in, time_out, is_manual)
    values (p_organization_id, p_user_id, p_work_date, v_in, v_out, true)
    returning id into v_id;
  else
    v_id := v_record.id;
    update public.attendance_records
    set time_in = v_in, time_out = v_out, is_manual = true, updated_at = now()
    where id = v_id;
  end if;
  insert into public.attendance_changes (
    organization_id, record_id, old_time_in, old_time_out, new_time_in, new_time_out,
    reason, changed_by, changed_by_name
  ) values (
    p_organization_id, v_id, v_record.time_in, v_record.time_out, v_in, v_out,
    btrim(p_reason), (select auth.uid()), private.attendance_person_name((select auth.uid()))
  );
  return v_id;
end;
$$;

create or replace function public.attendance_mark_paid(
  p_organization_id uuid,
  p_user_id uuid,
  p_period_start date,
  p_paid_on date,
  p_expected_total numeric
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
declare
  v_today date := (now() at time zone 'Asia/Manila')::date;
  v_end date := private.attendance_period_end(p_period_start);
  v_total record;
  v_last_day text;
  v_id uuid;
begin
  if not private.attendance_can_manage(p_organization_id) then
    raise exception 'Only HR or the General Manager can mark a salary as paid';
  end if;
  if p_paid_on is null or p_paid_on > v_today or p_paid_on < p_period_start then
    raise exception 'Choose the date the salary was given, up to today';
  end if;
  if v_today < v_end then
    raise exception 'This pay period is not finished yet';
  end if;
  perform private.attendance_lock(p_organization_id, p_user_id);
  if private.attendance_is_paid(p_organization_id, p_user_id, p_period_start) then
    raise exception 'This salary is already marked as paid';
  end if;
  -- On payday itself the last day must be finished, because paying locks it.
  if v_today = v_end then
    select day_row.day_status into v_last_day
    from private.attendance_day_rows(p_organization_id, p_user_id, v_end, v_end) day_row;
    if v_last_day in ('working', 'not_in') then
      raise exception 'Wait until this officer has timed out today';
    end if;
  end if;

  select sum(day_row.regular_minutes)::integer as regular_minutes,
         sum(day_row.overtime_minutes)::integer as overtime_minutes,
         sum(day_row.regular_pay) as regular_pay,
         sum(day_row.overtime_pay) as overtime_pay
  into v_total
  from private.attendance_day_rows(p_organization_id, p_user_id, p_period_start, v_end) day_row;
  if v_total.regular_pay is null then
    raise exception 'Choose a Sales & Pricing Officer';
  end if;
  if v_total.regular_pay + v_total.overtime_pay = 0 then
    raise exception 'There is no salary to pay for this period';
  end if;
  if p_expected_total is distinct from v_total.regular_pay + v_total.overtime_pay then
    raise exception 'This salary changed while you were viewing it. Please check the new total';
  end if;

  insert into public.attendance_salary_payments (
    organization_id, user_id, period_start, period_end, regular_minutes, overtime_minutes,
    regular_pay, overtime_pay, total_pay, paid_on, paid_by, paid_by_name
  ) values (
    p_organization_id, p_user_id, p_period_start, v_end, v_total.regular_minutes, v_total.overtime_minutes,
    v_total.regular_pay, v_total.overtime_pay, v_total.regular_pay + v_total.overtime_pay, p_paid_on,
    (select auth.uid()), private.attendance_person_name((select auth.uid()))
  ) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.attendance_reopen_salary(p_payment_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
declare
  v_payment public.attendance_salary_payments%rowtype;
begin
  select * into v_payment from public.attendance_salary_payments where id = p_payment_id;
  if v_payment.id is null or not private.attendance_can_manage(v_payment.organization_id) then
    raise exception 'Only HR or the General Manager can reopen a salary';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null or length(btrim(p_reason)) > 1000 then
    raise exception 'Enter a reason of up to 1000 characters';
  end if;
  perform private.attendance_lock(v_payment.organization_id, v_payment.user_id);
  update public.attendance_salary_payments
  set reopened_at = now(), reopened_by = (select auth.uid()), reopen_reason = btrim(p_reason)
  where id = p_payment_id and reopened_at is null;
  if not found then
    raise exception 'This salary is already reopened';
  end if;
end;
$$;

create or replace function public.attendance_save_settings(
  p_organization_id uuid,
  p_effective_from date,
  p_hourly_rate numeric,
  p_overtime_hourly_rate numeric,
  p_grace_minutes integer
)
returns void
language plpgsql
security definer
set search_path to 'public', 'private'
as $$
declare
  v_paid_until date;
begin
  if not private.attendance_can_manage(p_organization_id) then
    raise exception 'Only HR or the General Manager can change pay settings';
  end if;
  if p_effective_from is null then
    raise exception 'Choose the date the new settings start';
  end if;
  if p_hourly_rate is null or p_hourly_rate not between 1 and 100000
     or p_overtime_hourly_rate is null or p_overtime_hourly_rate not between 1 and 100000 then
    raise exception 'Enter hourly rates between 1 and 100,000';
  end if;
  if p_grace_minutes is null or p_grace_minutes not between 0 and 120 then
    raise exception 'Enter a grace period between 0 and 120 minutes';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('attendance:' || p_organization_id, 0));
  select max(payment.period_end) into v_paid_until
  from public.attendance_salary_payments payment
  where payment.organization_id = p_organization_id and payment.reopened_at is null;
  if p_effective_from <= v_paid_until then
    raise exception 'Salaries up to % are already paid. Choose a later date', to_char(v_paid_until, 'FMMonth FMDD, YYYY');
  end if;
  insert into public.attendance_settings (
    organization_id, effective_from, hourly_rate, overtime_hourly_rate, grace_minutes, created_by
  ) values (
    p_organization_id, p_effective_from, round(p_hourly_rate, 2), round(p_overtime_hourly_rate, 2), p_grace_minutes, (select auth.uid())
  )
  on conflict (organization_id, effective_from) do update
  set hourly_rate = excluded.hourly_rate,
      overtime_hourly_rate = excluded.overtime_hourly_rate,
      grace_minutes = excluded.grace_minutes,
      created_by = excluded.created_by,
      created_at = now();
end;
$$;

-- Reading. Nobody writes to these tables directly.
alter table public.attendance_settings enable row level security;
alter table public.attendance_records enable row level security;
alter table public.attendance_changes enable row level security;
alter table public.attendance_salary_payments enable row level security;
revoke all on public.attendance_settings, public.attendance_records, public.attendance_changes, public.attendance_salary_payments
  from public, anon, authenticated;
grant select on public.attendance_settings, public.attendance_records, public.attendance_changes, public.attendance_salary_payments
  to authenticated;

drop policy if exists "attendance settings: officers and managers read" on public.attendance_settings;
create policy "attendance settings: officers and managers read"
on public.attendance_settings for select to authenticated
using ((select private.has_text_role(organization_id, array['owner', 'admin', 'hr', 'sales_pricing_officer'])));

drop policy if exists "attendance records: own or managers read" on public.attendance_records;
create policy "attendance records: own or managers read"
on public.attendance_records for select to authenticated
using (user_id = (select auth.uid()) or (select private.attendance_can_manage(organization_id)));

drop policy if exists "attendance changes: own or managers read" on public.attendance_changes;
create policy "attendance changes: own or managers read"
on public.attendance_changes for select to authenticated
using (
  (select private.attendance_can_manage(organization_id))
  or exists (
    select 1 from public.attendance_records record
    where record.id = record_id and record.user_id = (select auth.uid())
  )
);

drop policy if exists "attendance salaries: own or managers read" on public.attendance_salary_payments;
create policy "attendance salaries: own or managers read"
on public.attendance_salary_payments for select to authenticated
using (user_id = (select auth.uid()) or (select private.attendance_can_manage(organization_id)));

revoke all on function private.attendance_can_manage(uuid) from public, anon, authenticated;
grant execute on function private.attendance_can_manage(uuid) to authenticated;
revoke all on function
  private.attendance_lock(uuid, uuid),
  private.attendance_is_paid(uuid, uuid, date),
  private.attendance_person_name(uuid),
  private.attendance_overlap(timestamp, timestamp, timestamp, timestamp),
  private.attendance_pay(date, timestamptz, timestamptz, integer, numeric, numeric, integer),
  private.attendance_day_rows(uuid, uuid, date, date),
  private.attendance_period_end(date),
  private.attendance_scope(uuid, uuid)
  from public, anon, authenticated;
revoke all on function
  public.attendance_days(uuid, date, date, uuid),
  public.attendance_salary(uuid, date, uuid),
  public.attendance_today(uuid),
  public.attendance_clock(uuid, text, text),
  public.attendance_set_time(uuid, uuid, date, time, time, text),
  public.attendance_mark_paid(uuid, uuid, date, date, numeric),
  public.attendance_reopen_salary(uuid, text),
  public.attendance_save_settings(uuid, date, numeric, numeric, integer)
  from public, anon, authenticated;
grant execute on function
  public.attendance_days(uuid, date, date, uuid),
  public.attendance_salary(uuid, date, uuid),
  public.attendance_today(uuid),
  public.attendance_clock(uuid, text, text),
  public.attendance_set_time(uuid, uuid, date, time, time, text),
  public.attendance_mark_paid(uuid, uuid, date, date, numeric),
  public.attendance_reopen_salary(uuid, text),
  public.attendance_save_settings(uuid, date, numeric, numeric, integer)
  to authenticated;

-- Photos: private, at most 50 KB, and kept for good once a record uses them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('attendance-photos', 'attendance-photos', false, 51200, array['image/jpeg']::text[])
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

/* Paths are organization/officer/photo.jpg. */
create or replace function private.attendance_photo_access(p_name text, p_action text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public', 'private'
as $$
declare
  v_organization uuid;
  v_own boolean;
begin
  if p_name !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' then
    return false;
  end if;
  v_organization := split_part(p_name, '/', 1)::uuid;
  v_own := split_part(p_name, '/', 2) = (select auth.uid())::text;
  if p_action = 'read' then
    return v_own or private.attendance_can_manage(v_organization);
  end if;
  if not v_own or not private.has_text_role(v_organization, array['sales_pricing_officer']) then
    return false;
  end if;
  return p_action = 'upload' or not exists (
    select 1 from public.attendance_records record
    where p_name in (record.time_in_photo_path, record.time_out_photo_path)
  );
end;
$$;
revoke all on function private.attendance_photo_access(text, text) from public, anon, authenticated;
grant execute on function private.attendance_photo_access(text, text) to authenticated;

drop policy if exists "attendance photos: own or managers read" on storage.objects;
create policy "attendance photos: own or managers read"
on storage.objects for select to authenticated
using (bucket_id = 'attendance-photos' and private.attendance_photo_access(name, 'read'));

drop policy if exists "attendance photos: officer upload" on storage.objects;
create policy "attendance photos: officer upload"
on storage.objects for insert to authenticated
with check (bucket_id = 'attendance-photos' and private.attendance_photo_access(name, 'upload'));

drop policy if exists "attendance photos: remove unused" on storage.objects;
create policy "attendance photos: remove unused"
on storage.objects for delete to authenticated
using (bucket_id = 'attendance-photos' and private.attendance_photo_access(name, 'remove'));

-- Letter Requests: Absence, Holiday and Overtime, and HR as a reviewer.
alter table public.employee_requests
  drop constraint if exists employee_requests_request_type_check,
  drop constraint if exists employee_requests_check1,
  drop constraint if exists employee_requests_details_check;
alter table public.employee_requests
  add constraint employee_requests_request_type_check
    check (request_type in ('work_from_home', 'leave_of_absence', 'absence', 'holiday', 'overtime')),
  add constraint employee_requests_details_check check (
    (request_type = 'work_from_home') = (nullif(btrim(work_plan), '') is not null)
    and (request_type = 'leave_of_absence') = (leave_type is not null)
    and (leave_type is null or leave_type in ('vacation', 'sick', 'personal', 'other'))
    and (request_type = 'overtime') = (overtime_minutes is not null)
    and (overtime_minutes is null or (overtime_minutes between 1 and 960 and start_date = end_date))
  );

drop function if exists public.save_employee_request(uuid, text, date, date, text, text, text, text, text, text, bigint);
create or replace function public.save_employee_request(
  p_request_id uuid,
  p_request_type text,
  p_start_date date,
  p_end_date date,
  p_reason text,
  p_work_plan text default null,
  p_leave_type text default null,
  p_attachment_storage_path text default null,
  p_attachment_file_name text default null,
  p_attachment_mime_type text default null,
  p_attachment_file_size bigint default null,
  p_overtime_minutes integer default null
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_organization_id uuid;
  v_request public.employee_requests%rowtype;
  v_request_id uuid;
  v_next_status text := 'draft';
  v_event_type text := 'created';
  v_requester_name text;
begin
  select member.organization_id
  into v_organization_id
  from public.organization_members member
  where member.user_id = (select auth.uid())
    and member.role::text = 'sales_pricing_officer'
  order by member.created_at
  limit 1;

  if v_organization_id is null then
    raise exception 'Only a Sales & Pricing Officer can create Letter Requests';
  end if;

  if p_request_type is null
     or p_request_type not in ('work_from_home', 'leave_of_absence', 'absence', 'holiday', 'overtime') then
    raise exception 'Choose a request type';
  end if;
  if p_request_type = 'overtime' then
    if p_overtime_minutes is null or p_overtime_minutes not between 1 and 960 then
      raise exception 'Enter overtime between 1 minute and 16 hours';
    end if;
    if p_start_date is distinct from p_end_date then
      raise exception 'Overtime is requested for one day at a time';
    end if;
  elsif p_overtime_minutes is not null then
    raise exception 'Overtime hours are only used for Overtime';
  end if;
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'Choose a valid start and end date';
  end if;
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'A reason is required';
  end if;
  if p_request_type = 'work_from_home'
     and nullif(trim(coalesce(p_work_plan, '')), '') is null then
    raise exception 'A work plan is required for Work From Home';
  end if;
  if p_request_type = 'leave_of_absence'
     and coalesce(p_leave_type, '') not in ('vacation', 'sick', 'personal', 'other') then
    raise exception 'Choose a Leave of Absence type';
  end if;
  if p_request_type <> 'leave_of_absence' and p_leave_type is not null then
    raise exception 'Leave type is only used for Leave of Absence';
  end if;
  if p_request_type <> 'work_from_home'
     and nullif(trim(coalesce(p_work_plan, '')), '') is not null then
    raise exception 'Work plan is only used for Work From Home';
  end if;
  if p_attachment_file_size is not null
     and p_attachment_file_size not between 1 and 10485760 then
    raise exception 'The supporting file must be 10 MB or smaller';
  end if;

  if p_request_id is null then
    select coalesce(nullif(trim(profile.full_name), ''), (select auth.uid())::text)
    into v_requester_name
    from public.profiles profile
    where profile.id = (select auth.uid());

    insert into public.employee_requests (
      organization_id,
      request_no,
      requested_by,
      requester_name,
      request_type,
      start_date,
      end_date,
      reason,
      work_plan,
      leave_type,
      overtime_minutes,
      attachment_storage_path,
      attachment_file_name,
      attachment_mime_type,
      attachment_file_size,
      status
    ) values (
      v_organization_id,
      'LR-' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' ||
        upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6)),
      (select auth.uid()),
      coalesce(v_requester_name, (select auth.uid())::text),
      p_request_type,
      p_start_date,
      p_end_date,
      trim(p_reason),
      nullif(trim(p_work_plan), ''),
      nullif(trim(p_leave_type), ''),
      p_overtime_minutes,
      null,
      null,
      null,
      null,
      'draft'
    ) returning id into v_request_id;
  else
    select *
    into v_request
    from public.employee_requests
    where id = p_request_id
    for update;

    if not found then
      raise exception 'Letter Request not found';
    end if;
    v_organization_id := v_request.organization_id;
    if v_request.requested_by <> (select auth.uid()) then
      raise exception 'Only the requester can edit this Letter Request';
    end if;
    if not private.has_text_role(v_request.organization_id, array['sales_pricing_officer']) then
      raise exception 'Only a Sales & Pricing Officer can edit this Letter Request';
    end if;
    if v_request.status not in ('draft', 'pending') then
      raise exception 'Only a draft or pending Letter Request can be edited';
    end if;

    v_request_id := v_request.id;
    v_event_type := case when v_request.status = 'pending' then 'edited_pending' else 'saved' end;
    update public.employee_requests
    set request_type = p_request_type,
        start_date = p_start_date,
        end_date = p_end_date,
        reason = trim(p_reason),
        work_plan = nullif(trim(p_work_plan), ''),
        leave_type = nullif(trim(p_leave_type), ''),
        overtime_minutes = p_overtime_minutes,
        attachment_storage_path = p_attachment_storage_path,
        attachment_file_name = nullif(trim(p_attachment_file_name), ''),
        attachment_mime_type = nullif(trim(p_attachment_mime_type), ''),
        attachment_file_size = p_attachment_file_size,
        status = v_next_status,
        submitted_at = null,
        decided_by = null,
        decided_at = null,
        decision_note = null,
        withdrawn_at = null,
        updated_at = now()
    where id = v_request_id;
  end if;

  if p_attachment_storage_path is not null then
    if split_part(p_attachment_storage_path, '/', 1) <> v_organization_id::text
       or split_part(p_attachment_storage_path, '/', 2) <> v_request_id::text
       or not exists (
         select 1
         from storage.objects object
         where object.bucket_id = 'employee-request-attachments'
           and object.name = p_attachment_storage_path
       ) then
      raise exception 'The supporting file is not registered for this request';
    end if;
  end if;

  insert into public.employee_request_events (
    organization_id,
    request_id,
    event_type,
    from_status,
    to_status,
    actor_id
  ) values (
    v_organization_id,
    v_request_id,
    v_event_type,
    case when p_request_id is null then null else v_request.status end,
    'draft',
    (select auth.uid())
  );

  return v_request_id;
end;
$$;

create or replace function public.review_employee_request(
  p_request_id uuid,
  p_decision text,
  p_note text
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.employee_requests%rowtype;
begin
  if p_decision not in ('approved', 'rejected') then
    raise exception 'Choose Approve or Reject';
  end if;
  if nullif(trim(coalesce(p_note, '')), '') is null then
    raise exception 'A note is required for every decision';
  end if;

  select *
  into v_request
  from public.employee_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Letter Request not found';
  end if;
  if not private.has_text_role(v_request.organization_id, array['owner', 'admin', 'hr', 'payroll']) then
    raise exception 'Only the General Manager, HR or Payroll can decide a Letter Request';
  end if;
  if v_request.status <> 'pending' then
    raise exception 'Only a pending Letter Request can be decided';
  end if;
  if p_decision = 'approved' and v_request.request_type = 'overtime' then
    perform private.attendance_lock(v_request.organization_id, v_request.requested_by);
    if private.attendance_is_paid(v_request.organization_id, v_request.requested_by, v_request.start_date) then
      raise exception 'This pay period is already paid. Reopen the salary before approving overtime for it';
    end if;
  end if;

  update public.employee_requests
  set status = p_decision,
      decided_by = (select auth.uid()),
      decided_at = now(),
      decision_note = trim(p_note),
      updated_at = now()
  where id = p_request_id;

  insert into public.employee_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id, note
  ) values (
    v_request.organization_id,
    p_request_id,
    p_decision,
    'pending',
    p_decision,
    (select auth.uid()),
    trim(p_note)
  );
end;
$$;

drop policy if exists "employee requests: requester or reviewer read" on public.employee_requests;
create policy "employee requests: requester or reviewer read"
on public.employee_requests for select to authenticated
using (
  (
    requested_by = (select auth.uid())
    and private.has_text_role(organization_id, array['sales_pricing_officer'])
  )
  or private.has_text_role(organization_id, array['owner', 'admin', 'hr', 'payroll'])
);

drop policy if exists "employee request events: requester or reviewer read" on public.employee_request_events;
create policy "employee request events: requester or reviewer read"
on public.employee_request_events for select to authenticated
using (
  exists (
    select 1
    from public.employee_requests request
    where request.id = request_id
      and request.organization_id = public.employee_request_events.organization_id
      and (
        (
          request.requested_by = (select auth.uid())
          and private.has_text_role(request.organization_id, array['sales_pricing_officer'])
        )
        or private.has_text_role(request.organization_id, array['owner', 'admin', 'hr', 'payroll'])
      )
  )
);

drop policy if exists "employee request attachments: authorized read" on storage.objects;
create policy "employee request attachments: authorized read"
on storage.objects for select to authenticated
using (
  bucket_id = 'employee-request-attachments'
  and exists (
    select 1
    from public.employee_requests request
    where request.attachment_storage_path = storage.objects.name
      and request.organization_id::text = split_part(storage.objects.name, '/', 1)
      and request.id::text = split_part(storage.objects.name, '/', 2)
      and (
        (
          request.requested_by = (select auth.uid())
          and private.has_text_role(request.organization_id, array['sales_pricing_officer'])
        )
        or private.has_text_role(request.organization_id, array['owner', 'admin', 'hr', 'payroll'])
      )
  )
);

revoke all on function public.save_employee_request(uuid, text, date, date, text, text, text, text, text, text, bigint, integer) from public, anon;
grant execute on function public.save_employee_request(uuid, text, date, date, text, text, text, text, text, text, bigint, integer) to authenticated;

-- HR sees the Letter Request count, and nothing about printing or suppliers.
do $$
declare
  v_definition text;
begin
  v_definition := pg_get_functiondef('public.sidebar_queue_counts(uuid)'::regprocedure);
  if v_definition not like '%''hr''%' then
    if v_definition not like '%array[''owner'', ''admin'', ''payroll'']%' then
      raise exception 'sidebar_queue_counts changed; add HR to its reviewers by hand';
    end if;
    execute replace(v_definition, 'array[''owner'', ''admin'', ''payroll'']', 'array[''owner'', ''admin'', ''hr'', ''payroll'']');
  end if;
end;
$$;

create or replace function private.printing_can_request(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'private'
as $function$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text not in (
        'super_admin', 'owner', 'lead_coordinator', 'hp_operator', 'hr'
      )
  );
$function$;

alter policy "suppliers: organization members read" on public.suppliers
  using (private.is_org_member(organization_id) and not private.has_text_role(organization_id, array['hr']));
alter policy "supplier supplies: organization members read" on public.supplier_supplies
  using (private.is_org_member(organization_id) and not private.has_text_role(organization_id, array['hr']));

do $$
declare
  v_table text;
begin
  foreach v_table in array array['attendance_records', 'attendance_salary_payments'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_table
    ) then
      execute format('alter publication supabase_realtime add table public.%I', v_table);
    end if;
  end loop;
end;
$$;

commit;
