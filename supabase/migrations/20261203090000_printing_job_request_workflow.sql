-- Printing job-request workflow.
-- The shared form schema is organization-scoped. Request snapshots preserve
-- historical labels and values when users later edit the shared table.

alter type public.member_role add value if not exists 'hp_operator';

begin;

create unique index if not exists organization_members_one_hp_operator_idx
  on public.organization_members (organization_id)
  where role = 'hp_operator'::public.member_role;

create table if not exists public.printing_form_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  version integer not null default 1 check (version > 0),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.printing_form_columns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  column_key text not null check (column_key ~ '^[a-z][a-z0-9_]{0,63}$'),
  label text not null check (length(btrim(label)) between 1 and 80),
  field_type text not null check (field_type in ('text', 'number', 'dropdown')),
  is_required boolean not null default false,
  is_system boolean not null default false,
  options jsonb not null default '[]'::jsonb check (jsonb_typeof(options) = 'array'),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, column_key)
);

create index if not exists printing_form_columns_org_active_order_idx
  on public.printing_form_columns (organization_id, is_active, sort_order, created_at);

create table if not exists public.printing_unit_options (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  unit_key text not null check (unit_key ~ '^[a-z][a-z0-9_]{0,63}$'),
  label text not null check (length(btrim(label)) between 1 and 60),
  normalized_label text not null check (length(normalized_label) between 1 and 60),
  is_system boolean not null default false,
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, unit_key),
  unique (organization_id, normalized_label)
);

create index if not exists printing_unit_options_org_active_idx
  on public.printing_unit_options (organization_id, is_active, label);

create table if not exists public.printing_job_order_counters (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  order_year integer not null check (order_year between 2000 and 9999),
  next_number integer not null check (next_number > 0),
  primary key (organization_id, order_year)
);

create table if not exists public.printing_job_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_order_no text,
  requested_by uuid not null references auth.users(id) on delete restrict,
  requester_name text not null,
  client_name text,
  company_name text,
  contact_number text,
  delivery_address text,
  product_rows jsonb not null default '[]'::jsonb check (jsonb_typeof(product_rows) = 'array'),
  form_schema_snapshot jsonb not null default '[]'::jsonb check (jsonb_typeof(form_schema_snapshot) = 'array'),
  notes text,
  status text not null default 'draft'
    check (status in ('draft', 'pending_review', 'revision_requested', 'approved', 'cancelled')),
  submitted_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, job_order_no)
);

create index if not exists printing_job_requests_org_updated_idx
  on public.printing_job_requests (organization_id, updated_at desc);
create index if not exists printing_job_requests_requester_updated_idx
  on public.printing_job_requests (requested_by, updated_at desc);
create index if not exists printing_job_requests_status_idx
  on public.printing_job_requests (organization_id, status, updated_at desc);

create or replace function private.prevent_printing_hp_operator_removal()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_removing boolean := false;
begin
  if old.role::text = 'hp_operator' then
    if tg_op = 'DELETE' then
      v_removing := true;
    else
      v_removing := new.role::text <> 'hp_operator';
    end if;
  end if;

  if v_removing and exists (
    select 1
    from public.printing_job_requests request
    where request.organization_id = old.organization_id
      and request.status = 'pending_review'
  ) then
    raise exception 'Cannot remove the HP Operator while Printing Job Orders are pending review';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.prevent_printing_hp_operator_removal()
from public, anon, authenticated;

drop trigger if exists organization_members_prevent_printing_hp_operator_removal
on public.organization_members;
create trigger organization_members_prevent_printing_hp_operator_removal
before update of role or delete on public.organization_members
for each row execute function private.prevent_printing_hp_operator_removal();

create table if not exists public.printing_job_request_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null references public.printing_job_requests(id) on delete cascade,
  event_type text not null,
  from_status text,
  to_status text,
  actor_id uuid references auth.users(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);

create index if not exists printing_job_request_events_request_idx
  on public.printing_job_request_events (request_id, created_at desc);

create table if not exists public.printing_job_request_attachments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null references public.printing_job_requests(id) on delete cascade,
  storage_path text not null unique,
  file_name text not null check (length(btrim(file_name)) between 1 and 255),
  mime_type text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  file_size bigint not null check (file_size between 1 and 10485760),
  uploaded_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create index if not exists printing_job_request_attachments_request_idx
  on public.printing_job_request_attachments (request_id, created_at);

create or replace function private.printing_can_request(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text not in (
        'super_admin', 'owner', 'admin', 'lead_coordinator', 'hp_operator'
      )
  );
$$;

