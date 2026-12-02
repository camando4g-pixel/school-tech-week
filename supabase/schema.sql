-- Run this in Supabase → SQL Editor → Run
-- FoundIt: shared lost & found with visual search (pgvector)

create extension if not exists vector;

create table if not exists public.foundit_items (
  id uuid primary key default gen_random_uuid(),
  photo_url text not null,
  embedding vector(512) not null,
  note text,
  location text,
  found_on date not null default current_date,
  status text not null default 'unclaimed' check (status in ('unclaimed','claimed')),
  created_at timestamptz not null default now()
);

create index if not exists foundit_items_embedding_idx
  on public.foundit_items using hnsw (embedding vector_cosine_ops);

create or replace function public.match_foundit(
  query_embedding vector(512),
  match_count int default 6
)
returns table (
  id uuid,
  photo_url text,
  note text,
  location text,
  similarity float
)
language sql stable
as $$
  select id, photo_url, note, location,
         1 - (embedding <=> query_embedding) as similarity
  from public.foundit_items
  where status = 'unclaimed'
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
grant execute on function public.match_foundit(vector, integer) to anon, authenticated, service_role;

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
