-- REVIEW ONLY: apply before releasing the corresponding application changes.
-- Existing invoice_number values and unconfigured companies stay unchanged.
begin;
alter table public.invoices add column if not exists invoice_reference text;
create unique index if not exists invoices_account_reference_idx
  on public.invoices(account_id, invoice_reference) where invoice_reference is not null;

create table if not exists public.invoice_sequences (
  account_id uuid primary key references public.accounts(id) on delete cascade,
  prefix text not null check (prefix ~ '^[A-Z0-9-]{1,16}$'),
  last_number bigint not null default 0 check (last_number >= 0)
);
alter table public.invoice_sequences enable row level security;
revoke all on public.invoice_sequences from public, anon, authenticated;
grant select, insert, update on public.invoice_sequences to service_role;

create schema if not exists private;
revoke all on schema private from public;
create or replace function private.assign_invoice_reference()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  next_number bigint;
  company_prefix text;
begin
  -- Only a table trigger can invoke this function. Check authorization again
  -- because the counter update itself runs with the function owner's rights.
  if session_user <> 'postgres'
     and coalesce(auth.jwt()->>'role', '') <> 'service_role'
     and not exists (
       select 1 from public.profiles p where p.id = auth.uid() and p.is_active
         and (p.role = 'super_admin' or (p.account_id = new.account_id and p.role in ('owner','manager')))
     ) then
    raise exception 'Invoice access denied' using errcode = '42501';
  end if;
  if TG_OP = 'UPDATE' then
    if new.account_id is distinct from old.account_id
       or new.invoice_number is distinct from old.invoice_number
       or new.invoice_reference is distinct from old.invoice_reference then
      raise exception 'Invoice company and number cannot be changed';
    end if;
    return new;
  end if;
  -- UPDATE locks the company's counter row, including concurrent inserts.
  update public.invoice_sequences set last_number = last_number + 1
    where account_id = new.account_id
    returning last_number, prefix into next_number, company_prefix;
  new.invoice_reference := case when next_number is null then null
    else company_prefix || '-' || lpad(next_number::text, greatest(6, length(next_number::text)), '0') end;
  return new;
end;
$$;
revoke all on function private.assign_invoice_reference() from public, anon, authenticated;
drop trigger if exists assign_invoice_reference on public.invoices;
create trigger assign_invoice_reference before insert or update on public.invoices
  for each row execute function private.assign_invoice_reference();
commit;

-- After ACIRE's own company is created and its ID reviewed, configure only it:
-- insert into public.invoice_sequences(account_id, prefix)
-- values ('<ACIRE account UUID>', 'ACIRE') on conflict (account_id) do nothing;
-- Do not reset last_number or renumber previously issued invoices.