create or replace function private.printing_is_hp_operator(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select exists (
    select 1
    from public.organization_members member
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text = 'hp_operator'
  );
$$;

create or replace function private.printing_can_access(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.printing_can_request(p_organization_id)
    or private.printing_is_hp_operator(p_organization_id);
$$;

revoke all on function private.printing_can_request(uuid) from public, anon, authenticated;
grant execute on function private.printing_can_request(uuid) to authenticated;
revoke all on function private.printing_is_hp_operator(uuid) from public, anon, authenticated;
grant execute on function private.printing_is_hp_operator(uuid) to authenticated;
revoke all on function private.printing_can_access(uuid) from public, anon, authenticated;
grant execute on function private.printing_can_access(uuid) to authenticated;

alter table public.printing_form_settings enable row level security;
alter table public.printing_form_columns enable row level security;
alter table public.printing_unit_options enable row level security;
alter table public.printing_job_order_counters enable row level security;
alter table public.printing_job_requests enable row level security;
alter table public.printing_job_request_events enable row level security;
alter table public.printing_job_request_attachments enable row level security;

revoke all on public.printing_form_settings,
  public.printing_form_columns,
  public.printing_unit_options,
  public.printing_job_order_counters,
  public.printing_job_requests,
  public.printing_job_request_events,
  public.printing_job_request_attachments
from public, anon, authenticated;

grant select on public.printing_form_settings,
  public.printing_form_columns,
  public.printing_unit_options,
  public.printing_job_requests,
  public.printing_job_request_events,
  public.printing_job_request_attachments
to authenticated;

drop policy if exists "printing form settings: printing users read" on public.printing_form_settings;
create policy "printing form settings: printing users read"
on public.printing_form_settings for select to authenticated
using ((select private.printing_can_access(organization_id)));

drop policy if exists "printing columns: printing users read" on public.printing_form_columns;
create policy "printing columns: printing users read"
on public.printing_form_columns for select to authenticated
using ((select private.printing_can_access(organization_id)));

drop policy if exists "printing unit options: printing users read" on public.printing_unit_options;
create policy "printing unit options: printing users read"
on public.printing_unit_options for select to authenticated
using ((select private.printing_can_access(organization_id)));

drop policy if exists "printing requests: owner or HP Operator read" on public.printing_job_requests;
create policy "printing requests: owner or HP Operator read"
on public.printing_job_requests for select to authenticated
using (
  (select private.printing_can_access(organization_id))
  and (
    requested_by = (select auth.uid())
    or (
      (select private.printing_is_hp_operator(organization_id))
      and status <> 'draft'
    )
  )
);

drop policy if exists "printing events: request access read" on public.printing_job_request_events;
create policy "printing events: request access read"
on public.printing_job_request_events for select to authenticated
using (
  exists (
    select 1
    from public.printing_job_requests request
    where request.id = request_id
      and request.organization_id = printing_job_request_events.organization_id
      and (select private.printing_can_access(request.organization_id))
      and (
        request.requested_by = (select auth.uid())
        or (
          (select private.printing_is_hp_operator(request.organization_id))
          and request.status <> 'draft'
        )
      )
  )
);

drop policy if exists "printing attachments: request access read" on public.printing_job_request_attachments;
create policy "printing attachments: request access read"
on public.printing_job_request_attachments for select to authenticated
using (
  exists (
    select 1
    from public.printing_job_requests request
    where request.id = request_id
      and request.organization_id = printing_job_request_attachments.organization_id
      and (select private.printing_can_access(request.organization_id))
      and (
        request.requested_by = (select auth.uid())
        or (
          (select private.printing_is_hp_operator(request.organization_id))
          and request.status <> 'draft'
        )
      )
  )
);

create or replace function public.seed_printing_form_for_organization()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  insert into public.printing_form_settings (organization_id)
  values (new.id)
  on conflict (organization_id) do nothing;

  insert into public.printing_form_columns
    (organization_id, column_key, label, field_type, is_required, sort_order, is_active, is_system)
  values
    (new.id, 'description', 'Description', 'text', true, 10, true, true),
    (new.id, 'quantity', 'Qty', 'number', true, 20, true, true),
    (new.id, 'unit', 'Unit', 'dropdown', true, 30, true, true),
    (new.id, 'remarks', 'Remarks', 'text', false, 40, true, true)
  on conflict (organization_id, column_key) do nothing;

  insert into public.printing_unit_options
    (organization_id, unit_key, label, normalized_label, is_system)
  values
    (new.id, 'pc', 'pc', 'pc', true),
    (new.id, 'copy', 'Copy', 'copy', true),
    (new.id, 'set', 'Set', 'set', true),
    (new.id, 'sheet', 'Sheet', 'sheet', true),
    (new.id, 'roll', 'Roll', 'roll', true),
    (new.id, 'pack', 'Pack', 'pack', true),
    (new.id, 'box', 'Box', 'box', true),
    (new.id, 'bundle', 'Bundle', 'bundle', true),
    (new.id, 'linear_meter', 'Linear meter (m)', 'linear meter (m)', true),
    (new.id, 'square_meter', 'Square meter (m²)', 'square meter (m²)', true),
    (new.id, 'square_foot', 'Square foot (ft²)', 'square foot (ft²)', true),
    (new.id, 'job_lot', 'Job / Lot', 'job / lot', true)
  on conflict (organization_id, unit_key) do nothing;

  return new;
end;
$$;

revoke all on function public.seed_printing_form_for_organization() from public, anon, authenticated;
drop trigger if exists organizations_seed_printing_form on public.organizations;
create trigger organizations_seed_printing_form
after insert on public.organizations
for each row execute function public.seed_printing_form_for_organization();

insert into public.printing_form_settings (organization_id)
select organization.id
from public.organizations organization
on conflict (organization_id) do nothing;

insert into public.printing_form_columns
  (organization_id, column_key, label, field_type, is_required, sort_order, is_active, is_system)
select organization.id, seeded.column_key, seeded.label, seeded.field_type,
  seeded.is_required, seeded.sort_order, true, true
from public.organizations organization
cross join (
  values
    ('description', 'Description', 'text', true, 10),
    ('quantity', 'Qty', 'number', true, 20),
    ('unit', 'Unit', 'dropdown', true, 30),
    ('remarks', 'Remarks', 'text', false, 40)
) as seeded(column_key, label, field_type, is_required, sort_order)
on conflict (organization_id, column_key) do nothing;

insert into public.printing_unit_options
  (organization_id, unit_key, label, normalized_label, is_system)
select organization.id, seeded.unit_key, seeded.label, seeded.normalized_label, true
from public.organizations organization
cross join (
  values
    ('pc', 'pc', 'pc'),
    ('copy', 'Copy', 'copy'),
    ('set', 'Set', 'set'),
    ('sheet', 'Sheet', 'sheet'),
    ('roll', 'Roll', 'roll'),
    ('pack', 'Pack', 'pack'),
    ('box', 'Box', 'box'),
    ('bundle', 'Bundle', 'bundle'),
    ('linear_meter', 'Linear meter (m)', 'linear meter (m)'),
    ('square_meter', 'Square meter (m²)', 'square meter (m²)'),
    ('square_foot', 'Square foot (ft²)', 'square foot (ft²)'),
    ('job_lot', 'Job / Lot', 'job / lot')
) as seeded(unit_key, label, normalized_label)
on conflict (organization_id, unit_key) do nothing;

drop trigger if exists printing_form_settings_updated_at on public.printing_form_settings;
create trigger printing_form_settings_updated_at
before update on public.printing_form_settings
for each row execute function public.set_updated_at();

drop trigger if exists printing_form_columns_updated_at on public.printing_form_columns;
create trigger printing_form_columns_updated_at
before update on public.printing_form_columns
for each row execute function public.set_updated_at();

drop trigger if exists printing_job_requests_updated_at on public.printing_job_requests;
create trigger printing_job_requests_updated_at
before update on public.printing_job_requests
for each row execute function public.set_updated_at();

create or replace function public.get_printing_form_schema(
  p_organization_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_version integer;
begin
  if not private.printing_can_access(p_organization_id) then
    raise exception 'Printing access is required';
  end if;

  select version into v_version
  from public.printing_form_settings
  where organization_id = p_organization_id;

  return jsonb_build_object(
    'version', coalesce(v_version, 1),
    'columns', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'key', column_def.column_key,
          'label', column_def.label,
          'field_type', column_def.field_type,
          'is_required', column_def.is_required,
          'is_system', column_def.is_system,
          'options', column_def.options,
          'sort_order', column_def.sort_order
        )
        order by column_def.sort_order, column_def.created_at, column_def.id
      )
      from public.printing_form_columns column_def
      where column_def.organization_id = p_organization_id
        and column_def.is_active
    ), '[]'::jsonb),
    'unit_options', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'key', option.unit_key,
          'label', option.label,
          'is_system', option.is_system
        )
        order by option.is_system desc, option.label, option.id
      )
      from public.printing_unit_options option
      where option.organization_id = p_organization_id
        and option.is_active
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.create_printing_unit_option(
  p_organization_id uuid,
  p_label text
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_label text := btrim(coalesce(p_label, ''));
  v_normalized text;
  v_key text;
  v_option public.printing_unit_options%rowtype;
begin
  if not private.printing_can_request(p_organization_id) then
    raise exception 'Only Printing request users can add Unit options';
  end if;
  if length(v_label) not between 1 and 60 then
    raise exception 'Unit must be between 1 and 60 characters';
  end if;

  v_normalized := lower(regexp_replace(v_label, '\s+', ' ', 'g'));
  select * into v_option
  from public.printing_unit_options
  where organization_id = p_organization_id
    and normalized_label = v_normalized
  for update;

  if found then
    if not v_option.is_active then
      update public.printing_unit_options
      set is_active = true,
          label = v_label
      where id = v_option.id;
      v_option.is_active := true;
      v_option.label := v_label;
    end if;
  else
    v_key := 'custom_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);
    insert into public.printing_unit_options (
      organization_id, unit_key, label, normalized_label, is_system, created_by
    ) values (
      p_organization_id, v_key, v_label, v_normalized, false, (select auth.uid())
    ) returning * into v_option;
  end if;

  return jsonb_build_object(
    'key', v_option.unit_key,
    'label', v_option.label,
    'is_system', v_option.is_system
  );
end;
$$;

create or replace function public.update_printing_form_schema(
  p_organization_id uuid,
  p_expected_version integer,
  p_columns jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_column jsonb;
  v_key text;
  v_label text;
  v_type text;
  v_required boolean;
  v_options jsonb;
  v_index integer := 0;
  v_keys text[] := array[]::text[];
  v_current_version integer;
  v_existing_field_type text;
  v_existing_required boolean;
  v_existing_is_system boolean;
begin
  if not private.printing_can_request(p_organization_id) then
    raise exception 'Only Printing request users can edit the form table';
  end if;
  if jsonb_typeof(p_columns) <> 'array' or jsonb_array_length(p_columns) < 1 then
    raise exception 'Keep at least one active Product Specifications column';
  end if;
  if jsonb_array_length(p_columns) > 50 then
    raise exception 'The Product Specifications table can have at most 50 columns';
  end if;

  select version into v_current_version
  from public.printing_form_settings
  where organization_id = p_organization_id
  for update;
  if not found then
    insert into public.printing_form_settings (organization_id)
    values (p_organization_id)
    on conflict (organization_id) do nothing;
    select version into v_current_version
    from public.printing_form_settings
    where organization_id = p_organization_id
    for update;
  end if;
  if p_expected_version is not null and v_current_version <> p_expected_version then
    raise exception 'The form table changed while you were editing it. Reload and try again.';
  end if;

  for v_column in select value from jsonb_array_elements(p_columns) loop
    v_index := v_index + 1;
    v_key := lower(btrim(coalesce(v_column->>'key', '')));
    v_label := btrim(coalesce(v_column->>'label', ''));
    v_type := lower(btrim(coalesce(v_column->>'field_type', 'text')));
    v_required := (v_column->>'is_required') = 'true';
    v_options := case
      when v_type = 'dropdown' then coalesce(v_column->'options', '[]'::jsonb)
      else '[]'::jsonb
    end;

    if v_key !~ '^[a-z][a-z0-9_]{0,63}$' then
      raise exception 'Column keys must contain lowercase letters, numbers, and underscores only';
    end if;
    if v_key = any(v_keys) then
      raise exception 'Column keys must be unique';
    end if;
    v_keys := array_append(v_keys, v_key);

    v_existing_field_type := null;
    v_existing_required := null;
    v_existing_is_system := false;
    select column_def.field_type, column_def.is_required, column_def.is_system
    into v_existing_field_type, v_existing_required, v_existing_is_system
    from public.printing_form_columns column_def
    where column_def.organization_id = p_organization_id
      and column_def.column_key = v_key;

    if v_existing_is_system then
      if v_type <> v_existing_field_type then
        raise exception 'Built-in Product Specifications columns cannot change type';
      end if;
      if v_required is distinct from v_existing_required then
        raise exception 'Built-in Product Specifications columns cannot change required status';
      end if;
    end if;

    if length(v_label) not between 1 and 80 then
      raise exception 'Column names must be between 1 and 80 characters';
    end if;
    if v_type not in ('text', 'number', 'dropdown') then
      raise exception 'Unsupported Product Specifications column type';
    end if;
    if v_key = 'quantity' and v_type <> 'number' then
      raise exception 'Quantity must remain a Number column';
    end if;
    if v_key = 'unit' and v_type <> 'dropdown' then
      raise exception 'Unit must remain a Dropdown column';
    end if;
    if jsonb_typeof(v_options) <> 'array' or jsonb_array_length(v_options) > 100 then
      raise exception 'Dropdown options must be an array with at most 100 options';
    end if;

    insert into public.printing_form_columns (
      organization_id, column_key, label, field_type, is_required,
      options, sort_order, is_active, updated_by
    ) values (
      p_organization_id, v_key, v_label, v_type, v_required,
      v_options, v_index * 10, true, (select auth.uid())
    )
    on conflict (organization_id, column_key)
    do update set
      label = excluded.label,
      field_type = excluded.field_type,
      is_required = excluded.is_required,
      options = excluded.options,
      sort_order = excluded.sort_order,
      is_active = true,
      updated_by = excluded.updated_by,
      updated_at = now();
  end loop;

  if exists (
    select 1
    from public.printing_form_columns column_def
    where column_def.organization_id = p_organization_id
      and column_def.is_system
      and column_def.column_key <> all(v_keys)
  ) then
    raise exception 'Built-in Product Specifications columns cannot be removed';
  end if;

  update public.printing_form_columns
  set is_active = false,
      updated_by = (select auth.uid()),
      updated_at = now()
  where organization_id = p_organization_id
    and column_key <> all(v_keys)
    and is_active;

  update public.printing_form_settings
  set version = v_current_version + 1,
      updated_by = (select auth.uid()),
      updated_at = now()
  where organization_id = p_organization_id;

  return public.get_printing_form_schema(p_organization_id);
end;
$$;

create or replace function private.validate_printing_product_rows(
  p_organization_id uuid,
  p_product_rows jsonb,
  p_schema jsonb
)
returns text
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_row jsonb;
  v_values jsonb;
  v_column jsonb;
  v_key text;
  v_value text;
  v_type text;
  v_has_value boolean;
  v_has_row boolean := false;
begin
  if jsonb_typeof(p_product_rows) <> 'array' then
    return 'Product Specifications rows are invalid';
  end if;

  for v_row in select value from jsonb_array_elements(p_product_rows) loop
    v_values := v_row->'values';
    if jsonb_typeof(v_values) <> 'object' then
      continue;
    end if;
    v_has_value := false;

    for v_column in select value from jsonb_array_elements(p_schema) loop
      if coalesce((v_column->>'is_active')::boolean, true) then
        v_key := v_column->>'key';
        v_value := nullif(btrim(coalesce(v_values->>v_key, '')), '');
        if v_value is not null then
          v_has_value := true;
        end if;
      end if;
    end loop;

    if not v_has_value then
      continue;
    end if;
    v_has_row := true;

    for v_column in select value from jsonb_array_elements(p_schema) loop
      if not coalesce((v_column->>'is_active')::boolean, true) then
        continue;
      end if;
      v_key := v_column->>'key';
      v_value := nullif(btrim(coalesce(v_values->>v_key, '')), '');
      if (v_column->>'is_required') = 'true' and v_value is null then
        return format('Complete the %s field in every product row', coalesce(v_column->>'label', v_key));
      end if;
      if v_value is null then
        continue;
      end if;

      v_type := v_column->>'field_type';
      if v_type = 'number' and v_value !~ '^[0-9]+([.][0-9]+)?$' then
        return format('%s must be a positive number', coalesce(v_column->>'label', v_key));
      end if;
      if v_key = 'quantity' and v_value::numeric <= 0 then
        return 'Quantity must be greater than zero';
      end if;
      if v_type = 'dropdown' and v_key = 'unit' and not exists (
        select 1
        from public.printing_unit_options option
        where option.organization_id = p_organization_id
          and option.unit_key = v_value
          and option.is_active
      ) then
        return 'Choose a valid Unit option';
      end if;
      if v_type = 'dropdown' and v_key <> 'unit' and not exists (
        select 1
        from jsonb_array_elements_text(coalesce(v_column->'options', '[]'::jsonb)) option(value)
        where option.value = v_value
      ) then
        return format('Choose a valid %s option', coalesce(v_column->>'label', v_key));
      end if;
    end loop;
  end loop;

  if not v_has_row then
    return 'Complete at least one Product Specifications row before submitting';
  end if;
  return null;
end;
$$;

revoke all on function private.validate_printing_product_rows(uuid, jsonb, jsonb)
from public, anon, authenticated;

create or replace function private.allocate_printing_job_order_no(
  p_organization_id uuid
)
returns text
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_year integer := extract(year from timezone('Asia/Manila', clock_timestamp()))::integer;
  v_number integer;
begin
  insert into public.printing_job_order_counters (organization_id, order_year, next_number)
  values (p_organization_id, v_year, 1)
  on conflict (organization_id, order_year)
  do update set next_number = public.printing_job_order_counters.next_number + 1
  returning next_number into v_number;

  return format('JO-%s-%s', v_year, lpad(v_number::text, 4, '0'));
end;
$$;

revoke all on function private.allocate_printing_job_order_no(uuid)
from public, anon, authenticated;

create or replace function public.save_printing_job_request(
  p_organization_id uuid,
  p_request_id uuid default null,
  p_client_name text default null,
  p_company_name text default null,
  p_contact_number text default null,
  p_delivery_address text default null,
  p_product_rows jsonb default '[]'::jsonb,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_schema jsonb;
  v_event_type text;
  v_actor uuid := (select auth.uid());
  v_requester_name text;
  v_job_order_no text;
begin
  if not private.printing_can_request(p_organization_id) then
    raise exception 'Only Printing request users can create job orders';
  end if;
  if jsonb_typeof(coalesce(p_product_rows, '[]'::jsonb)) <> 'array' then
    raise exception 'Product Specifications rows are invalid';
  end if;

  if p_request_id is null then
    select coalesce(
      (select jsonb_agg(
        jsonb_build_object(
          'key', column_def.column_key,
          'label', column_def.label,
          'field_type', column_def.field_type,
          'is_required', column_def.is_required,
          'is_system', column_def.is_system,
          'options', column_def.options,
          'sort_order', column_def.sort_order,
          'is_active', column_def.is_active
        )
        order by column_def.sort_order, column_def.created_at, column_def.id
      )
      from public.printing_form_columns column_def
      where column_def.organization_id = p_organization_id
        and column_def.is_active), '[]'::jsonb)
    into v_schema;

    select coalesce(nullif(btrim(profile.full_name), ''), v_actor::text)
    into v_requester_name
    from public.profiles profile
    where profile.id = v_actor;

    v_job_order_no := private.allocate_printing_job_order_no(p_organization_id);

    insert into public.printing_job_requests (
      organization_id, requested_by, requester_name,
      client_name, company_name, contact_number, delivery_address,
      product_rows, form_schema_snapshot, notes, status, job_order_no
    ) values (
      p_organization_id, v_actor, coalesce(v_requester_name, v_actor::text),
      nullif(btrim(coalesce(p_client_name, '')), ''),
      nullif(btrim(coalesce(p_company_name, '')), ''),
      nullif(btrim(coalesce(p_contact_number, '')), ''),
      nullif(btrim(coalesce(p_delivery_address, '')), ''),
      coalesce(p_product_rows, '[]'::jsonb), v_schema,
      nullif(btrim(coalesce(p_notes, '')), ''), 'draft', v_job_order_no
    ) returning * into v_request;
    v_event_type := 'created';
  else
    select * into v_request
    from public.printing_job_requests
    where id = p_request_id
    for update;
    if not found then
      raise exception 'Printing Job Order not found';
    end if;
    if v_request.requested_by <> v_actor then
      raise exception 'Only the requestor can edit this Job Order';
    end if;
    if v_request.status not in ('draft', 'revision_requested') then
      raise exception 'Only a draft or revision-requested Job Order can be edited';
    end if;
    if v_request.organization_id <> p_organization_id then
      raise exception 'This Job Order belongs to a different organization';
    end if;

    if v_request.job_order_no is null then
      v_request.job_order_no := private.allocate_printing_job_order_no(v_request.organization_id);
    end if;

    update public.printing_job_requests
    set job_order_no = v_request.job_order_no,
        client_name = nullif(btrim(coalesce(p_client_name, '')), ''),
        company_name = nullif(btrim(coalesce(p_company_name, '')), ''),
        contact_number = nullif(btrim(coalesce(p_contact_number, '')), ''),
        delivery_address = nullif(btrim(coalesce(p_delivery_address, '')), ''),
        product_rows = coalesce(p_product_rows, '[]'::jsonb),
        notes = nullif(btrim(coalesce(p_notes, '')), ''),
        updated_at = now()
    where id = p_request_id
    returning * into v_request;
    v_event_type := case when v_request.status = 'revision_requested' then 'edited_revision' else 'saved' end;
  end if;

  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id
  ) values (
    v_request.organization_id, v_request.id, v_event_type,
    case when v_event_type = 'created' then null else v_request.status end,
    v_request.status, v_actor
  );

  return jsonb_build_object(
    'id', v_request.id,
    'job_order_no', v_request.job_order_no,
    'status', v_request.status,
    'form_schema_snapshot', v_request.form_schema_snapshot
  );
end;
$$;

create or replace function public.submit_printing_job_request(
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_error text;
  v_actor uuid := (select auth.uid());
begin
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_can_request(v_request.organization_id)
     or v_request.requested_by <> v_actor then
    raise exception 'Only the requestor can submit this Job Order';
  end if;
  if v_request.status not in ('draft', 'revision_requested') then
    raise exception 'Only a draft or revision-requested Job Order can be submitted';
  end if;
  if not exists (
    select 1
    from public.organization_members member
    where member.organization_id = v_request.organization_id
      and member.role::text = 'hp_operator'
  ) then
    raise exception 'Assign an HP Operator before submitting this Job Order';
  end if;
  if nullif(btrim(coalesce(v_request.client_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.company_name, '')), '') is null
     or nullif(btrim(coalesce(v_request.contact_number, '')), '') is null
     or nullif(btrim(coalesce(v_request.delivery_address, '')), '') is null then
    raise exception 'Complete all Client Information fields before submitting';
  end if;

  v_error := private.validate_printing_product_rows(
    v_request.organization_id,
    v_request.product_rows,
    v_request.form_schema_snapshot
  );
  if v_error is not null then
    raise exception using message = v_error;
  end if;

  if v_request.job_order_no is null then
    v_request.job_order_no := private.allocate_printing_job_order_no(v_request.organization_id);
  end if;

  update public.printing_job_requests
  set job_order_no = v_request.job_order_no,
      status = 'pending_review',
      submitted_at = now(),
      reviewed_by = null,
      reviewed_at = null,
      review_note = null,
      cancelled_at = null,
      updated_at = now()
  where id = p_request_id;

  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id
  ) values (
    v_request.organization_id, p_request_id, 'submitted',
    v_request.status, 'pending_review', v_actor
  );

  return jsonb_build_object(
    'id', p_request_id,
    'job_order_no', v_request.job_order_no,
    'status', 'pending_review'
  );
end;
$$;

create or replace function public.cancel_printing_job_draft(
  p_request_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_actor uuid := (select auth.uid());
begin
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_can_request(v_request.organization_id)
     or v_request.requested_by <> v_actor then
    raise exception 'Only the requestor can cancel this draft';
  end if;
  if v_request.status <> 'draft' then
    raise exception 'Only drafts can be cancelled';
  end if;

  update public.printing_job_requests
  set status = 'cancelled', cancelled_at = now(), updated_at = now()
  where id = p_request_id;
  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id
  ) values (
    v_request.organization_id, p_request_id, 'cancelled', 'draft', 'cancelled', v_actor
  );
end;
$$;

create or replace function public.review_printing_job_request(
  p_request_id uuid,
  p_decision text,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_actor uuid := (select auth.uid());
  v_next_status text;
begin
  if p_decision not in ('approved', 'revision_requested') then
    raise exception 'Use Approve or Request Revision for Printing Job Orders';
  end if;
  if p_decision = 'revision_requested' and (v_note is null or length(v_note) > 2000) then
    raise exception 'A revision note between 1 and 2000 characters is required';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if not private.printing_is_hp_operator(v_request.organization_id) then
    raise exception 'Only the HP Operator can review Printing Job Orders';
  end if;
  if v_request.status <> 'pending_review' then
    raise exception 'Only a pending Printing Job Order can be reviewed';
  end if;

  v_next_status := p_decision;
  update public.printing_job_requests
  set status = v_next_status,
      reviewed_by = v_actor,
      reviewed_at = now(),
      review_note = v_note,
      updated_at = now()
  where id = p_request_id;

  insert into public.printing_job_request_events (
    organization_id, request_id, event_type, from_status, to_status, actor_id, note
  ) values (
    v_request.organization_id, p_request_id, p_decision,
    'pending_review', v_next_status, v_actor, v_note
  );
end;
$$;

create or replace function public.register_printing_job_attachment(
  p_organization_id uuid,
  p_request_id uuid,
  p_storage_path text,
  p_file_name text,
  p_mime_type text,
  p_file_size bigint
)
returns uuid
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_request public.printing_job_requests%rowtype;
  v_actor uuid := (select auth.uid());
  v_attachment_id uuid;
begin
  if not private.printing_can_request(p_organization_id) then
    raise exception 'Only Printing request users can add attachments';
  end if;
  select * into v_request
  from public.printing_job_requests
  where id = p_request_id
    and organization_id = p_organization_id
    and requested_by = v_actor
  for update;
  if not found then
    raise exception 'Printing Job Order not found';
  end if;
  if v_request.status not in ('draft', 'revision_requested') then
    raise exception 'Attachments can only be changed while the request is editable';
  end if;
  if p_mime_type not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
     or p_file_size not between 1 and 10485760 then
    raise exception 'Attachments must be PDF, JPG, PNG, or WebP files up to 10 MB';
  end if;
  if split_part(p_storage_path, '/', 1) <> p_organization_id::text
     or split_part(p_storage_path, '/', 2) <> p_request_id::text
     or not exists (
       select 1 from storage.objects object
       where object.bucket_id = 'printing-job-attachments'
         and object.name = p_storage_path
     ) then
    raise exception 'The uploaded attachment is not registered for this Job Order';
  end if;

  insert into public.printing_job_request_attachments (
    organization_id, request_id, storage_path, file_name, mime_type, file_size, uploaded_by
  ) values (
    p_organization_id, p_request_id, p_storage_path, btrim(p_file_name),
    p_mime_type, p_file_size, v_actor
  ) returning id into v_attachment_id;
  return v_attachment_id;
end;
$$;

create or replace function public.delete_printing_job_attachment(
  p_attachment_id uuid
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_attachment public.printing_job_request_attachments%rowtype;
begin
  select attachment.* into v_attachment
  from public.printing_job_request_attachments attachment
  join public.printing_job_requests request
    on request.id = attachment.request_id
   and request.organization_id = attachment.organization_id
  where attachment.id = p_attachment_id
    and request.requested_by = (select auth.uid())
    and request.status in ('draft', 'revision_requested')
    and private.printing_can_request(request.organization_id)
  for update;
  if not found then
    raise exception 'This attachment cannot be removed';
  end if;

  delete from storage.objects
  where bucket_id = 'printing-job-attachments'
    and name = v_attachment.storage_path;
  delete from public.printing_job_request_attachments
  where id = p_attachment_id;
end;
$$;

revoke execute on function public.get_printing_form_schema(uuid) from public, anon;
grant execute on function public.get_printing_form_schema(uuid) to authenticated;
revoke execute on function public.create_printing_unit_option(uuid, text) from public, anon;
grant execute on function public.create_printing_unit_option(uuid, text) to authenticated;
revoke execute on function public.update_printing_form_schema(uuid, integer, jsonb) from public, anon;
grant execute on function public.update_printing_form_schema(uuid, integer, jsonb) to authenticated;
revoke execute on function public.save_printing_job_request(uuid, uuid, text, text, text, text, jsonb, text) from public, anon;
grant execute on function public.save_printing_job_request(uuid, uuid, text, text, text, text, jsonb, text) to authenticated;
revoke execute on function public.submit_printing_job_request(uuid) from public, anon;
grant execute on function public.submit_printing_job_request(uuid) to authenticated;
revoke execute on function public.cancel_printing_job_draft(uuid) from public, anon;
grant execute on function public.cancel_printing_job_draft(uuid) to authenticated;
revoke execute on function public.review_printing_job_request(uuid, text, text) from public, anon;
grant execute on function public.review_printing_job_request(uuid, text, text) to authenticated;
revoke execute on function public.register_printing_job_attachment(uuid, uuid, text, text, text, bigint) from public, anon;
grant execute on function public.register_printing_job_attachment(uuid, uuid, text, text, text, bigint) to authenticated;
revoke execute on function public.delete_printing_job_attachment(uuid) from public, anon;
grant execute on function public.delete_printing_job_attachment(uuid) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'printing-job-attachments',
  'printing-job-attachments',
  false,
  10485760,
  array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = false,
    file_size_limit = 10485760,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "printing attachments: authorized read" on storage.objects;
create policy "printing attachments: authorized read"
on storage.objects for select to authenticated
using (
  bucket_id = 'printing-job-attachments'
  and exists (
    select 1
    from public.printing_job_requests request
    where request.organization_id::text = split_part(name, '/', 1)
      and request.id::text = split_part(name, '/', 2)
      and private.printing_can_access(request.organization_id)
      and (
        request.requested_by = (select auth.uid())
        or (
          private.printing_is_hp_operator(request.organization_id)
          and request.status <> 'draft'
        )
      )
  )
);

drop policy if exists "printing attachments: requester upload" on storage.objects;
create policy "printing attachments: requester upload"
on storage.objects for insert to authenticated
with check (
  bucket_id = 'printing-job-attachments'
  and name ~* '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+\.(pdf|jpg|jpeg|png|webp)$'
  and exists (
    select 1
    from public.printing_job_requests request
    where request.organization_id::text = split_part(name, '/', 1)
      and request.id::text = split_part(name, '/', 2)
      and request.requested_by = (select auth.uid())
      and request.status in ('draft', 'revision_requested')
      and private.printing_can_request(request.organization_id)
  )
);

drop policy if exists "printing attachments: requester delete" on storage.objects;
create policy "printing attachments: requester delete"
on storage.objects for delete to authenticated
using (
  bucket_id = 'printing-job-attachments'
  and exists (
    select 1
    from public.printing_job_requests request
    where request.organization_id::text = split_part(name, '/', 1)
      and request.id::text = split_part(name, '/', 2)
      and request.requested_by = (select auth.uid())
      and request.status in ('draft', 'revision_requested')
      and private.printing_can_request(request.organization_id)
  )
);

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'printing_form_settings') then
    alter publication supabase_realtime add table public.printing_form_settings;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'printing_form_columns') then
    alter publication supabase_realtime add table public.printing_form_columns;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'printing_unit_options') then
    alter publication supabase_realtime add table public.printing_unit_options;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'printing_job_requests') then
    alter publication supabase_realtime add table public.printing_job_requests;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'printing_job_request_events') then
    alter publication supabase_realtime add table public.printing_job_request_events;
  end if;
