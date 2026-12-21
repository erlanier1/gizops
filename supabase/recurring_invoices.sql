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
