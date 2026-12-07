-- Keep inquiry notifications separate from public business and invoice addresses.
alter table public.business_profiles
  add column if not exists lead_notification_email text;
