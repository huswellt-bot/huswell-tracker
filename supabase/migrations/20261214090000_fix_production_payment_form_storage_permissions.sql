-- Allow the production payment-form Storage policies to inspect only the
-- columns they need without exposing the full table or granting write access.

begin;

revoke all on public.production_payment_forms from public, anon, authenticated;
grant select (
  organization_id,
  id,
  requested_by,
  status,
  pdf_storage_path
)
on public.production_payment_forms to authenticated;

drop policy if exists "production payment forms: storage requester select"
  on public.production_payment_forms;
create policy "production payment forms: storage requester select"
on public.production_payment_forms for select to authenticated
using (
  requested_by = (select auth.uid())
  and status = 'awaiting_pdf'
  and pdf_storage_path is null
);

drop policy if exists "production payment forms: storage authorized select"
  on public.production_payment_forms;
create policy "production payment forms: storage authorized select"
on public.production_payment_forms for select to authenticated
using (
  pdf_storage_path is not null
  and private.can_view_production(organization_id)
);

commit;
