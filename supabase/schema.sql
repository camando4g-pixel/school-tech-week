-- Run this in Supabase -> SQL Editor -> Run
-- FoundIt: shared lost & found with visual search (pgvector + 512-dim CLIP)
--
-- Claim model
--   owner  -> files a claim (name, contact, proof-of-ownership note)
--   staff  -> checks the proof against the physical item, then collects it
-- A claim reference code alone is never enough to take an item home.

create extension if not exists vector;

create table if not exists public.foundit_items (
  id uuid primary key default gen_random_uuid(),
  photo_url text not null,
  embedding vector(512) not null,
  note text,
  location text,
  dropoff text not null default 'Admin office',
  found_on date not null default current_date,
  status text not null default 'unclaimed',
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
alter table public.foundit_items add column if not exists dropoff text not null default 'Admin office';

-- Status now also covers items handed back to their owner.
alter table public.foundit_items drop constraint if exists foundit_items_status_check;
alter table public.foundit_items
  add constraint foundit_items_status_check
  check (status in ('unclaimed', 'claimed', 'collected'));

-- ------------------------------------------------------------------ *
-- claims
-- ------------------------------------------------------------------ *

create table if not exists public.foundit_claims (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.foundit_items(id) on delete cascade,
  claimant_name text not null,
  claimant_contact text not null,
  claimant_note text not null,
  claim_code text not null unique,
  status text not null default 'pending'
    check (status in ('pending', 'verified', 'collected', 'rejected')),
  created_at timestamptz not null default now(),
  verified_at timestamptz,
  collected_at timestamptz
);

create index if not exists foundit_claims_item_idx on public.foundit_claims(item_id);
create index if not exists foundit_claims_status_idx on public.foundit_claims(status);

-- Staff PIN (md5 hash). Never exposed to the browser.
create table if not exists public.foundit_settings (
  key text primary key,
  value text not null
);

insert into public.foundit_settings (key, value)
values ('staff_pin_hash', md5('2468'))
on conflict (key) do nothing;

-- ------------------------------------------------------------------ *
-- search
-- ------------------------------------------------------------------ *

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
  dropoff text,
  label text,
  category text,
  color text,
  created_at timestamptz,
  similarity float
)
language sql stable
security definer
set search_path = public
as $$
  select id, photo_url, note, location, dropoff, label, category, color, created_at,
         1 - (embedding <=> query_embedding) as similarity
  from public.foundit_items
  where status = 'unclaimed'
    and (filter_category is null or category = filter_category)
  order by embedding <=> query_embedding
  limit match_count;
$$;

-- ------------------------------------------------------------------ *
-- owner claim flow
-- ------------------------------------------------------------------ *

drop function if exists public.create_claim(uuid, text, text, text);

create function public.create_claim(
  p_item_id uuid,
  p_name text,
  p_contact text,
  p_note text
)
returns table (claim_code text, dropoff text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.foundit_items%rowtype;
  v_name text := btrim(coalesce(p_name, ''));
  v_contact text := btrim(coalesce(p_contact, ''));
  v_note text := btrim(coalesce(p_note, ''));
  v_code text;
begin
  if char_length(v_name) < 2 then
    raise exception 'Please enter your name.';
  end if;
  if char_length(v_contact) < 5 then
    raise exception 'Please add a phone number or email.';
  end if;
  if char_length(v_note) < 10 then
    raise exception 'Describe something only the owner would know.';
  end if;

  select * into v_item from public.foundit_items where id = p_item_id;
  if not found then
    raise exception 'That item no longer exists.';
  end if;
  if v_item.status = 'collected' then
    raise exception 'That item has already been collected.';
  end if;

  -- Same person claiming twice: hand back the same reference.
  select c.claim_code into v_code
  from public.foundit_claims c
  where c.item_id = p_item_id
    and lower(c.claimant_contact) = lower(v_contact)
    and c.status in ('pending', 'verified')
  limit 1;

  if v_code is null then
    loop
      v_code := upper(substr(md5(random()::text || clock_timestamp()::text || v_contact), 1, 6));
      exit when not exists (select 1 from public.foundit_claims c where c.claim_code = v_code);
    end loop;

    insert into public.foundit_claims
      (item_id, claimant_name, claimant_contact, claimant_note, claim_code)
    values
      (p_item_id, v_name, v_contact, v_note, v_code);
  end if;

  return query select v_code, coalesce(v_item.dropoff, 'Admin office');
end;
$$;

drop function if exists public.claim_lookup(text);

create function public.claim_lookup(p_code text)
returns table (
  item_label text,
  item_photo text,
  dropoff text,
  claim_status text,
  item_status text,
  created_at timestamptz
)
language sql stable
security definer
set search_path = public
as $$
  select i.label, i.photo_url, i.dropoff, c.status, i.status, c.created_at
  from public.foundit_claims c
  join public.foundit_items i on i.id = c.item_id
  where c.claim_code = upper(btrim(coalesce(p_code, '')))
  limit 1;
$$;

-- ------------------------------------------------------------------ *
-- staff desk (PIN checked server-side)
-- ------------------------------------------------------------------ *

drop function if exists public.staff_check_pin(text);
create function public.staff_check_pin(p_pin text)
returns boolean
language sql stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.foundit_settings
    where key = 'staff_pin_hash'
      and value = md5(btrim(coalesce(p_pin, '')))
  );
