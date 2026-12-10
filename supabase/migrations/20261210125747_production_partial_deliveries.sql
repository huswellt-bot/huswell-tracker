-- Production Monitoring: per-box partial delivery tracking.
-- Production completion and client delivery remain separate quantities. A
-- delivery batch is never hard-deleted; a future correction can void it and
-- create a replacement while preserving the audit trail.

begin;

create table if not exists public.production_delivery_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete cascade,
  delivery_sequence integer not null,
  delivery_date date not null,
  recipient text not null check (length(btrim(recipient)) between 1 and 160),
  delivery_note text check (delivery_note is null or length(btrim(delivery_note)) <= 2000),
  proof_storage_path text not null,
  proof_file_name text not null check (length(btrim(proof_file_name)) between 1 and 255),
  proof_content_type text not null check (proof_content_type in ('image/jpeg', 'image/png', 'image/webp')),
  proof_file_size bigint not null check (proof_file_size between 1 and 10485760),
  status text not null default 'confirmed'
    check (status in ('confirmed', 'voided')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  voided_by uuid references auth.users(id) on delete set null,
  voided_at timestamptz,
  void_note text check (void_note is null or length(btrim(void_note)) between 1 and 2000),
  constraint production_delivery_batches_sequence_key
    unique (production_job_id, delivery_sequence),
  constraint production_delivery_batches_proof_key
    unique (proof_storage_path),
  constraint production_delivery_batches_void_state_check
    check (
      (status = 'confirmed' and voided_by is null and voided_at is null and void_note is null)
      or (status = 'voided' and voided_by is not null and voided_at is not null and void_note is not null)
    )
);

create table if not exists public.production_delivery_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  production_job_id uuid not null references public.production_jobs(id) on delete cascade,
  delivery_batch_id uuid not null references public.production_delivery_batches(id) on delete restrict,
  box_id uuid not null references public.production_box_maker_boxes(id) on delete restrict,
  assignment_id uuid not null references public.production_box_maker_assignments(id) on delete restrict,
  box_name text not null check (length(btrim(box_name)) between 1 and 160),
  box_maker_name text not null check (length(btrim(box_maker_name)) between 1 and 160),
  box_quantity integer not null check (box_quantity > 0),
  completed_quantity_at_delivery integer not null check (completed_quantity_at_delivery >= 0),
  delivered_quantity integer not null check (delivered_quantity > 0),
  created_at timestamptz not null default now(),
  constraint production_delivery_items_batch_box_key
    unique (delivery_batch_id, box_id),
  check (completed_quantity_at_delivery <= box_quantity),
  check (delivered_quantity <= completed_quantity_at_delivery)
);

create index if not exists production_delivery_batches_org_job_idx
  on public.production_delivery_batches (organization_id, production_job_id, delivery_date desc, delivery_sequence desc);
create index if not exists production_delivery_batches_org_status_idx
  on public.production_delivery_batches (organization_id, status, delivery_date desc);
create index if not exists production_delivery_items_org_job_box_idx
  on public.production_delivery_items (organization_id, production_job_id, box_id, created_at desc);
create index if not exists production_delivery_items_batch_idx
  on public.production_delivery_items (delivery_batch_id, created_at, id);

alter table public.production_delivery_batches enable row level security;
alter table public.production_delivery_items enable row level security;
revoke all on public.production_delivery_batches from public, anon, authenticated;
revoke all on public.production_delivery_items from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'production-delivery-batches',
  'production-delivery-batches',
  false,
  10485760,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "production delivery batches: operations upload" on storage.objects;
create policy "production delivery batches: operations upload"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'production-delivery-batches'
  and name ~* '^[0-9a-f-]{36}/production-jobs/[0-9a-f-]{36}/deliveries/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$'
  and private.has_production_operations(split_part(name, '/', 1)::uuid)
  and exists (
    select 1
    from public.production_jobs job
    where job.organization_id = split_part(name, '/', 1)::uuid
      and job.id = split_part(name, '/', 3)::uuid
      and job.production_added_at is not null
  )
);

drop policy if exists "production delivery batches: authorized read" on storage.objects;
create policy "production delivery batches: authorized read"
on storage.objects for select to authenticated
using (
  bucket_id = 'production-delivery-batches'
  and exists (
    select 1
    from public.production_delivery_batches delivery
    where delivery.proof_storage_path = storage.objects.name
      and private.can_view_production(delivery.organization_id)
  )
);

drop policy if exists "production delivery batches: owner cleanup" on storage.objects;
create policy "production delivery batches: owner cleanup"
on storage.objects for delete to authenticated
using (
  bucket_id = 'production-delivery-batches'
  and owner_id = (select auth.uid())::text
  and private.has_production_operations(split_part(name, '/', 1)::uuid)
);

