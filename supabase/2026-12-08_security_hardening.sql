-- Security hardening (Dec 2026). Safe to run more than once.
-- 1) once-only guards used by send-notification / send-sms / process-loyalty
alter table public.orders
  add column if not exists confirmation_sent_at timestamptz,
  add column if not exists sms_sent_at timestamptz,
  add column if not exists loyalty_processed_at timestamptz;

-- existing orders were already confirmed/credited by the old flow — mark them so they can't be re-triggered
update public.orders set confirmation_sent_at = coalesce(confirmation_sent_at, created_at),
  sms_sent_at = case when sms_consent then coalesce(sms_sent_at, created_at) else sms_sent_at end,
  loyalty_processed_at = case when loyalty_optin and status in ('paid','fulfilled') then coalesce(loyalty_processed_at, created_at) else loyalty_processed_at end
where created_at < now();

-- 2) orders and inquiries are only created through server functions now (create-order, submit-inquiry),
--    so the public key no longer needs to insert into them directly.
drop policy if exists orders_insert_policy on public.orders;
drop policy if exists "Public can insert inquiries" on public.inquiries;