$$;

drop function if exists public.staff_list_claims(text);
create function public.staff_list_claims(p_pin text)
returns table (
  claim_id uuid,
  item_id uuid,
  item_label text,
  item_photo text,
  item_location text,
  item_dropoff text,
  item_code text,
  item_status text,
  claimant_name text,
  claimant_contact text,
  claimant_note text,
  claim_code text,
  claim_status text,
  created_at timestamptz,
  verified_at timestamptz,
  collected_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.staff_check_pin(p_pin) then
    raise exception 'Incorrect staff PIN.';
  end if;

  return query
    select c.id, c.item_id, i.label, i.photo_url, i.location, i.dropoff,
           i.claim_code, i.status,
           c.claimant_name, c.claimant_contact, c.claimant_note,
           c.claim_code, c.status, c.created_at, c.verified_at, c.collected_at
    from public.foundit_claims c
    join public.foundit_items i on i.id = c.item_id
    order by case c.status
               when 'pending' then 0
               when 'verified' then 1
               when 'collected' then 2
               else 3
             end,
             c.created_at desc;
end;
$$;

drop function if exists public.staff_list_items(text);
create function public.staff_list_items(p_pin text)
returns table (
  id uuid,
  photo_url text,
  label text,
  category text,
  color text,
  location text,
  dropoff text,
  status text,
  claim_code text,
  created_at timestamptz,
  active_claims bigint,
  total_claims bigint
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.staff_check_pin(p_pin) then
    raise exception 'Incorrect staff PIN.';
  end if;

  return query
    select i.id, i.photo_url, i.label, i.category, i.color, i.location,
           i.dropoff, i.status, i.claim_code, i.created_at,
           count(c.id) filter (where c.status in ('pending', 'verified')) as active_claims,
           count(c.id) as total_claims
    from public.foundit_items i
    left join public.foundit_claims c on c.item_id = i.id
    group by i.id
    order by case i.status
               when 'unclaimed' then 0
               when 'claimed' then 1
               else 2
             end,
             i.created_at desc;
end;
$$;

drop function if exists public.staff_claim_action(text, uuid, text);
create function public.staff_claim_action(
  p_pin text,
  p_claim_id uuid,
  p_action text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claim public.foundit_claims%rowtype;
begin
  if not public.staff_check_pin(p_pin) then
    raise exception 'Incorrect staff PIN.';
  end if;

  select * into v_claim from public.foundit_claims where id = p_claim_id for update;
  if not found then
    raise exception 'Claim not found.';
  end if;

  if p_action = 'verify' then
    if v_claim.status <> 'pending' then
      raise exception 'Only pending claims can be verified.';
    end if;
    update public.foundit_claims
       set status = 'verified', verified_at = now()
     where id = p_claim_id;
    update public.foundit_items
       set status = 'claimed'
     where id = v_claim.item_id and status = 'unclaimed';

  elsif p_action = 'collect' then
    if v_claim.status not in ('pending', 'verified') then
      raise exception 'This claim is already closed.';
    end if;
    update public.foundit_claims
       set status = 'collected',
           verified_at = coalesce(verified_at, now()),
           collected_at = now()
     where id = p_claim_id;
    update public.foundit_items
       set status = 'collected'
     where id = v_claim.item_id;
    -- one item can only go home once
    update public.foundit_claims
       set status = 'rejected'
     where item_id = v_claim.item_id
       and id <> p_claim_id
       and status in ('pending', 'verified');

  elsif p_action = 'reject' then
    if v_claim.status = 'collected' then
      raise exception 'Collected claims cannot be rejected.';
    end if;
    update public.foundit_claims
       set status = 'rejected'
     where id = p_claim_id;
    if not exists (
      select 1 from public.foundit_claims
      where item_id = v_claim.item_id and status in ('pending', 'verified')
    ) then
      update public.foundit_items
         set status = 'unclaimed'
       where id = v_claim.item_id and status = 'claimed';
    end if;

  else
    raise exception 'Unknown action: %', p_action;
  end if;
end;
$$;

drop function if exists public.staff_item_action(text, uuid, text);
create function public.staff_item_action(
  p_pin text,
  p_item_id uuid,
  p_action text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.staff_check_pin(p_pin) then
    raise exception 'Incorrect staff PIN.';
  end if;

  if p_action = 'collect' then
    update public.foundit_items set status = 'collected' where id = p_item_id;
    update public.foundit_claims
       set status = 'rejected'
     where item_id = p_item_id and status in ('pending', 'verified');
  elsif p_action = 'return' then
    update public.foundit_items set status = 'unclaimed' where id = p_item_id;
    update public.foundit_claims
       set status = 'rejected'
     where item_id = p_item_id and status in ('pending', 'verified');
  else
    raise exception 'Unknown action: %', p_action;
  end if;
end;
$$;

-- Run manually in the SQL editor to change the staff PIN (never granted to the app).
drop function if exists public.set_staff_pin(text);
create function public.set_staff_pin(p_pin text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if char_length(btrim(coalesce(p_pin, ''))) < 4 then
    raise exception 'PIN must be at least 4 characters.';
  end if;
  insert into public.foundit_settings (key, value)
  values ('staff_pin_hash', md5(btrim(p_pin)))
  on conflict (key) do update set value = excluded.value;
end;
$$;

-- ------------------------------------------------------------------ *
-- access rules
-- ------------------------------------------------------------------ *

-- Items: the public can read the gallery and add a found item. Status changes
-- go through the staff functions above, so there is no public UPDATE policy.
alter table public.foundit_items enable row level security;

drop policy if exists "foundit read" on public.foundit_items;
create policy "foundit read" on public.foundit_items for select using (true);

drop policy if exists "foundit insert" on public.foundit_items;
create policy "foundit insert" on public.foundit_items for insert with check (true);

drop policy if exists "foundit update" on public.foundit_items;

-- Claims and settings are closed to the public API. Only the security-definer
-- functions above may read or write them.
alter table public.foundit_claims enable row level security;
alter table public.foundit_settings enable row level security;

grant usage on schema public to anon, authenticated, service_role;

grant select, insert on public.foundit_items to anon, authenticated, service_role;
revoke update, delete on public.foundit_items from anon, authenticated;

revoke all on public.foundit_claims from anon, authenticated;
revoke all on public.foundit_settings from anon, authenticated;
grant all on public.foundit_claims to service_role;
grant all on public.foundit_settings to service_role;

revoke all on function public.match_foundit(vector, integer, text) from public;
revoke all on function public.create_claim(uuid, text, text, text) from public;
revoke all on function public.claim_lookup(text) from public;
revoke all on function public.staff_check_pin(text) from public;
revoke all on function public.staff_list_claims(text) from public;
revoke all on function public.staff_list_items(text) from public;
revoke all on function public.staff_claim_action(text, uuid, text) from public;
revoke all on function public.staff_item_action(text, uuid, text) from public;
revoke all on function public.set_staff_pin(text) from public;

grant execute on function public.match_foundit(vector, integer, text) to anon, authenticated, service_role;
grant execute on function public.create_claim(uuid, text, text, text) to anon, authenticated, service_role;
grant execute on function public.claim_lookup(text) to anon, authenticated, service_role;
grant execute on function public.staff_check_pin(text) to anon, authenticated, service_role;
grant execute on function public.staff_list_claims(text) to anon, authenticated, service_role;
grant execute on function public.staff_list_items(text) to anon, authenticated, service_role;
grant execute on function public.staff_claim_action(text, uuid, text) to anon, authenticated, service_role;
grant execute on function public.staff_item_action(text, uuid, text) to anon, authenticated, service_role;

-- set_staff_pin is intentionally NOT granted to anon/authenticated.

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
