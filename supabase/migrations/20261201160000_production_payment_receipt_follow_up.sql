-- Allow delivery without a client payment receipt, then support one
-- confirmed, permanent receipt upload for Delivered projects that are still
-- missing that evidence.

begin;

create or replace function public.mark_production_project_delivered(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_delivery_proof_storage_path text,
  p_delivery_proof_file_name text,
  p_delivery_proof_content_type text,
  p_delivery_proof_file_size bigint,
  p_payment_receipt_storage_path text,
  p_payment_receipt_file_name text,
  p_payment_receipt_content_type text,
  p_payment_receipt_file_size bigint
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_job public.production_jobs%rowtype;
  v_delivered_status uuid;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;

  select * into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;
  if v_job.status <> 'completed'::public.production_status then
    raise exception 'Only Completed Production projects can be delivered';
  end if;
  if v_job.delivered_at is not null
    or v_job.delivery_proof_storage_path is not null
    or v_job.payment_receipt_storage_path is not null then
    raise exception 'This Production project has already been delivered';
  end if;

  perform private.validate_production_delivery_image(
    p_organization_id, v_job.id, p_delivery_proof_storage_path,
    p_delivery_proof_file_name, p_delivery_proof_content_type,
    p_delivery_proof_file_size
  );

  if p_payment_receipt_storage_path is null
    and p_payment_receipt_file_name is null
    and p_payment_receipt_content_type is null
    and p_payment_receipt_file_size is null then
    null;
  elsif p_payment_receipt_storage_path is null
    or p_payment_receipt_file_name is null
    or p_payment_receipt_content_type is null
    or p_payment_receipt_file_size is null then
    raise exception 'Client Payment Receipt metadata is incomplete';
  else
    perform private.validate_production_delivery_image(
      p_organization_id, v_job.id, p_payment_receipt_storage_path,
      p_payment_receipt_file_name, p_payment_receipt_content_type,
      p_payment_receipt_file_size
    );
  end if;

  if p_payment_receipt_storage_path is not null
    and p_delivery_proof_storage_path = p_payment_receipt_storage_path then
    raise exception 'Upload separate files for Proof of Delivery and Payment Receipt';
  end if;

  select status_type.id into v_delivered_status
  from public.production_status_types status_type
  where status_type.organization_id = p_organization_id
    and status_type.legacy_status = 'delivered'::public.production_status
  order by status_type.is_system desc, status_type.is_active desc, status_type.sort_order
  limit 1;

  update public.production_jobs job
  set status = 'delivered'::public.production_status,
      production_status_type_id = coalesce(v_delivered_status, job.production_status_type_id),
      completed_at = coalesce(job.completed_at, now()),
      completed_by = coalesce(job.completed_by, (select auth.uid())),
      delivered_at = now(),
      delivered_by = (select auth.uid()),
      delivery_proof_storage_path = p_delivery_proof_storage_path,
      delivery_proof_file_name = p_delivery_proof_file_name,
      delivery_proof_content_type = p_delivery_proof_content_type,
      delivery_proof_file_size = p_delivery_proof_file_size,
      payment_receipt_storage_path = p_payment_receipt_storage_path,
      payment_receipt_file_name = p_payment_receipt_file_name,
      payment_receipt_content_type = p_payment_receipt_content_type,
      payment_receipt_file_size = p_payment_receipt_file_size
  where job.id = v_job.id;

  insert into public.production_job_activity
    (organization_id, production_job_id, action, note, actor_id)
  values (
    p_organization_id,
    v_job.id,
    'project_delivered',
    case
      when p_payment_receipt_storage_path is null
        then 'Production project marked Delivered; client payment receipt pending'
      else 'Production project marked Delivered with delivery evidence'
    end,
    (select auth.uid())
  );
end;
$$;

revoke all on function public.mark_production_project_delivered(uuid, uuid, text, text, text, bigint, text, text, text, bigint)
from public, anon;
grant execute on function public.mark_production_project_delivered(uuid, uuid, text, text, text, bigint, text, text, text, bigint)
to authenticated;

create or replace function public.add_production_project_payment_receipt(
  p_organization_id uuid,
  p_production_job_id uuid,
  p_payment_receipt_storage_path text,
  p_payment_receipt_file_name text,
  p_payment_receipt_content_type text,
  p_payment_receipt_file_size bigint
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_job public.production_jobs%rowtype;
begin
  if not private.has_production_operations(p_organization_id) then
    raise exception 'Production Operations permission is required';
  end if;

  select * into v_job
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null
  for update;
  if not found then
    raise exception 'The Production project is no longer active';
  end if;
  if v_job.status <> 'delivered'::public.production_status then
    raise exception 'Only Delivered Production projects can receive a payment receipt';
  end if;
  if v_job.payment_receipt_storage_path is not null
    or v_job.payment_receipt_file_name is not null
    or v_job.payment_receipt_content_type is not null
    or v_job.payment_receipt_file_size is not null then
    raise exception 'This Delivered project already has a client payment receipt';
  end if;
  if p_payment_receipt_storage_path = v_job.delivery_proof_storage_path then
    raise exception 'Upload a separate file for the Client Payment Receipt';
  end if;

  perform private.validate_production_delivery_image(
    p_organization_id, v_job.id, p_payment_receipt_storage_path,
    p_payment_receipt_file_name, p_payment_receipt_content_type,
    p_payment_receipt_file_size
  );

  update public.production_jobs job
  set payment_receipt_storage_path = p_payment_receipt_storage_path,
      payment_receipt_file_name = p_payment_receipt_file_name,
      payment_receipt_content_type = p_payment_receipt_content_type,
      payment_receipt_file_size = p_payment_receipt_file_size
  where job.id = v_job.id;

  insert into public.production_job_activity
    (organization_id, production_job_id, action, note, actor_id)
  values (
    p_organization_id,
    v_job.id,
    'payment_receipt_added',
    'Client Payment Receipt uploaded after delivery',
    (select auth.uid())
  );
end;
$$;

revoke all on function public.add_production_project_payment_receipt(uuid, uuid, text, text, text, bigint)
from public, anon;
grant execute on function public.add_production_project_payment_receipt(uuid, uuid, text, text, text, bigint)
to authenticated;

commit;
