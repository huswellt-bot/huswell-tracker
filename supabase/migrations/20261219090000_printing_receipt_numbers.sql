-- Receipt numbers for Printing Job Orders. Approval issues PR-YYYY-0001
-- (Manila year). The number is permanent and cannot be set by a client.

begin;

alter table public.printing_job_requests
  add column if not exists receipt_no text;

create unique index if not exists printing_job_requests_receipt_no_idx
  on public.printing_job_requests (organization_id, receipt_no)
  where receipt_no is not null;

create table if not exists public.printing_receipt_counters (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  receipt_year integer not null check (receipt_year between 2000 and 9999),
  next_number integer not null check (next_number > 0),
  primary key (organization_id, receipt_year)
);

alter table public.printing_receipt_counters enable row level security;
revoke all on public.printing_receipt_counters from public, anon, authenticated;

create or replace function private.assign_printing_receipt_no()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_year integer := extract(year from timezone('Asia/Manila', clock_timestamp()))::integer;
  v_number integer;
begin
  if tg_op = 'INSERT' then
    new.receipt_no := null;
  else
    new.receipt_no := old.receipt_no;
  end if;

  if new.status = 'approved' and new.receipt_no is null then
    insert into public.printing_receipt_counters (organization_id, receipt_year, next_number)
    values (new.organization_id, v_year, 1)
    on conflict (organization_id, receipt_year)
    do update set next_number = public.printing_receipt_counters.next_number + 1
    returning next_number into v_number;
    new.receipt_no := format('PR-%s-%s', v_year, lpad(v_number::text, greatest(4, length(v_number::text)), '0'));
  end if;

  return new;
end;
$$;

revoke all on function private.assign_printing_receipt_no() from public, anon, authenticated;

drop trigger if exists printing_job_requests_receipt_no on public.printing_job_requests;
create trigger printing_job_requests_receipt_no
before insert or update on public.printing_job_requests
for each row execute function private.assign_printing_receipt_no();

-- Orders approved before this change get numbers in approval order.
do $$
declare
  v_id uuid;
begin
  for v_id in
    select id from public.printing_job_requests
    where status = 'approved' and receipt_no is null
    order by reviewed_at, created_at
  loop
    update public.printing_job_requests set updated_at = updated_at where id = v_id;
  end loop;
end;
$$;

commit;
