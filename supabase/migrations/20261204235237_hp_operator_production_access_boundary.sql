-- Keep the HP Operator boundary closed even when an older capability or
-- permission row was left active during a role transition.

begin;

create or replace function private.can_view_production(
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
      and member.role::text <> 'hp_operator'
      and (
        member.role::text = any (array['super_admin', 'owner', 'admin', 'accountant'])
        or exists (
          select 1
          from public.organization_member_capabilities capability
          where capability.organization_id = member.organization_id
            and capability.user_id = member.user_id
            and capability.capability::text = 'revised_finance'
        )
        or exists (
          select 1
          from public.production_operations_permissions permission
          where permission.organization_id = member.organization_id
            and permission.user_id = member.user_id
            and permission.is_active
        )
      )
  );
$$;

revoke all on function private.can_view_production(uuid) from public, anon;
grant execute on function private.can_view_production(uuid) to authenticated;

create or replace function private.has_production_operations(
  p_organization_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = public, private
as $$
  select private.has_general_manager_role(p_organization_id)
  or exists (
    select 1
    from public.organization_members member
    join public.production_operations_permissions permission
      on permission.organization_id = member.organization_id
     and permission.user_id = member.user_id
     and permission.is_active
    where member.organization_id = p_organization_id
      and member.user_id = (select auth.uid())
      and member.role::text <> all (array['super_admin', 'owner', 'admin', 'accountant', 'hp_operator'])
      and not exists (
        select 1
        from public.organization_member_capabilities capability
        where capability.organization_id = member.organization_id
          and capability.user_id = member.user_id
          and capability.capability::text = 'revised_finance'
      )
  );
$$;

revoke all on function private.has_production_operations(uuid) from public, anon;
grant execute on function private.has_production_operations(uuid) to authenticated;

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
      and tablename = 'finance_revised_transactions'
  ) then
    alter publication supabase_realtime add table public.finance_revised_transactions;
  end if;
end;
$$;

commit;