create or replace function private.validate_production_delivery_batch_image(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_delivery_id uuid,
  p_storage_path text,
  p_file_name text,
  p_content_type text,
  p_file_size bigint
)
returns void
language plpgsql
security definer
set search_path = public, private, storage
as $$
declare
  v_actual_content_type text;
  v_actual_file_size bigint;
begin
  if p_storage_path is null
    or p_file_name is null
    or p_content_type not in ('image/jpeg', 'image/png', 'image/webp')
    or p_file_size is null
    or p_file_size not between 1 and 10485760 then
    raise exception 'Upload a JPEG, PNG, or WebP image no larger than 10 MB';
  end if;

  if p_file_name ~ '/' or length(btrim(p_file_name)) > 255 then
    raise exception 'Delivery proof file name is invalid';
  end if;

  if p_storage_path !~* (
    '^' || p_organization_id::text || '/production-jobs/' ||
    p_production_job_id::text || '/deliveries/' || p_delivery_id::text ||
    '\.(jpg|jpeg|png|webp)$'
  ) then
    raise exception 'Delivery proof storage path is invalid';
  end if;

  if lower(regexp_replace(p_file_name, '^.*\.', '')) <>
     lower(regexp_replace(p_storage_path, '^.*\.', '')) then
    raise exception 'Delivery proof file extension does not match its storage path';
  end if;

  select object_row.metadata ->> 'mimetype',
    case
      when coalesce(object_row.metadata ->> 'size', '') ~ '^[0-9]+$'
        then (object_row.metadata ->> 'size')::bigint
      else null
    end
  into v_actual_content_type, v_actual_file_size
  from storage.objects object_row
  where object_row.bucket_id = 'production-delivery-batches'
    and object_row.name = p_storage_path;

  if not found then
    raise exception 'Delivery proof upload could not be found';
  end if;
  if v_actual_content_type is distinct from p_content_type
    or v_actual_file_size is distinct from p_file_size then
    raise exception 'Delivery proof metadata does not match the uploaded file';
  end if;
end;
$$;

revoke all on function private.validate_production_delivery_batch_image(uuid, uuid, uuid, text, text, text, bigint)
  from public, anon;
grant execute on function private.validate_production_delivery_batch_image(uuid, uuid, uuid, text, text, text, bigint)
  to authenticated;

