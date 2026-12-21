-- ============================================================================
-- PaperLens – Supabase Schema (Postgres + Auth + RLS)
-- Run this script in Supabase Dashboard → SQL Editor → New query.
-- Safe to re-run (idempotent where possible).
-- ============================================================================

-- 1. Tables
-- ----------------------------------------------------------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text not null default '' check (char_length(full_name) <= 120),
  created_at timestamptz not null default now()
);

create table if not exists public.comparisons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  paper_names text[] not null default '{}',
  comparison_result jsonb not null,
  literature_review text,
  citation_style text check (citation_style is null or citation_style in ('APA', 'IEEE')),
  created_at timestamptz not null default now()
);

-- Index for fast history listing, sorting, pagination, and RLS lookups
create index if not exists comparisons_user_id_created_at_idx
  on public.comparisons (user_id, created_at desc);

-- 2. Auto-create profile row on signup
-- ----------------------------------------------------------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  extracted_name text;
begin
  extracted_name := left(
    btrim(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', '')),
    120
  );

  insert into public.profiles (id, full_name)
  values (new.id, extracted_name)
  on conflict (id) do nothing;

  return new;
end;
$$;

-- Never expose the trigger function as a callable RPC endpoint
revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- 3. Explicit Data API privileges (least privilege)
-- ----------------------------------------------------------------------------

revoke all on table public.profiles from anon;
revoke all on table public.comparisons from anon;

grant select, insert, update, delete on table public.profiles to authenticated;
grant select, insert, update, delete on table public.comparisons to authenticated;

-- Allow backend secret / service_role key (used solely by POST /api/account/delete)
grant all on table public.profiles to service_role;
grant all on table public.comparisons to service_role;

-- 4. Row Level Security (RLS)
-- ----------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.comparisons enable row level security;

-- profiles policies: users can only read/create/update/delete their own profile
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check ((select auth.uid()) = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

drop policy if exists "profiles_delete_own" on public.profiles;
create policy "profiles_delete_own"
  on public.profiles for delete
  to authenticated
  using ((select auth.uid()) = id);

-- comparisons policies: users can only read/create/update/delete their own rows
drop policy if exists "comparisons_select_own" on public.comparisons;
create policy "comparisons_select_own"
  on public.comparisons for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "comparisons_insert_own" on public.comparisons;
create policy "comparisons_insert_own"
  on public.comparisons for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "comparisons_update_own" on public.comparisons;
create policy "comparisons_update_own"
  on public.comparisons for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "comparisons_delete_own" on public.comparisons;
create policy "comparisons_delete_own"
  on public.comparisons for delete
  to authenticated
  using ((select auth.uid()) = user_id);
