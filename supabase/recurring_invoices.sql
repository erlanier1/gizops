-- Recurring invoice schedules: apply after supabase/invoices.sql.
-- No schedule is activated by this migration.
create table if not exists public.recurring_invoice_schedules (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  customer_name text not null,
  customer_email text not null,
  cc_emails text[] not null default '{}',
  description text not null,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'USD',
  provider text not null default 'credit_card'
    check (provider in ('credit_card','cash_app','zelle','corporate_check')),
  payment_url text,
  cadence text not null check (cadence in ('weekly','monthly','quarterly','annually')),
  timezone text not null default 'America/New_York',
  start_date date not null,
  next_run_date date not null,
  due_days integer not null default 14 check (due_days between 0 and 365),
  status text not null default 'paused' check (status in ('active','paused','cancelled')),
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recurring_invoice_customer_email_present check (length(trim(customer_email)) > 3)
);
create index if not exists recurring_invoice_schedules_due_idx
  on public.recurring_invoice_schedules (next_run_date)
  where status = 'active';
create index if not exists recurring_invoice_schedules_account_idx
  on public.recurring_invoice_schedules (account_id);

create table if not exists public.recurring_invoice_runs (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references public.recurring_invoice_schedules(id) on delete cascade,
  scheduled_date date not null,
  invoice_id uuid references public.invoices(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending','processing','sent','failed')),
  attempt_count integer not null default 0,
  last_error text,
  emailed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(schedule_id, scheduled_date)
);
create index if not exists recurring_invoice_runs_invoice_idx
  on public.recurring_invoice_runs (invoice_id);
create unique index if not exists recurring_invoice_runs_one_invoice_idx
  on public.recurring_invoice_runs (invoice_id) where invoice_id is not null;

alter table public.recurring_invoice_schedules enable row level security;
alter table public.recurring_invoice_runs enable row level security;
-- The schedule API must enforce the same owner/manager/company scope as invoices.
-- Do not grant browser access to runs; a server-side worker owns run creation.
create policy "Managers read company recurring schedules"
on public.recurring_invoice_schedules for select to authenticated
using (exists (
  select 1 from public.profiles p where p.id = auth.uid() and p.is_active = true
  and (p.role = 'super_admin' or (p.account_id = account_id and p.role in ('owner','manager')))
));
create policy "Managers create company recurring schedules"
on public.recurring_invoice_schedules for insert to authenticated
with check (exists (
  select 1 from public.profiles p where p.id = auth.uid() and p.is_active = true
  and (p.role = 'super_admin' or (p.account_id = account_id and p.role in ('owner','manager')))
));
create policy "Managers update company recurring schedules"
on public.recurring_invoice_schedules for update to authenticated
using (exists (
  select 1 from public.profiles p where p.id = auth.uid() and p.is_active = true
  and (p.role = 'super_admin' or (p.account_id = account_id and p.role in ('owner','manager')))
))
with check (exists (
  select 1 from public.profiles p where p.id = auth.uid() and p.is_active = true
  and (p.role = 'super_admin' or (p.account_id = account_id and p.role in ('owner','manager')))
));
create policy "Managers read company recurring runs"
on public.recurring_invoice_runs for select to authenticated
using (exists (
  select 1 from public.recurring_invoice_schedules s
  join public.profiles p on p.id = auth.uid()
  where s.id = schedule_id and p.is_active = true
  and (p.role = 'super_admin' or (p.account_id = s.account_id and p.role in ('owner','manager')))
));
-- No INSERT/UPDATE/DELETE policies for recurring_invoice_runs:
-- only the privileged server worker can create or update delivery attempts.

-- Atomic claim: exactly one worker may take a due schedule.
-- A claimed run is NOT automatically retried, because email delivery can
-- succeed even when the response is lost. Admin reconciliation is required.
create or replace function public.claim_due_recurring_invoice()
returns table(run_id uuid, schedule_id uuid, scheduled_date date)
language plpgsql security definer set search_path = public
as $$
declare s public.recurring_invoice_schedules%rowtype;
declare r_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Service role only';
  end if;
  select * into s from public.recurring_invoice_schedules
  where status = 'active' and next_run_date <= current_date
  order by next_run_date, id
  for update skip locked limit 1;
  if not found then return; end if;
  insert into public.recurring_invoice_runs(schedule_id, scheduled_date, status, attempt_count)
  values (s.id, s.next_run_date, 'processing', 1)
  on conflict (schedule_id, scheduled_date) do nothing
  returning id into r_id;
  if r_id is null then return; end if;
  -- Stop this schedule being claimed again until the worker completes.
  update public.recurring_invoice_schedules set status = 'paused', updated_at = now() where id = s.id;
  return query select r_id, s.id, s.next_run_date;
end $$;
revoke all on function public.claim_due_recurring_invoice() from public, anon, authenticated;
grant execute on function public.claim_due_recurring_invoice() to service_role;
