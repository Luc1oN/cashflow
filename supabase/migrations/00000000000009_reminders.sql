-- Phone reminders (Web Push).
--
-- What this adds:
--   push_subscriptions   one row per device that turned reminders on
--   reminder_settings    which reminders a person wants, and when
--   reminder_log         what was sent, so nothing goes twice (server only)
--   a pg_cron job        runs the `reminders` Edge Function every 15 minutes
--
-- Secrets stay in Supabase Vault and never appear in this file or in the app:
--   cashflow_reminders_cron_secret  generated here; the cron job sends it and
--                                   the Edge Function checks it
--   cashflow_reminders_vapid        the push signing key pair; the Edge
--                                   Function creates it on its first run
--
-- Additive only. Safe to re-run.

-- ---------------------------------------------------------------------------
-- Devices
-- ---------------------------------------------------------------------------
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;
drop policy if exists "Own push subscriptions select" on public.push_subscriptions;
create policy "Own push subscriptions select" on public.push_subscriptions
  for select using (auth.uid() = user_id);
drop policy if exists "Own push subscriptions delete" on public.push_subscriptions;
create policy "Own push subscriptions delete" on public.push_subscriptions
  for delete using (auth.uid() = user_id);
-- No insert/update policy: devices are added through save_push_subscription().
revoke all on table public.push_subscriptions from anon;

-- A browser has one endpoint per app. If someone else was signed in on this
-- device before, the endpoint moves to whoever turns reminders on now, so the
-- previous person's reminders stop arriving on a phone that is no longer theirs.
create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 1000 then
    raise exception 'Not a push endpoint';
  end if;
  if length(coalesce(p_p256dh, '')) not between 80 and 100 or length(coalesce(p_auth, '')) not between 16 and 30 then
    raise exception 'Not a push subscription';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, created_at = now();
end $$;
revoke all on function public.save_push_subscription(text, text, text, text) from public;
revoke all on function public.save_push_subscription(text, text, text, text) from anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Preferences
-- ---------------------------------------------------------------------------
create table if not exists public.reminder_settings (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  payday boolean not null default true,
  bills boolean not null default true,
  planned boolean not null default true,
  settle boolean not null default true,
  heads_up_time time not null default '20:00',
  settle_time time not null default '22:00',
  time_zone text not null default 'Europe/Dublin' check (length(time_zone) between 1 and 64),
  updated_at timestamptz not null default now()
);

alter table public.reminder_settings enable row level security;
drop policy if exists "Own reminder settings select" on public.reminder_settings;
create policy "Own reminder settings select" on public.reminder_settings
  for select using (auth.uid() = user_id);
drop policy if exists "Own reminder settings insert" on public.reminder_settings;
create policy "Own reminder settings insert" on public.reminder_settings
  for insert with check (auth.uid() = user_id);
drop policy if exists "Own reminder settings update" on public.reminder_settings;
create policy "Own reminder settings update" on public.reminder_settings
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
revoke all on table public.reminder_settings from anon;

-- ---------------------------------------------------------------------------
-- Send log: one row per person, kind and local day. The Edge Function claims a
-- row before sending, so overlapping runs can't both send the same reminder.
-- ---------------------------------------------------------------------------
create table if not exists public.reminder_log (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null,
  for_date date not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, kind, for_date)
);
alter table public.reminder_log enable row level security;
-- No policies and no grants: only the service role (the Edge Function) uses it.
revoke all on table public.reminder_log from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Secrets (Vault) and the functions that hand them to the Edge Function
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'cashflow_reminders_cron_secret') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'cashflow_reminders_cron_secret',
      'CashFlow reminders: shared secret between the cron job and the reminders Edge Function'
    );
  end if;
end $$;

-- Service role only: the Edge Function's view of its own secrets.
create or replace function public.reminders_server_config() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'cron_secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cashflow_reminders_cron_secret'),
    'vapid', (select decrypted_secret from vault.decrypted_secrets where name = 'cashflow_reminders_vapid')
  )
$$;
revoke all on function public.reminders_server_config() from public;
revoke all on function public.reminders_server_config() from anon, authenticated;
grant execute on function public.reminders_server_config() to service_role;

-- Service role only: store the push key pair the first time the Edge Function
-- runs, and return whichever pair is stored (first writer wins).
create or replace function public.reminders_save_vapid(p_keys text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from vault.secrets where name = 'cashflow_reminders_vapid') then
    begin
      perform vault.create_secret(p_keys, 'cashflow_reminders_vapid', 'CashFlow reminders: Web Push (VAPID) key pair');
    exception when unique_violation then
      null; -- another run stored one a moment ago; use that
    end;
  end if;
  return (select decrypted_secret from vault.decrypted_secrets where name = 'cashflow_reminders_vapid');
end $$;
revoke all on function public.reminders_save_vapid(text) from public;
revoke all on function public.reminders_save_vapid(text) from anon, authenticated;
grant execute on function public.reminders_save_vapid(text) to service_role;

-- Signed-in users: the public half, which a browser needs to subscribe.
create or replace function public.reminders_public_key() returns text
language sql stable security definer set search_path = '' as $$
  select (decrypted_secret::jsonb ->> 'publicKey')
  from vault.decrypted_secrets where name = 'cashflow_reminders_vapid'
$$;
revoke all on function public.reminders_public_key() from public;
revoke all on function public.reminders_public_key() from anon;
grant execute on function public.reminders_public_key() to authenticated;

-- ---------------------------------------------------------------------------
-- Schedule
-- ---------------------------------------------------------------------------
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- Same name again replaces the job, so re-running doesn't add a second one.
select cron.schedule(
  'cashflow-reminders',
  '*/15 * * * *',
  $job$
  select net.http_post(
    url := 'https://wpqpubbyqvqhcwxmzhwu.supabase.co/functions/v1/reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cashflow_reminders_cron_secret')
    ),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 30000
  );
  $job$
);
