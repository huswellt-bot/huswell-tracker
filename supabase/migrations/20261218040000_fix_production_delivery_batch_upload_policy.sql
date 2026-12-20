-- The delivery proof upload policy read production_jobs with the caller's own
-- row access. Roles that have Production Operations permission but no direct
-- production_jobs read access (for example sales_pricing_officer) were rejected
-- with "new row violates row-level security policy". Check the job through a
-- security definer helper instead, so only the Operations permission matters.

begin;

create or replace function private.production_job_accepts_delivery_proof(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.production_jobs job
    where job.organization_id = p_organization_id
      and job.id = p_production_job_id
      and job.production_added_at is not null
  );
$$;

revoke all on function private.production_job_accepts_delivery_proof(uuid, uuid)
  from public, anon;
grant execute on function private.production_job_accepts_delivery_proof(uuid, uuid)
  to authenticated;

drop policy if exists "production delivery batches: operations upload" on storage.objects;
create policy "production delivery batches: operations upload"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'production-delivery-batches'
  and name ~* '^[0-9a-f-]{36}/production-jobs/[0-9a-f-]{36}/deliveries/[0-9a-f-]{36}\.(jpg|jpeg|png|webp)$'
  and private.has_production_operations(split_part(name, '/', 1)::uuid)
  and private.production_job_accepts_delivery_proof(
    split_part(name, '/', 1)::uuid,
    split_part(name, '/', 3)::uuid
  )
);

commit;
