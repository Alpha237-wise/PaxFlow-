-- Incremental sync cursor (2026-12-18, audit follow-up).
--
-- The client used to re-download every crossing, passenger and remembered
-- person on every sync cycle (~570 KB per cycle for a 14-day history, every
-- 60 s and on every screen). To pull only what changed, the client needs a
-- "changed since" marker it can trust. `updated_at` is NOT that marker: since
-- 2026-09-17 it is set by the CLIENT (last-write-wins), so a row edited on a
-- device whose clock is behind, or edited offline for hours and pushed later,
-- carries an `updated_at` OLDER than another device's cursor and would never
-- be pulled by it. `server_updated_at` is stamped by the database on every
-- insert/update instead, so it only ever moves forward in real time.
--
-- clock_timestamp() (not now()) so a row is stamped when it is written, not
-- when its transaction started; the client additionally re-reads a small
-- overlap window on every pull, so a transaction that commits slightly after
-- a concurrent pull is still picked up next cycle.

create function public.touch_server_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.server_updated_at := clock_timestamp();
  return new;
end;
$$;

alter table public.crossings    add column server_updated_at timestamptz not null default now();
alter table public.passengers   add column server_updated_at timestamptz not null default now();
alter table public.known_people add column server_updated_at timestamptz not null default now();
alter table public.known_crew   add column server_updated_at timestamptz not null default now();

create trigger crossings_touch_server_updated_at
  before insert or update on public.crossings
  for each row execute function public.touch_server_updated_at();
create trigger passengers_touch_server_updated_at
  before insert or update on public.passengers
  for each row execute function public.touch_server_updated_at();
create trigger known_people_touch_server_updated_at
  before insert or update on public.known_people
  for each row execute function public.touch_server_updated_at();
create trigger known_crew_touch_server_updated_at
  before insert or update on public.known_crew
  for each row execute function public.touch_server_updated_at();

-- The incremental pulls filter on (owner, server_updated_at) and page through
-- (server_updated_at, id). Passengers are always read through their crossing
-- ids, which the existing passengers_crossing_id_idx already serves (at most
-- ~51 rows per crossing), so no extra passengers index is needed — checked
-- with EXPLAIN ANALYZE against production data (index scan, ~1-2 ms for 1,690
-- rows with the RLS predicates applied).
create index crossings_created_by_server_updated_idx
  on public.crossings (created_by, server_updated_at, id);
create index known_people_owner_server_updated_idx
  on public.known_people (owner_id, server_updated_at, id);
create index known_crew_owner_server_updated_idx
  on public.known_crew (owner_id, server_updated_at, id);
