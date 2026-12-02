-- Run this in Supabase → SQL Editor → Run
-- FoundIt: shared lost & found with visual search (pgvector + 512-dim CLIP)

create extension if not exists vector;

create table if not exists public.foundit_items (
  id uuid primary key default gen_random_uuid(),
  photo_url text not null,
  embedding vector(512) not null,
  note text,
  location text,
  found_on date not null default current_date,
  status text not null default 'unclaimed' check (status in ('unclaimed','claimed')),
  created_at timestamptz not null default now(),
  label text,
  category text,
  color text,
  claim_code text,
  label_confidence double precision
);

-- Columns added after the first version (safe to re-run)
alter table public.foundit_items add column if not exists label text;
alter table public.foundit_items add column if not exists category text;
alter table public.foundit_items add column if not exists color text;
alter table public.foundit_items add column if not exists claim_code text;
alter table public.foundit_items add column if not exists label_confidence double precision;

create index if not exists foundit_items_embedding_idx
  on public.foundit_items using hnsw (embedding vector_cosine_ops);

drop function if exists public.match_foundit(vector, integer);
drop function if exists public.match_foundit(vector, integer, text);

create function public.match_foundit(
  query_embedding vector(512),
  match_count int default 6,
  filter_category text default null
)
returns table (
  id uuid,
  photo_url text,
  note text,
  location text,
  label text,
  category text,
  created_at timestamptz,
  similarity float
)
language sql stable
as $$
  select id, photo_url, note, location, label, category, created_at,
         1 - (embedding <=> query_embedding) as similarity
  from public.foundit_items
  where status = 'unclaimed'
    and (filter_category is null or category = filter_category)
  order by embedding <=> query_embedding
  limit match_count;
$$;

-- Demo-grade RLS: anyone can read/add/claim. Tighten before real use.
alter table public.foundit_items enable row level security;

drop policy if exists "foundit read" on public.foundit_items;
create policy "foundit read" on public.foundit_items for select using (true);

drop policy if exists "foundit insert" on public.foundit_items;
create policy "foundit insert" on public.foundit_items for insert with check (true);

drop policy if exists "foundit update" on public.foundit_items;
create policy "foundit update" on public.foundit_items for update using (true);

-- API roles need explicit grants on tables created in the SQL editor
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on public.foundit_items to anon, authenticated, service_role;
grant execute on function public.match_foundit(vector, integer, text) to anon, authenticated, service_role;

-- Public photo bucket
insert into storage.buckets (id, name, public)
values ('foundit', 'foundit', true)
on conflict (id) do nothing;

drop policy if exists "foundit storage read" on storage.objects;
create policy "foundit storage read" on storage.objects
  for select using (bucket_id = 'foundit');

drop policy if exists "foundit storage insert" on storage.objects;
create policy "foundit storage insert" on storage.objects
  for insert with check (bucket_id = 'foundit');
