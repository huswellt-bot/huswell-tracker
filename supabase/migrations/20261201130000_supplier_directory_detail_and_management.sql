begin;

-- Supplier List management is an explicit per-user capability. Super Admins
-- retain management access through the supplier policies below.
alter table public.organization_member_capabilities
  drop constraint if exists organization_member_capabilities_capability_check;

alter table public.organization_member_capabilities
  add constraint organization_member_capabilities_capability_check
  check (capability in ('internal_finance', 'revised_finance', 'supplier_list_manager'));

create or replace function private.supplier_list_can_manage(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.has_text_role(p_organization_id, array['super_admin'])
    or private.has_member_capability(p_organization_id, 'supplier_list_manager');
$$;

revoke all on function private.supplier_list_can_manage(uuid)
from public, anon, authenticated;
grant execute on function private.supplier_list_can_manage(uuid)
to authenticated;

-- The composite foreign key keeps a supply row in the same organization as
-- its supplier. The primary key on suppliers.id alone is not sufficient for
-- that tenant boundary, so add the matching unique index first.
create unique index if not exists suppliers_organization_id_id_key
  on public.suppliers(organization_id, id);

create table if not exists public.supplier_supplies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  supplier_id uuid not null,
  material_substrate text not null check (btrim(material_substrate) <> ''),
  specification text not null check (btrim(specification) <> ''),
  roll_width_m numeric(10,4) not null check (roll_width_m > 0),
  roll_length_m numeric(10,4) not null check (roll_length_m > 0),
  roll_price numeric(14,2) not null check (roll_price >= 0),
  price_per_sq_ft numeric(14,4)
    generated always as (
      round(roll_price / (roll_width_m * roll_length_m * 10.7639104167), 4)
    ) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint supplier_supplies_supplier_org_fk
    foreign key (organization_id, supplier_id)
    references public.suppliers(organization_id, id)
    on delete restrict
);

create index if not exists supplier_supplies_org_supplier_idx
  on public.supplier_supplies(organization_id, supplier_id, created_at);

create unique index if not exists supplier_supplies_identity_idx
  on public.supplier_supplies (
    organization_id,
    supplier_id,
    lower(regexp_replace(btrim(material_substrate), '\s+', ' ', 'g')),
    lower(regexp_replace(btrim(specification), '\s+', ' ', 'g')),
    roll_width_m,
    roll_length_m
  );

drop trigger if exists supplier_supplies_updated_at on public.supplier_supplies;
create trigger supplier_supplies_updated_at
before update on public.supplier_supplies
for each row execute function public.set_updated_at();

alter table public.supplier_supplies enable row level security;
revoke all on public.supplier_supplies from anon, authenticated;
grant select, insert, update, delete on public.supplier_supplies to authenticated;

drop policy if exists "supplier supplies: organization members read" on public.supplier_supplies;
create policy "supplier supplies: organization members read"
on public.supplier_supplies for select to authenticated
using (private.is_org_member(organization_id));

drop policy if exists "supplier supplies: managers insert" on public.supplier_supplies;
create policy "supplier supplies: managers insert"
on public.supplier_supplies for insert to authenticated
with check (private.supplier_list_can_manage(organization_id));

drop policy if exists "supplier supplies: managers update" on public.supplier_supplies;
create policy "supplier supplies: managers update"
on public.supplier_supplies for update to authenticated
using (private.supplier_list_can_manage(organization_id))
with check (private.supplier_list_can_manage(organization_id));

drop policy if exists "supplier supplies: managers delete" on public.supplier_supplies;
create policy "supplier supplies: managers delete"
on public.supplier_supplies for delete to authenticated
using (private.supplier_list_can_manage(organization_id));

-- Supplier directory access is organization-wide for reading, while all
-- supplier master-data mutations use the assigned manager capability.
alter table public.suppliers enable row level security;
revoke all on public.suppliers from anon, authenticated;
grant select, insert, update, delete on public.suppliers to authenticated;

drop policy if exists "suppliers: project officers manage" on public.suppliers;
drop policy if exists "suppliers: members read" on public.suppliers;
drop policy if exists "suppliers: members insert" on public.suppliers;
drop policy if exists "suppliers: members update" on public.suppliers;
drop policy if exists "suppliers: members delete" on public.suppliers;
drop policy if exists "suppliers: general manager manage" on public.suppliers;
drop policy if exists "suppliers: general manager insert" on public.suppliers;
drop policy if exists "suppliers: authorized insert" on public.suppliers;
drop policy if exists "suppliers: general manager update" on public.suppliers;
drop policy if exists "suppliers: general manager delete" on public.suppliers;
drop policy if exists "suppliers: role read" on public.suppliers;
drop policy if exists "suppliers: role insert" on public.suppliers;
drop policy if exists "suppliers: role update" on public.suppliers;
drop policy if exists "suppliers: role delete" on public.suppliers;
drop policy if exists "suppliers: organization members read" on public.suppliers;

create policy "suppliers: organization members read"
on public.suppliers for select to authenticated
using (private.is_org_member(organization_id));

drop policy if exists "suppliers: managers insert" on public.suppliers;
create policy "suppliers: managers insert"
on public.suppliers for insert to authenticated
with check (private.supplier_list_can_manage(organization_id));

drop policy if exists "suppliers: managers update" on public.suppliers;
create policy "suppliers: managers update"
on public.suppliers for update to authenticated
using (private.supplier_list_can_manage(organization_id))
with check (private.supplier_list_can_manage(organization_id));

drop policy if exists "suppliers: managers delete" on public.suppliers;
create policy "suppliers: managers delete"
on public.suppliers for delete to authenticated
using (private.supplier_list_can_manage(organization_id));

-- Supplier managers need only the configured country list to create valid
-- directory records; other business settings remain protected by their
-- existing role-aware policies.
drop policy if exists "business_settings: supplier list manager read" on public.business_settings;
create policy "business_settings: supplier list manager read"
on public.business_settings for select to authenticated
using (private.supplier_list_can_manage(organization_id));

-- Preserve supplier rows when any supply-list record is attached.
create or replace function public.prevent_supplier_delete_with_dependencies()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1
    from public.inventory_items item
    where item.supplier_id = old.id
  ) then
    raise exception 'This supplier has linked catalog items and cannot be deleted. Mark it unavailable instead.';
  end if;

  if exists (
    select 1
    from public.supplier_supplies supply
    where supply.supplier_id = old.id
  ) then
    raise exception 'This supplier has linked supply-list rows and cannot be deleted. Remove the supply rows first.';
  end if;

  if exists (
    select 1
    from public.expenses expense
    where expense.supplier_id = old.id
  ) or exists (
    select 1
    from public.supplier_payables payable
    where payable.supplier_id = old.id
  ) then
    raise exception 'This supplier has linked financial records and cannot be deleted. Mark it unavailable instead.';
  end if;

  return old;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'supplier_supplies'
  ) then
    alter publication supabase_realtime add table public.supplier_supplies;
  end if;
end;
$$;

commit;