create or replace function public.record_production_delivery(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_delivery_id uuid,
  p_delivery_date date,
  p_recipient text,
  p_delivery_note text,
  p_proof_storage_path text,
  p_proof_file_name text,
  p_proof_content_type text,
  p_proof_file_size bigint,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_job public.production_jobs%rowtype;
  v_item jsonb;
  v_box public.production_box_maker_boxes%rowtype;
  v_box_id uuid;
  v_quantity integer;
  v_item_count integer;
  v_unique_box_count integer;
  v_delivered_quantity integer;
  v_total_delivery_quantity integer := 0;
  v_target_quantity numeric;
  v_box_target_quantity numeric;
  v_delivery_sequence integer;
begin
  if (select auth.uid()) is null
    or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if p_delivery_id is null then
    raise exception 'A delivery identifier is required';
  end if;
  if p_delivery_date is null then
    raise exception 'A delivery date is required';
  end if;
  if nullif(btrim(coalesce(p_recipient, '')), '') is null
    or length(btrim(p_recipient)) > 160 then
    raise exception 'A delivery recipient is required';
  end if;
  if length(coalesce(p_delivery_note, '')) > 2000 then
    raise exception 'Delivery notes must be 2000 characters or fewer';
  end if;
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'Add at least one box quantity to the delivery';
  end if;
  select count(*), count(distinct nullif(element ->> 'box_id', ''))
  into v_item_count, v_unique_box_count
  from jsonb_array_elements(p_items) element;
  if v_item_count = 0 or v_item_count <> v_unique_box_count then
    raise exception 'Add each box only once with a positive delivery quantity';
  end if;
  if exists (
    select 1
    from public.production_delivery_batches delivery
    where delivery.id = p_delivery_id
  ) then
    raise exception 'This delivery is already recorded';
  end if;

  select * into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;

  perform private.validate_production_delivery_batch_image(
    p_organization_id,
    p_production_job_id,
    p_delivery_id,
    p_proof_storage_path,
    p_proof_file_name,
    p_proof_content_type,
    p_proof_file_size
  );

  select quotation.project_quantity
  into v_target_quantity
  from public.quotations quotation
  where quotation.id = v_job.quotation_id
    and quotation.organization_id = p_organization_id;

  select coalesce(sum(box.quantity), 0)
  into v_box_target_quantity
  from public.production_box_maker_boxes box
  where box.organization_id = p_organization_id
    and box.production_job_id = p_production_job_id;
  v_target_quantity := v_box_target_quantity;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    begin
      v_box_id := (v_item ->> 'box_id')::uuid;
      v_quantity := (v_item ->> 'quantity')::integer;
    exception when invalid_text_representation then
      raise exception 'Each delivery item needs a valid box and quantity';
    end;
    if v_quantity is null or v_quantity <= 0 then
      raise exception 'Each delivery quantity must be greater than zero';
    end if;

    select box.* into v_box
    from public.production_box_maker_boxes box
    where box.id = v_box_id
      and box.organization_id = p_organization_id
      and box.production_job_id = p_production_job_id
    for update;
    if not found then
      raise exception 'One selected box is no longer available for this project';
    end if;

    select coalesce(sum(item.delivered_quantity), 0)
    into v_delivered_quantity
    from public.production_delivery_items item
    join public.production_delivery_batches delivery
      on delivery.id = item.delivery_batch_id
     and delivery.organization_id = p_organization_id
     and delivery.production_job_id = p_production_job_id
     and delivery.status = 'confirmed'
    where item.box_id = v_box.id;

    if v_delivered_quantity + v_quantity > v_box.completed_quantity then
      raise exception 'Delivery quantity for % cannot exceed its completed quantity', v_box.box_name;
    end if;
    v_total_delivery_quantity := v_total_delivery_quantity + v_quantity;
  end loop;

  select coalesce(sum(item.delivered_quantity), 0)
  into v_delivered_quantity
  from public.production_delivery_items item
  join public.production_delivery_batches delivery
    on delivery.id = item.delivery_batch_id
   and delivery.organization_id = p_organization_id
   and delivery.production_job_id = p_production_job_id
   and delivery.status = 'confirmed';
  if v_target_quantity is not null
    and v_delivered_quantity + v_total_delivery_quantity > v_target_quantity then
    raise exception 'This delivery would exceed the project quantity';
  end if;

  select coalesce(max(delivery.delivery_sequence), 0) + 1
  into v_delivery_sequence
  from public.production_delivery_batches delivery
  where delivery.production_job_id = p_production_job_id;

  insert into public.production_delivery_batches (
    id, organization_id, production_job_id, delivery_sequence,
    delivery_date, recipient, delivery_note,
    proof_storage_path, proof_file_name, proof_content_type, proof_file_size,
    created_by
  ) values (
    p_delivery_id, p_organization_id, p_production_job_id, v_delivery_sequence,
    p_delivery_date, btrim(p_recipient), nullif(btrim(p_delivery_note), ''),
    p_proof_storage_path, p_proof_file_name, p_proof_content_type, p_proof_file_size,
    (select auth.uid())
  );

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_box_id := (v_item ->> 'box_id')::uuid;
    v_quantity := (v_item ->> 'quantity')::integer;
    select box.* into v_box
    from public.production_box_maker_boxes box
    where box.id = v_box_id
      and box.organization_id = p_organization_id
      and box.production_job_id = p_production_job_id;

    insert into public.production_delivery_items (
      organization_id, production_job_id, delivery_batch_id, box_id, assignment_id,
      box_name, box_maker_name, box_quantity, completed_quantity_at_delivery,
      delivered_quantity
    )
    select
      p_organization_id,
      p_production_job_id,
      p_delivery_id,
      v_box.id,
      v_box.assignment_id,
      v_box.box_name,
      maker.name,
      v_box.quantity,
      v_box.completed_quantity,
      v_quantity
    from public.production_box_maker_assignments assignment
    join public.production_box_makers maker
      on maker.id = assignment.box_maker_id
     and maker.organization_id = p_organization_id
    where assignment.id = v_box.assignment_id
      and assignment.organization_id = p_organization_id;
  end loop;

  insert into public.production_job_activity
    (organization_id, production_job_id, action, note, actor_id)
  values (
    p_organization_id,
    p_production_job_id,
    'project_partial_delivery_recorded',
    format('Delivery #%s recorded for %s unit(s)', v_delivery_sequence, v_total_delivery_quantity),
    (select auth.uid())
  );

  return jsonb_build_object(
    'id', p_delivery_id,
    'delivery_sequence', v_delivery_sequence,
    'delivered_quantity', v_total_delivery_quantity
  );
end;
$$;

create or replace function public.void_production_delivery(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_delivery_batch_id uuid,
  p_void_note text
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_delivery public.production_delivery_batches%rowtype;
begin
  if (select auth.uid()) is null
    or not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  if nullif(btrim(coalesce(p_void_note, '')), '') is null
    or length(btrim(p_void_note)) > 2000 then
    raise exception 'A correction note is required';
  end if;

  select delivery.* into v_delivery
  from public.production_delivery_batches delivery
  join public.production_jobs job
    on job.id = delivery.production_job_id
   and job.organization_id = p_organization_id
  where delivery.id = p_delivery_batch_id
    and delivery.organization_id = p_organization_id
    and delivery.production_job_id = p_production_job_id
  for update;
  if not found then
    raise exception 'Delivery record not found';
  end if;
  if v_delivery.status <> 'confirmed' then
    raise exception 'This delivery has already been voided';
  end if;

  update public.production_delivery_batches delivery
  set status = 'voided',
      voided_by = (select auth.uid()),
      voided_at = now(),
      void_note = btrim(p_void_note)
  where delivery.id = v_delivery.id;

  insert into public.production_job_activity
    (organization_id, production_job_id, action, note, actor_id)
  values (
    p_organization_id,
    p_production_job_id,
    'project_delivery_voided',
    format('Delivery #%s voided: %s', v_delivery.delivery_sequence, btrim(p_void_note)),
    (select auth.uid())
  );
end;
$$;

create or replace function public.get_production_delivery_details(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_project_quantity numeric;
  v_box_target_quantity numeric;
  v_completed_quantity integer;
  v_delivered_quantity integer;
  v_target_quantity numeric;
begin
  if not private.can_view_production(p_organization_id) then
    raise exception 'Production page access is required';
  end if;
  if not exists (
    select 1
    from public.production_jobs job
    where job.id = p_production_job_id
      and job.organization_id = p_organization_id
      and job.production_added_at is not null
  ) then
    raise exception 'The Production project is no longer active';
  end if;

  select quotation.project_quantity
  into v_project_quantity
  from public.production_jobs job
  join public.quotations quotation
    on quotation.id = job.quotation_id
   and quotation.organization_id = p_organization_id
  where job.id = p_production_job_id;

  select coalesce(sum(box.quantity), 0), coalesce(sum(box.completed_quantity), 0)
  into v_box_target_quantity, v_completed_quantity
  from public.production_box_maker_boxes box
  where box.organization_id = p_organization_id
    and box.production_job_id = p_production_job_id;

  select coalesce(sum(item.delivered_quantity), 0)
  into v_delivered_quantity
  from public.production_delivery_items item
  join public.production_delivery_batches delivery
    on delivery.id = item.delivery_batch_id
   and delivery.organization_id = p_organization_id
   and delivery.production_job_id = p_production_job_id
   and delivery.status = 'confirmed';

  v_target_quantity := v_box_target_quantity;

  return jsonb_build_object(
    'project_quantity', v_target_quantity,
    'assigned_box_quantity', v_box_target_quantity,
    'quotation_quantity', v_project_quantity,
    'completed_quantity', v_completed_quantity,
    'delivered_quantity', v_delivered_quantity,
    'available_to_deliver', greatest(v_completed_quantity - v_delivered_quantity, 0),
    'remaining_quantity', greatest(coalesce(v_target_quantity, 0) - v_delivered_quantity, 0),
    'delivery_status', case
      when v_delivered_quantity = 0 then 'Not Delivered'
      when v_target_quantity is not null and v_delivered_quantity >= v_target_quantity then 'Fully Delivered'
      else 'Partially Delivered'
    end,
    'boxes', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', box.id,
          'box_name', box.box_name,
          'box_maker_name', maker.name,
          'assignment_id', box.assignment_id,
          'quantity', box.quantity,
          'completed_quantity', box.completed_quantity,
          'delivered_quantity', coalesce(delivered.delivered_quantity, 0),
          'available_to_deliver', greatest(box.completed_quantity - coalesce(delivered.delivered_quantity, 0), 0),
          'status', case
            when box.completed_quantity = 0 then 'Not Started'
            when coalesce(delivered.delivered_quantity, 0) >= box.completed_quantity then 'Delivered'
            when box.completed_quantity < box.quantity then 'In Progress'
            when coalesce(delivered.delivered_quantity, 0) > 0 then 'Partially Delivered'
            else 'Ready to Deliver'
          end
        ) order by maker.name, box.created_at, box.id
      )
      from public.production_box_maker_boxes box
      join public.production_box_maker_assignments assignment
        on assignment.id = box.assignment_id
       and assignment.organization_id = p_organization_id
      join public.production_box_makers maker
        on maker.id = assignment.box_maker_id
       and maker.organization_id = p_organization_id
      left join lateral (
        select coalesce(sum(item.delivered_quantity), 0)::integer as delivered_quantity
        from public.production_delivery_items item
        join public.production_delivery_batches delivery
          on delivery.id = item.delivery_batch_id
         and delivery.organization_id = p_organization_id
         and delivery.production_job_id = p_production_job_id
         and delivery.status = 'confirmed'
        where item.box_id = box.id
      ) delivered on true
      where box.organization_id = p_organization_id
        and box.production_job_id = p_production_job_id
    ), '[]'::jsonb),
    'deliveries', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', delivery.id,
          'delivery_sequence', delivery.delivery_sequence,
          'delivery_date', delivery.delivery_date,
          'recipient', delivery.recipient,
          'delivery_note', delivery.delivery_note,
          'proof_storage_path', delivery.proof_storage_path,
          'proof_file_name', delivery.proof_file_name,
          'status', delivery.status,
          'created_by_name', coalesce(nullif(btrim(profile.full_name), ''), 'Production Operations'),
          'created_at', delivery.created_at,
          'voided_by_name', nullif(btrim(voided_profile.full_name), ''),
          'voided_at', delivery.voided_at,
          'void_note', delivery.void_note,
          'items', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', item.id,
                'box_id', item.box_id,
                'assignment_id', item.assignment_id,
                'box_name', item.box_name,
                'box_maker_name', item.box_maker_name,
                'box_quantity', item.box_quantity,
                'completed_quantity_at_delivery', item.completed_quantity_at_delivery,
                'delivered_quantity', item.delivered_quantity
              ) order by item.box_maker_name, item.box_name, item.id
            )
            from public.production_delivery_items item
            where item.delivery_batch_id = delivery.id
          ), '[]'::jsonb)
        ) order by delivery.delivery_date desc, delivery.delivery_sequence desc
      )
      from public.production_delivery_batches delivery
      left join public.profiles profile on profile.id = delivery.created_by
      left join public.profiles voided_profile on voided_profile.id = delivery.voided_by
      where delivery.organization_id = p_organization_id
        and delivery.production_job_id = p_production_job_id
    ), '[]'::jsonb)
  );
