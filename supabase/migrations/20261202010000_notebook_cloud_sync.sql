create table if not exists public.notebook_pages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  page_number integer not null check (page_number > 0),
  content text not null default '',
  updated_at timestamptz not null default now(),
  unique (user_id, page_number)
);

alter table public.notebook_pages enable row level security;
grant select, insert, update, delete on public.notebook_pages to authenticated;

drop policy if exists "Owners manage their notebook pages" on public.notebook_pages;
create policy "Owners manage their notebook pages"
  on public.notebook_pages
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table if not exists public.notebook_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  updated_at timestamptz not null default now()
);

alter table public.notebook_settings enable row level security;
grant select, insert, update, delete on public.notebook_settings to authenticated;

drop policy if exists "Owners manage their notebook settings" on public.notebook_settings;
create policy "Owners manage their notebook settings"
  on public.notebook_settings
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table if not exists public.notebook_sticky_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  page_number integer not null check (page_number > 0),
  content text not null default 'Escribe un recordatorio...',
  color text not null default 'yellow' check (color in ('yellow', 'pink', 'blue', 'mint')),
  position_x numeric(5, 2) not null default 58 check (position_x between 0 and 80),
  position_y numeric(5, 2) not null default 12 check (position_y between 0 and 85),
  updated_at timestamptz not null default now()
);

create index if not exists notebook_sticky_notes_owner_page_idx
  on public.notebook_sticky_notes (user_id, page_number);

alter table public.notebook_sticky_notes enable row level security;
grant select, insert, update, delete on public.notebook_sticky_notes to authenticated;

drop policy if exists "Owners manage their notebook sticky notes" on public.notebook_sticky_notes;
create policy "Owners manage their notebook sticky notes"
  on public.notebook_sticky_notes
  for all
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create table if not exists public.notebook_access_codes (
  username text primary key check (username in ('SALO', 'SAMU')),
  user_id uuid not null unique references auth.users (id) on delete cascade,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now()
);

alter table public.notebook_access_codes enable row level security;
revoke all on public.notebook_access_codes from public, anon, authenticated;
grant select, insert, update, delete on public.notebook_access_codes to service_role;

insert into storage.buckets (id, name, public, file_size_limit)
values ('notebook-attachments', 'notebook-attachments', false, 52428800)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit;

drop policy if exists "Notebook owners read their attachments" on storage.objects;
create policy "Notebook owners read their attachments"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'notebook-attachments'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Notebook owners add their attachments" on storage.objects;
create policy "Notebook owners add their attachments"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'notebook-attachments'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Notebook owners update their attachments" on storage.objects;
create policy "Notebook owners update their attachments"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'notebook-attachments'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'notebook-attachments'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists "Notebook owners delete their attachments" on storage.objects;
create policy "Notebook owners delete their attachments"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'notebook-attachments'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
