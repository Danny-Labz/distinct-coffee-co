-- Florida sales tax (Admin → Sales Tax). Safe to run more than once.
create table if not exists public.tax_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,              -- off until turned on in Admin
  pricing_mode text not null default 'add' check (pricing_mode in ('add','included')),
  state_rate numeric(6,3) not null default 6.000,
  counties jsonb not null default '[{"name":"Miami-Dade","surtax":1},{"name":"Broward","surtax":1}]',
  default_county text default 'Miami-Dade',
  filing_frequency text not null default 'monthly',
  updated_at timestamptz default now()
);
insert into public.tax_settings (id) values (1) on conflict (id) do nothing;
alter table public.tax_settings enable row level security;
drop policy if exists "Public can read tax settings" on public.tax_settings;
create policy "Public can read tax settings" on public.tax_settings for select to anon, authenticated using (true);
-- (writes only through the admin function with the service key)

alter table public.events add column if not exists tax_county text;

alter table public.orders
  add column if not exists subtotal_cents integer,
  add column if not exists tax_cents integer not null default 0,
  add column if not exists state_tax_cents integer not null default 0,
  add column if not exists surtax_cents integer not null default 0,
  add column if not exists tax_rate numeric(6,3) not null default 0,
  add column if not exists tax_county text,
  add column if not exists tax_included boolean not null default false;
