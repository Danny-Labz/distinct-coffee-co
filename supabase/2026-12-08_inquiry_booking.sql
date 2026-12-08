-- Applied 2026-12-08 (migration "inquiry_booking_details"). Kept here for reference.
alter table public.inquiries add column if not exists start_time  time;
alter table public.inquiries add column if not exists end_time    time;
alter table public.inquiries add column if not exists address     text;
alter table public.inquiries add column if not exists event_id    uuid references public.events(id) on delete set null;
alter table public.inquiries add column if not exists accepted_at timestamptz;
alter table public.events add column if not exists kind       text not null default 'public';
alter table public.events add column if not exists start_time time;
alter table public.events add column if not exists end_time   time;
alter table public.events add column if not exists inquiry_id uuid;
create index if not exists events_date_value_idx on public.events (date_value);
create index if not exists inquiries_event_id_idx on public.inquiries (event_id);
