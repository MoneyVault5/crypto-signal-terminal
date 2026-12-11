create table public.btc_spot_signal_events_v1 (
 owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
 event_id text not null check (length(event_id) between 8 and 200),
 setup_id text not null check (length(setup_id) between 8 and 156),
 event_type text not null check (event_type in ('OPEN','TARGET','INVALIDATION','FINAL')),
 received_at timestamptz not null default clock_timestamp(),
 payload jsonb not null check (octet_length(payload::text)<=16000 and jsonb_typeof(payload)='object' and coalesce(payload->>'source','')='live' and coalesce(payload->>'setupId','')=setup_id and coalesce(payload->>'type','')=event_type),
 primary key (owner_id,event_id)
);
create index btc_spot_signal_events_v1_owner_recent on public.btc_spot_signal_events_v1 (owner_id,received_at desc,event_id);
alter table public.btc_spot_signal_events_v1 enable row level security;
revoke all on table public.btc_spot_signal_events_v1 from public, anon, authenticated;
grant select,insert on table public.btc_spot_signal_events_v1 to authenticated;
create policy btc_spot_signal_read_own on public.btc_spot_signal_events_v1 for select to authenticated using ((select auth.uid())=owner_id);
create policy btc_spot_signal_insert_own on public.btc_spot_signal_events_v1 for insert to authenticated with check ((select auth.uid())=owner_id);
comment on table public.btc_spot_signal_events_v1 is 'Experimental causal Coinbase spot outcomes, separate from legacy BTC pilot. Owner-only append and read.';