end;
$$;

-- A box cannot be marked as less complete than the quantity already delivered.
create or replace function public.update_production_box_progress(
  p_organization_id uuid,
  p_box_id uuid,
  p_completed_quantity integer
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_box public.production_box_maker_boxes%rowtype;
  v_delivered_quantity integer;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;
  select box.*
  into v_box
  from public.production_box_maker_boxes box
  where box.id = p_box_id
    and box.organization_id = p_organization_id
  for update;
  if not found then
    raise exception 'Box not found';
  end if;
  if p_completed_quantity is null
    or p_completed_quantity < 0
    or p_completed_quantity > v_box.quantity then
    raise exception 'Completed quantity must be between zero and the planned quantity';
  end if;

  select coalesce(sum(item.delivered_quantity), 0)
  into v_delivered_quantity
  from public.production_delivery_items item
  join public.production_delivery_batches delivery
    on delivery.id = item.delivery_batch_id
   and delivery.organization_id = p_organization_id
   and delivery.status = 'confirmed'
  where item.box_id = v_box.id;
  if p_completed_quantity < v_delivered_quantity then
    raise exception 'Completed quantity cannot be lower than the quantity already delivered';
  end if;

  update public.production_box_maker_boxes box
  set completed_quantity = p_completed_quantity,
      updated_by = (select auth.uid()),
      updated_at = now()
  where box.id = v_box.id;
end;
$$;

revoke all on function public.record_production_delivery(uuid, uuid, uuid, date, text, text, text, text, text, bigint, jsonb)
  from public, anon;
grant execute on function public.record_production_delivery(uuid, uuid, uuid, date, text, text, text, text, text, bigint, jsonb)
  to authenticated;
revoke all on function public.void_production_delivery(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.void_production_delivery(uuid, uuid, uuid, text) to authenticated;
revoke all on function public.get_production_delivery_details(uuid, uuid) from public, anon;
grant execute on function public.get_production_delivery_details(uuid, uuid) to authenticated;
revoke all on function public.update_production_box_progress(uuid, uuid, integer) from public, anon;
grant execute on function public.update_production_box_progress(uuid, uuid, integer) to authenticated;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'production_delivery_batches'
  ) then
    alter publication supabase_realtime add table public.production_delivery_batches;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'production_delivery_items'
  ) then
    alter publication supabase_realtime add table public.production_delivery_items;
  end if;
end;
$$;

commit;
