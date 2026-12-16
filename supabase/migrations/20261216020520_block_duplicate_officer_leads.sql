-- Officers cannot add a lead that already exists in their organization.
-- Matching mirrors the Excel import: email, then phone (digits only), then
-- contact person + company only when both email and phone are empty.
-- Existing duplicates are left untouched; only new officer inserts are checked.

create or replace function private.lead_duplicate_match(
  p_organization_id uuid,
  p_email text,
  p_phone text,
  p_contact_name text,
  p_client_name text
)
returns text
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_phone text := nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g'), '');
  v_name_key text;
begin
  if p_organization_id is null then
    return null;
  end if;

  if v_email is not null and exists (
    select 1 from public.leads existing
    where existing.organization_id = p_organization_id
      and lower(btrim(coalesce(existing.email, ''))) = v_email
  ) then
    return 'email';
  end if;

  if v_phone is not null and exists (
    select 1 from public.leads existing
    where existing.organization_id = p_organization_id
      and regexp_replace(coalesce(existing.phone, ''), '[^0-9]', '', 'g') = v_phone
  ) then
    return 'phone';
  end if;

  if v_email is null and v_phone is null
     and nullif(btrim(coalesce(p_contact_name, '')), '') is not null then
    v_name_key :=
      lower(regexp_replace(btrim(coalesce(p_contact_name, '')), '[[:space:]]+', ' ', 'g'))
      || '|'
      || lower(regexp_replace(btrim(coalesce(p_client_name, '')), '[[:space:]]+', ' ', 'g'));
    if exists (
      select 1 from public.leads existing
      where existing.organization_id = p_organization_id
        and lower(regexp_replace(btrim(coalesce(existing.contact_name, '')), '[[:space:]]+', ' ', 'g'))
          || '|'
          || lower(regexp_replace(btrim(coalesce(existing.client_name, '')), '[[:space:]]+', ' ', 'g')) = v_name_key
    ) then
      return 'name';
    end if;
  end if;

  return null;
end;
$$;

revoke all on function private.lead_duplicate_match(uuid, text, text, text, text) from public, anon, authenticated;

create or replace function public.check_duplicate_lead(
  p_organization_id uuid,
  p_email text default null,
  p_phone text default null,
  p_contact_name text default null,
  p_client_name text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, private
as $$
declare
  v_match text;
begin
  -- Only officers are subject to the rule, so only they get an answer.
  if (select auth.uid()) is null
     or not private.has_text_role(p_organization_id, array['project_manager']) then
    return jsonb_build_object('duplicate', false, 'matched_on', null);
  end if;

  v_match := private.lead_duplicate_match(
    p_organization_id, p_email, p_phone, p_contact_name, p_client_name
  );
  return jsonb_build_object('duplicate', v_match is not null, 'matched_on', v_match);
end;
$$;

revoke all on function public.check_duplicate_lead(uuid, text, text, text, text) from public, anon;
grant execute on function public.check_duplicate_lead(uuid, text, text, text, text) to authenticated;

create or replace function public.block_duplicate_officer_lead()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_match text;
begin
  if (select auth.uid()) is null
     or coalesce(new.lead_source, 'manual') <> 'manual'
     or not private.has_text_role(new.organization_id, array['project_manager']) then
    return new;
  end if;

  -- Serialize officer inserts per organization so two simultaneous adds of
  -- the same lead cannot both pass the check.
  perform pg_advisory_xact_lock(hashtextextended('officer-lead-duplicate:' || new.organization_id::text, 0));

  v_match := private.lead_duplicate_match(
    new.organization_id, new.email, new.phone, new.contact_name, new.client_name
  );
  if v_match is not null then
    raise exception using
      errcode = 'P0001',
      message = case v_match
        when 'email' then 'A lead with this email already exists.'
        when 'phone' then 'A lead with this contact number already exists.'
        else 'A lead with this contact person and company already exists.'
      end,
      hint = 'duplicate_lead:' || v_match;
  end if;

  return new;
end;
$$;

revoke all on function public.block_duplicate_officer_lead() from public, anon, authenticated;

drop trigger if exists leads_block_duplicate_officer_lead on public.leads;
create trigger leads_block_duplicate_officer_lead
before insert on public.leads
for each row execute function public.block_duplicate_officer_lead();
