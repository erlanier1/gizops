-- Public business branding only. Never store private documents in this bucket.
-- Object path: <account UUID>/<unique filename>.png|jpg|jpeg|webp
-- Existing business_profiles.logo_url values remain unchanged.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('business-logos', 'business-logos', true, 5242880,
  array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = excluded.public,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Business logo select" on storage.objects;
create policy "Business logo select" on storage.objects for select to authenticated
using (bucket_id = 'business-logos'
  and exists (
    select 1 from public.profiles p
    join public.accounts a on a.id::text = (storage.foldername(name))[1]
    where p.id = auth.uid() and p.is_active and a.is_active
      and (p.role = 'super_admin' or (p.role = 'owner' and p.account_id = a.id))
  ));

drop policy if exists "Business logo insert" on storage.objects;
create policy "Business logo insert" on storage.objects for insert to authenticated
with check ((bucket_id = 'business-logos'
  and exists (
    select 1 from public.profiles p
    join public.accounts a on a.id::text = (storage.foldername(name))[1]
    where p.id = auth.uid() and p.is_active and a.is_active
      and (p.role = 'super_admin' or (p.role = 'owner' and p.account_id = a.id))
  )) and name ~* '^[0-9a-f-]{36}/[a-z0-9_-]+[.](png|jpe?g|webp)$');

drop policy if exists "Business logo update" on storage.objects;
create policy "Business logo update" on storage.objects for update to authenticated
using (bucket_id = 'business-logos'
  and exists (
    select 1 from public.profiles p
    join public.accounts a on a.id::text = (storage.foldername(name))[1]
    where p.id = auth.uid() and p.is_active and a.is_active
      and (p.role = 'super_admin' or (p.role = 'owner' and p.account_id = a.id))
  ))
with check ((bucket_id = 'business-logos'
  and exists (
    select 1 from public.profiles p
    join public.accounts a on a.id::text = (storage.foldername(name))[1]
    where p.id = auth.uid() and p.is_active and a.is_active
      and (p.role = 'super_admin' or (p.role = 'owner' and p.account_id = a.id))
  )) and name ~* '^[0-9a-f-]{36}/[a-z0-9_-]+[.](png|jpe?g|webp)$');

drop policy if exists "Business logo delete" on storage.objects;
create policy "Business logo delete" on storage.objects for delete to authenticated
using (bucket_id = 'business-logos'
  and exists (
    select 1 from public.profiles p
    join public.accounts a on a.id::text = (storage.foldername(name))[1]
    where p.id = auth.uid() and p.is_active and a.is_active
      and (p.role = 'super_admin' or (p.role = 'owner' and p.account_id = a.id))
  ));
