-- Watching and replays at online card tables (docs/SPEC.md, "Cards tab").
--
-- Watching: a club member who is not playing may watch a running table from ONE player's seat and
-- sees that player's hand only. They cannot switch to another player at the same table (they could
-- otherwise collect every hand and pass it on).
--
-- Replays: every saved move is kept as a frame (the public view plus all four hands). Frames can be
-- read by club members only once the table is over (finished or ended), and are kept 3 days after
-- the table's last activity: older ones are hidden at once and deleted on the next table write.

create table public.card_table_watchers (
  table_id   uuid not null references public.card_tables (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  seat       smallint not null check (seat between 0 and 3),
  created_at timestamptz not null default now(),
  primary key (table_id, user_id)
);

create table public.card_table_frames (
  table_id   uuid not null references public.card_tables (id) on delete cascade,
  version    integer not null,
  frame      jsonb not null,
  created_at timestamptz not null default now(),
  primary key (table_id, version)
);

alter table public.card_table_watchers enable row level security;
alter table public.card_table_frames enable row level security;

create policy card_table_watchers_select on public.card_table_watchers for select to authenticated
  using (exists (select 1 from public.card_tables t where t.id = table_id and public.is_club_member(t.club_id)));

-- How long a replay stays available after the table's last activity.
create function public.card_replay_days() returns interval
language sql immutable set search_path = '' as $$ select interval '3 days' $$;

create policy card_table_frames_select on public.card_table_frames for select to authenticated
  using (exists (
    select 1 from public.card_tables t
    where t.id = table_id
      and t.status in ('finished', 'abandoned')
      and t.updated_at > now() - public.card_replay_days()
      and public.is_club_member(t.club_id)));

-- A watcher reads the hand of the seat they chose (on top of each player reading their own).
create policy card_hands_select_watched on public.card_hands for select to authenticated
  using (exists (
    select 1 from public.card_table_watchers w
    where w.table_id = card_hands.table_id and w.seat = card_hands.seat and w.user_id = (select auth.uid())));

revoke all on public.card_table_watchers, public.card_table_frames from anon;
revoke insert, update, delete, truncate on public.card_table_watchers, public.card_table_frames from authenticated;

/** Watch a running table from one player's seat. Choosing the same seat again is fine; another is refused. */
create function public.watch_card_table(p_table_id uuid, p_seat integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  t public.card_tables := public.card_table_for_update(p_table_id);
  v_current smallint;
begin
  if p_seat is null or p_seat not between 0 and 3 then
    raise exception 'no such seat' using errcode = 'invalid_parameter_value';
  end if;
  if t.status <> 'playing' then
    raise exception 'this table is not being played' using errcode = 'invalid_parameter_value';
  end if;
  if exists (select 1 from public.card_table_seats where table_id = p_table_id and user_id = v_me) then
    raise exception 'players cannot watch their own table' using errcode = 'invalid_parameter_value';
  end if;
  select seat into v_current from public.card_table_watchers where table_id = p_table_id and user_id = v_me;
  if found then
    if v_current <> p_seat then
      raise exception 'already watching another player at this table' using errcode = 'invalid_parameter_value';
    end if;
    return;
  end if;
  insert into public.card_table_watchers (table_id, user_id, seat) values (p_table_id, v_me, p_seat);
end $$;

-- Same as 20261223000000_card_games_count, plus a replay frame for every save and the 3-day cleanup.
create or replace function public.card_table_commit(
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
  -- The hand results only where a hand ended (the replay's summaries); the totals are in every frame.
  insert into public.card_table_frames (table_id, version, frame)
  values (p_table_id, p_version + 1, jsonb_build_object(
    'view', case when p_view ->> 'phase' = 'over' then p_view else p_view - 'results' end,
    'hands', p_hands));
  delete from public.card_table_frames f
   using public.card_tables o
   where o.id = f.table_id and o.updated_at < now() - public.card_replay_days();
  if p_status = 'finished' then
    perform public.record_card_game(p_table_id);
  end if;
  return true;
end $$;

create index card_tables_updated_idx on public.card_tables (updated_at);

grant select on public.card_table_watchers, public.card_table_frames to authenticated;

revoke execute on function public.watch_card_table(uuid, integer) from public, anon;
grant execute on function public.watch_card_table(uuid, integer) to authenticated;
revoke execute on function public.card_replay_days() from public, anon;
grant execute on function public.card_replay_days() to authenticated;
revoke execute on function public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb) to service_role;