end;
$$;

-- Keep the new HP Operator role isolated from unrelated workspace capabilities.
create or replace function public.update_super_admin_managed_user_access(
  p_organization_id uuid,
  p_user_id uuid,
  p_actor_user_id uuid,
  p_role public.member_role,
  p_revised_finance_enabled boolean,
  p_production_approval_enabled boolean,
  p_production_operations_enabled boolean
)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_now timestamptz := now();
begin
  if (select auth.uid()) is not null
    and (select auth.uid()) <> p_actor_user_id then
    raise exception 'The access change actor does not match the authenticated user';
  end if;
  if not exists (
    select 1
    from public.organization_members actor
    where actor.organization_id = p_organization_id
      and actor.user_id = p_actor_user_id
      and actor.role::text = 'super_admin'
  ) then
    raise exception 'Only the Super Admin can change workspace access';
  end if;
  if p_user_id = p_actor_user_id then
    raise exception 'The Super Admin account cannot be changed here';
  end if;
  if p_role::text = 'super_admin' then
    raise exception 'The Super Admin role cannot be assigned here';
  end if;
  if p_production_approval_enabled and p_role::text <> 'sales_pricing_officer' then
    raise exception 'Production approval can only be assigned to a Sales & Pricing Officer';
  end if;
  if p_revised_finance_enabled and p_role::text <> 'sales_pricing_officer' then
    raise exception 'Revised Finance access can only be assigned to a Sales & Pricing Officer';
  end if;
  if p_role::text = 'hp_operator'
    and (p_revised_finance_enabled or p_production_approval_enabled or p_production_operations_enabled) then
    raise exception 'An HP Operator can only access the Printing workspace';
  end if;

  update public.organization_members member
  set role = p_role
  where member.organization_id = p_organization_id
    and member.user_id = p_user_id;
  if not found then
    raise exception 'This user is not assigned to this workspace';
  end if;

  if p_role::text = 'hp_operator' then
    delete from public.organization_member_capabilities capability
    where capability.organization_id = p_organization_id
      and capability.user_id = p_user_id
      and capability.capability = 'supplier_list_manager';
  end if;

  if p_role::text <> 'sales_pricing_officer' then
    delete from public.pricing_officer_project_types assignment
    where assignment.organization_id = p_organization_id
      and assignment.pricing_officer_user_id = p_user_id;
  end if;

  if p_revised_finance_enabled then
    insert into public.organization_member_capabilities (
      organization_id, user_id, capability, granted_by
    ) values (
      p_organization_id, p_user_id, 'revised_finance', p_actor_user_id
    )
    on conflict (organization_id, user_id, capability)
    do update set granted_by = excluded.granted_by;
  else
    delete from public.organization_member_capabilities capability
    where capability.organization_id = p_organization_id
      and capability.user_id = p_user_id
      and capability.capability = 'revised_finance';
  end if;

  if p_production_approval_enabled then
    insert into public.production_approval_permissions (
      organization_id, user_id, is_active, granted_by, granted_at,
      revoked_by, revoked_at, updated_at
    ) values (
      p_organization_id, p_user_id, true, p_actor_user_id, v_now,
      null, null, v_now
    )
    on conflict (organization_id, user_id)
    do update set
      is_active = true,
      granted_by = excluded.granted_by,
      granted_at = excluded.granted_at,
      revoked_by = null,
      revoked_at = null,
      updated_at = excluded.updated_at;
  else
    update public.production_approval_permissions permission
    set is_active = false,
        revoked_by = p_actor_user_id,
        revoked_at = v_now,
        updated_at = v_now
    where permission.organization_id = p_organization_id
      and permission.user_id = p_user_id;
  end if;

  if p_production_operations_enabled then
    insert into public.production_operations_permissions (
      organization_id, user_id, is_active, granted_by, granted_at,
      revoked_by, revoked_at, updated_at
    ) values (
      p_organization_id, p_user_id, true, p_actor_user_id, v_now,
      null, null, v_now
    )
    on conflict (organization_id, user_id)
    do update set
      is_active = true,
      granted_by = excluded.granted_by,
      granted_at = excluded.granted_at,
      revoked_by = null,
      revoked_at = null,
      updated_at = excluded.updated_at;
  else
    update public.production_operations_permissions permission
    set is_active = false,
        revoked_by = p_actor_user_id,
        revoked_at = v_now,
        updated_at = v_now
    where permission.organization_id = p_organization_id
      and permission.user_id = p_user_id;
  end if;
end;
$$;

revoke all on function public.update_super_admin_managed_user_access(
  uuid, uuid, uuid, public.member_role, boolean, boolean, boolean
) from public, anon, authenticated;
grant execute on function public.update_super_admin_managed_user_access(
  uuid, uuid, uuid, public.member_role, boolean, boolean, boolean
) to service_role;

commit;
