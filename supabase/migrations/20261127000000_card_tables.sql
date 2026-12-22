-- Cards tab: online tables (docs/SPEC.md, "Cards tab"). Four club members play Buraco, each on
-- their own phone. Every move goes to the card-table Edge Function, which runs the shared rules
-- engine (packages/shared/src/cards) and saves the result through card_table_commit with a
-- version check, so two moves can never overwrite each other.
--
-- What each player can read:
--   card_tables.view   the table as everyone sees it (counts, discard pile, combinations, scores)
--   card_hands         your own hand only
--   card_table_secrets every card (hands, stock, mortos): the Edge Function only

create table public.card_tables (
  id         uuid primary key default gen_random_uuid(),
  club_id    uuid not null references public.clubs (id) on delete cascade,
  created_by uuid not null references public.profiles (id) on delete cascade,
  status     text not null default 'waiting' check (status in ('waiting', 'playing', 'finished', 'abandoned')),
  view       jsonb,
  winner     text check (winner in ('A', 'B')),
  version    integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index card_tables_club_idx on public.card_tables (club_id, updated_at desc);

create table public.card_table_seats (
  table_id  uuid not null references public.card_tables (id) on delete cascade,
  seat      smallint not null check (seat between 0 and 3),
  user_id   uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (table_id, seat),
  unique (table_id, user_id)
);
create index card_table_seats_user_idx on public.card_table_seats (user_id);

create table public.card_hands (
  table_id uuid not null references public.card_tables (id) on delete cascade,
  seat     smallint not null check (seat between 0 and 3),
  user_id  uuid not null references public.profiles (id) on delete cascade,
  cards    smallint[] not null default '{}',
  version  integer not null,
  primary key (table_id, seat)
);
create index card_hands_user_idx on public.card_hands (user_id);

create table public.card_table_secrets (
  table_id uuid primary key references public.card_tables (id) on delete cascade,
  state    jsonb not null
);

alter table public.card_tables enable row level security;
alter table public.card_table_seats enable row level security;
alter table public.card_hands enable row level security;
alter table public.card_table_secrets enable row level security;

create policy card_tables_select on public.card_tables for select to authenticated
  using (public.is_club_member(club_id));
create policy card_table_seats_select on public.card_table_seats for select to authenticated
  using (exists (select 1 from public.card_tables t where t.id = table_id and public.is_club_member(t.club_id)));
create policy card_hands_select_own on public.card_hands for select to authenticated
  using (user_id = (select auth.uid()));

-- Reads only through the policies above; every write goes through the functions below.
revoke all on public.card_tables, public.card_table_seats, public.card_hands from anon;
revoke insert, update, delete, truncate on public.card_tables, public.card_table_seats, public.card_hands from authenticated;
revoke all on public.card_table_secrets from anon, authenticated;

create function public.create_card_table(p_club_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_id uuid;
begin
  if v_me is null or not public.is_club_member(p_club_id) then
    raise exception 'not a member of this club' using errcode = 'insufficient_privilege';
  end if;
  insert into public.card_tables (club_id, created_by) values (p_club_id, v_me) returning id into v_id;
  insert into public.card_table_seats (table_id, seat, user_id) values (v_id, 0, v_me);
  return v_id;
end $$;

/** Locks a table the caller's club owns, or fails as if it did not exist. */
create function public.card_table_for_update(p_table_id uuid) returns public.card_tables
language plpgsql security definer set search_path = '' as $$
declare
  t public.card_tables;
begin
  select * into t from public.card_tables where id = p_table_id for update;
  if not found or not public.is_club_member(t.club_id) then
    raise exception 'table not found' using errcode = 'no_data_found';
  end if;
  return t;
end $$;

/** Takes a seat (0–3) at a waiting table, or moves to another one. Seats 0 and 2 are team A. */
create function public.sit_card_table(p_table_id uuid, p_seat integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  t public.card_tables := public.card_table_for_update(p_table_id);
begin
  if t.status <> 'waiting' then
    raise exception 'the game has already started' using errcode = 'invalid_parameter_value';
  end if;
  if p_seat is null or p_seat not between 0 and 3 then
    raise exception 'no such seat' using errcode = 'invalid_parameter_value';
  end if;
  if exists (select 1 from public.card_table_seats where table_id = p_table_id and seat = p_seat and user_id <> v_me) then
    raise exception 'that seat is taken' using errcode = 'unique_violation';
  end if;
  delete from public.card_table_seats where table_id = p_table_id and user_id = v_me;
  insert into public.card_table_seats (table_id, seat, user_id) values (p_table_id, p_seat, v_me);
  update public.card_tables set updated_at = now() where id = p_table_id;
end $$;

/** Gets up from a waiting table; the table closes when nobody is left. */
create function public.leave_card_table(p_table_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  t public.card_tables := public.card_table_for_update(p_table_id);
begin
  if t.status <> 'waiting' then
    raise exception 'the game has already started' using errcode = 'invalid_parameter_value';
  end if;
  delete from public.card_table_seats where table_id = p_table_id and user_id = auth.uid();
  update public.card_tables
     set status = case when exists (select 1 from public.card_table_seats where table_id = p_table_id) then status else 'abandoned' end,
         updated_at = now()
   where id = p_table_id;
end $$;

/** Ends a waiting or running table for everyone: one of its players, or a club owner or admin. */
create function public.end_card_table(p_table_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  t public.card_tables := public.card_table_for_update(p_table_id);
begin
  if not exists (select 1 from public.card_table_seats where table_id = p_table_id and user_id = auth.uid())
     and coalesce(public.club_role_of_caller(t.club_id)::text, 'none') not in ('owner', 'admin') then
    raise exception 'only the players or a club admin can end this table' using errcode = 'insufficient_privilege';
  end if;
  if t.status in ('waiting', 'playing') then
    update public.card_tables set status = 'abandoned', updated_at = now() where id = p_table_id;
  end if;
end $$;

/** For the card-table Edge Function: the table, its seats and every card. */
create function public.card_table_load(p_table_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'table', to_jsonb(t),
    'seats', coalesce((select jsonb_agg(jsonb_build_object('seat', s.seat, 'user_id', s.user_id) order by s.seat)
                       from public.card_table_seats s where s.table_id = t.id), '[]'::jsonb),
    'state', (select x.state from public.card_table_secrets x where x.table_id = t.id)
  )
  from public.card_tables t where t.id = p_table_id
$$;

/**
 * For the card-table Edge Function: saves a move. False when the table moved on since it was
 * loaded (another move landed first) or is no longer running; nothing is written then.
 * p_hands is an array of the four hands, by seat.
 */
create function public.card_table_commit(
  p_table_id uuid, p_version integer, p_status text, p_view jsonb, p_state jsonb, p_hands jsonb
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  t public.card_tables;
begin
  if p_status not in ('playing', 'finished') then
    raise exception 'bad status %', p_status using errcode = 'invalid_parameter_value';
  end if;
  select * into t from public.card_tables where id = p_table_id for update;
  if not found or t.version <> p_version or t.status not in ('waiting', 'playing') then
    return false;
  end if;
  if t.status = 'waiting' and (select count(*) from public.card_table_seats where table_id = p_table_id) <> 4 then
    raise exception 'a table needs four players to start' using errcode = 'invalid_parameter_value';
  end if;
  update public.card_tables
     set status = p_status, view = p_view, winner = p_view ->> 'winner', version = p_version + 1, updated_at = now()
   where id = p_table_id;
  insert into public.card_table_secrets (table_id, state) values (p_table_id, p_state)
    on conflict (table_id) do update set state = excluded.state;
  insert into public.card_hands (table_id, seat, user_id, cards, version)
    select p_table_id, s.seat, s.user_id,
           array(select (c #>> '{}')::smallint from jsonb_array_elements(p_hands -> s.seat::integer) c),
           p_version + 1
      from public.card_table_seats s where s.table_id = p_table_id
    on conflict (table_id, seat) do update set user_id = excluded.user_id, cards = excluded.cards, version = excluded.version;
  return true;
end $$;

revoke execute on function public.create_card_table(uuid), public.sit_card_table(uuid, integer), public.leave_card_table(uuid),
  public.end_card_table(uuid) from public, anon;
grant execute on function public.create_card_table(uuid), public.sit_card_table(uuid, integer), public.leave_card_table(uuid),
  public.end_card_table(uuid) to authenticated;
revoke execute on function public.card_table_for_update(uuid) from public, anon, authenticated;
revoke execute on function public.card_table_load(uuid), public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.card_table_load(uuid), public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb) to service_role;

-- The table screen updates live (Realtime applies the read policies above).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.card_tables, public.card_table_seats, public.card_hands;
  end if;
end $$;
