-- Apply after the code of 20270102100000 is live. Officers could reopen an
-- approved Price Quotation without the General Manager; now they must ask.

begin;

create or replace function public.begin_price_quotation_revision(p_quotation_id uuid)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
begin
  raise exception 'Refresh the page, then use Request revision. The General Manager must accept it first';
end;
$$;

-- Covers every other way to change the status directly.
create or replace function private.guard_price_quotation_reopening()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
begin
  if (select auth.uid()) is not null
    and not private.has_text_role(new.organization_id, array['super_admin', 'owner', 'admin']) then
    raise exception 'Only the General Manager can reopen an approved Price Quotation';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_price_quotation_reopening() from public, anon, authenticated;

drop trigger if exists price_quotation_reopening_guard on public.quotations;
create trigger price_quotation_reopening_guard
before update of status on public.quotations
for each row
when (
  old.document_type = 'price_quotation'
  and old.status::text = 'approved'
  and new.status::text = 'needs_revision'
)
execute function private.guard_price_quotation_reopening();

commit;
