-- Completed and Delivered Production projects are final and read-only.
-- Keep historical details and payment review available, but prevent project
-- setup, assignment, tier, and new payment-request mutations after completion.

create or replace function private.assert_production_project_editable(
  p_organization_id uuid,
  p_production_job_id uuid
)
returns void
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_status public.production_status;
begin
  select job.status
  into v_status
  from public.production_jobs job
  where job.id = p_production_job_id
    and job.organization_id = p_organization_id
    and job.production_added_at is not null
    and job.production_archived_at is null;

  if not found then
    raise exception 'The Production project is no longer active';
  end if;

  if v_status in (
    'completed'::public.production_status,
    'delivered'::public.production_status
  ) then
    raise exception 'Final Production stages are read-only';
  end if;
end;
$$;

revoke all on function private.assert_production_project_editable(uuid, uuid)
from public, anon, authenticated;

create or replace function private.prevent_final_production_project_write()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_organization_id uuid;
  v_production_job_id uuid;
begin
  -- Finance approval updates the approved cash-advance snapshot on an
  -- assignment. That financial history remains reviewable; all other
  -- assignment edits must still respect the final-stage lock.
  if TG_TABLE_NAME = 'production_box_maker_assignments'
    and TG_OP = 'UPDATE'
    and NEW.organization_id is not distinct from OLD.organization_id
    and NEW.production_job_id is not distinct from OLD.production_job_id
    and NEW.box_maker_id is not distinct from OLD.box_maker_id
    and NEW.labor_cost is not distinct from OLD.labor_cost
    and NEW.due_date is not distinct from OLD.due_date
    and NEW.is_active is not distinct from OLD.is_active
    and NEW.created_by is not distinct from OLD.created_by
    and NEW.created_at is not distinct from OLD.created_at
    and NEW.archived_by is not distinct from OLD.archived_by
    and NEW.archived_at is not distinct from OLD.archived_at
  then
    return NEW;
  end if;

  if TG_OP = 'DELETE' then
    v_organization_id := OLD.organization_id;
    v_production_job_id := OLD.production_job_id;
  else
    v_organization_id := NEW.organization_id;
    v_production_job_id := NEW.production_job_id;
  end if;

  perform private.assert_production_project_editable(
    v_organization_id,
    v_production_job_id
  );

  if TG_OP = 'DELETE' then
    return OLD;
  end if;
  return NEW;
end;
$$;

revoke all on function private.prevent_final_production_project_write()
from public, anon, authenticated;

drop trigger if exists production_project_tiers_final_stage_guard
  on public.production_project_tiers;
create trigger production_project_tiers_final_stage_guard
before insert or update on public.production_project_tiers
for each row execute function private.prevent_final_production_project_write();

drop trigger if exists production_box_maker_assignments_final_stage_guard
  on public.production_box_maker_assignments;
create trigger production_box_maker_assignments_final_stage_guard
before insert or update on public.production_box_maker_assignments
for each row execute function private.prevent_final_production_project_write();

drop trigger if exists production_assignment_tiers_final_stage_guard
  on public.production_box_maker_assignment_tiers;
create trigger production_assignment_tiers_final_stage_guard
before insert or update on public.production_box_maker_assignment_tiers
for each row execute function private.prevent_final_production_project_write();

drop trigger if exists production_cash_advance_requests_final_stage_guard
  on public.production_cash_advance_requests;
create trigger production_cash_advance_requests_final_stage_guard
before insert on public.production_cash_advance_requests
for each row execute function private.prevent_final_production_project_write();
