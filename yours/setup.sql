-- Distinct. Yours — one-time Supabase setup. Paste into Supabase → SQL Editor → Run.
-- Safe to run more than once.

-- 1. What's on hand for kiosk/event mode (edited in Admin → Yours).
--    One row per ingredient id from yours/catalog.js. No rows yet = the kiosk uses the default cart list.
create table if not exists public.yours_inventory (
  ingredient_id text primary key,
  on_hand       boolean not null default true,
  updated_at    timestamptz not null default now()
);
alter table public.yours_inventory enable row level security;
drop policy if exists "yours_inventory public read" on public.yours_inventory;
create policy "yours_inventory public read" on public.yours_inventory for select using (true);
-- (no insert/update policies: writes go through the admin-yours Netlify function with the service key)

-- 2. Every survey + the drink the guest picked. Feeds menu inspiration in Admin → Yours,
--    and later each customer's Flavor ID. No names, emails or phone numbers are stored here.
create table if not exists public.yours_creations (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  mode              text not null check (mode in ('online', 'kiosk')),
  event_id          text,
  engine_version    text,
  catalog_version   text,
  inventory_source  text,
  answers           jsonb,
  profile           jsonb,
  notes             jsonb,
  recommendations   jsonb,
  chosen            jsonb,
  drink_name        text,
  tweaks            int default 0,
  chosen_at         timestamptz,
  flavor_vector     jsonb,                 -- the chosen drink's flavor fingerprint
  customer_id       uuid,                  -- FUTURE: set when a signed-in customer creates a drink (Flavor ID)
  token             text not null          -- lets the same browser record its final choice; never exposed
);
-- v2 columns (taste identity, AI copy, Distinct. Originals consent) — safe to re-run
alter table public.yours_creations add column if not exists identity          text;
alter table public.yours_creations add column if not exists ai_copy           boolean default false;
alter table public.yours_creations add column if not exists originals_opt_in  boolean default false;   -- explicit opt-in only
alter table public.yours_creations add column if not exists originals_display text;                    -- 'Anonymous' or the nickname they typed
alter table public.yours_creations add column if not exists originals_at      timestamptz;
create index if not exists yours_creations_originals_idx on public.yours_creations (originals_opt_in) where originals_opt_in;
create index if not exists yours_creations_created_idx  on public.yours_creations (created_at desc);
create index if not exists yours_creations_mode_idx     on public.yours_creations (mode, created_at desc);
create index if not exists yours_creations_event_idx    on public.yours_creations (event_id);
create index if not exists yours_creations_customer_idx on public.yours_creations (customer_id);
alter table public.yours_creations enable row level security;
-- (no public policies at all: inserts go through yours-log, reads through admin-yours)

-- FUTURE (accounts / app) — not needed yet, shown so the shape is agreed:
-- create table public.yours_flavor_ids (
--   customer_id uuid primary key,
--   vector      jsonb not null,     -- same 12 dimensions as yours/catalog.js FLAVOR_DIMS
--   top         text[],             -- e.g. {caramel,vanilla,roasted}
--   samples     int not null default 0,
--   updated_at  timestamptz not null default now()
-- );
-- Built by flavorIdFrom() in yours/engine.js from: chosen Yours drinks + saved drinks + order history.
