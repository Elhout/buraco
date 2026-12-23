-- Fixes from the review of the card-games / watching / replay migrations.
--
-- 1. Deleting the account of whoever opened a finished table failed: the cascade deleted the table,
--    which nulled games.card_table_id on a frozen finished game. The opener is now optional on a
--    table (set null), a card game is marked for good with games.from_cards (the Cards board reads
--    that, not the link), and a frozen game may lose its table link.
-- 2. A failure while saving the game can no longer stop a table from finishing.
-- 3. Card games are snapshotted with the card target (2,000), and their rounds cannot be edited:
--    the server dealt and scored every hand.
-- 4. Replay cleanup runs only when a table finishes, and never touches a table still being played.

alter table public.card_tables alter column created_by drop not null;
alter table public.card_tables drop constraint card_tables_created_by_fkey,
  add constraint card_tables_created_by_fkey foreign key (created_by) references public.profiles (id) on delete set null;

alter table public.games add column from_cards boolean not null default false;
-- Mark the card games saved so far (finished games are frozen, so past the transition trigger).
alter table public.games disable trigger games_enforce_transition;
update public.games set from_cards = true where card_table_id is not null;
alter table public.games enable trigger games_enforce_transition;

-- Same as 20261125000000_restore_game, plus card_table_id may become null on a frozen game.
create or replace function public.enforce_game_transition() returns trigger
language plpgsql set search_path = '' as $$
declare
  -- Set (transaction-local) only inside edit_round_scores; clients cannot run set_config.
  v_owner_edit boolean := coalesce(current_setting('buraco.owner_edit', true), '') = 'on';
  -- Set (transaction-local) only inside restore_game.
  v_restore boolean := coalesce(current_setting('buraco.restore', true), '') = 'on';
  v_free_keys text[] := array['verified', 'host_id'] || case when v_owner_edit then array['winner_team'] else array[]::text[] end
    -- The link to a card table may drop (the table was deleted); the game stays a card game.
    || case when new.card_table_id is null then array['card_table_id'] else array[]::text[] end;
begin
  if new.config_snapshot is distinct from old.config_snapshot or new.club_id <> old.club_id then
    raise exception 'config_snapshot and club_id are immutable' using errcode = 'check_violation';
  end if;
  if v_restore and old.status = 'abandoned' and new.status = 'live' then
    new.finished_at := null;
    return new;
  end if;
  if old.status in ('finished', 'abandoned', 'expired') then
    if (to_jsonb(new) - v_free_keys) is distinct from (to_jsonb(old) - v_free_keys)
       or (old.verified and not new.verified)
       or (new.host_id is distinct from old.host_id and new.host_id is not null) then
      raise exception 'a % game is frozen', old.status using errcode = 'check_violation';
    end if;
    return new;
  end if;
  if new.status = old.status then
    return new;
  end if;
  if not (
    (old.status::text, new.status::text) in (
      ('draft', 'inviting'), ('draft', 'abandoned'),
      ('inviting', 'live'), ('inviting', 'expired'), ('inviting', 'abandoned'),
      ('live', 'finished'), ('live', 'abandoned'))
    or (old.status = 'draft' and new.status = 'live' and new.mode = 'ghost')
  ) then
    raise exception 'illegal game transition % -> %', old.status, new.status using errcode = 'check_violation';
  end if;
  if new.status = 'live' then
    new.started_at := coalesce(new.started_at, now());
  elsif new.status in ('finished', 'abandoned', 'expired') then
    new.finished_at := coalesce(new.finished_at, now());
  end if;
  return new;
end $$;

-- Same as 20261031000000_trusted_quick_start, plus the card target for games saved from a card table.
create or replace function public.snapshot_game_config() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'draft' then
    raise exception 'games must be created as draft' using errcode = 'check_violation';
  end if;
  select jsonb_build_object(
           'target_score', case when new.from_cards then 2000 else coalesce(t.target_score, c.target_score) end,
           'cut_bonus', c.cut_bonus,
           'allow_negative', c.allow_negative,
           'trust_ghost', c.trust_ghost_games)
    into new.config_snapshot
  from public.clubs c
  left join public.tournament_matches m on m.id = new.tournament_match_id
  left join public.tournament_rounds r on r.id = m.tournament_round_id
  left join public.tournaments t on t.id = r.tournament_id
  where c.id = new.club_id;
  return new;
end $$;

-- Rounds of a card game are what the server scored: no edits, no added cut bonuses. (Deleting is
-- left alone so a club or account deletion still cascades.)
create function public.freeze_card_game_rounds() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.games g where g.id = new.game_id and g.from_cards) then
    raise exception 'card games cannot be edited' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create function public.freeze_card_game_lines() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.rounds r join public.games g on g.id = r.game_id where r.id = new.round_id and g.from_cards) then
    raise exception 'card games cannot be edited' using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger rounds_freeze_card_games
  before update on public.rounds
  for each row execute function public.freeze_card_game_rounds();
create trigger round_lines_freeze_card_games
  before insert or update on public.round_lines
  for each row execute function public.freeze_card_game_lines();

-- Same as 20261223000000_card_games_count, marking the game as a card game.
create or replace function public.record_card_game(p_table_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  t public.card_tables;
  v_game uuid;
  v_results jsonb;
  t_totals public.v_game_totals;
begin
  select * into t from public.card_tables where id = p_table_id;
  v_results := coalesce(t.view -> 'results', '[]'::jsonb);
  if not found or t.status <> 'finished' or t.winner is null or jsonb_typeof(v_results) <> 'array'
     or jsonb_array_length(v_results) = 0
     or (select count(*) from public.card_table_seats where table_id = p_table_id) <> 4
     or exists (select 1 from public.games where card_table_id = p_table_id) then
    return null;
  end if;

  perform set_config('buraco.card_game', 'on', true);

  insert into public.games (club_id, host_id, mode, status, card_table_id, from_cards)
  values (t.club_id, t.created_by, 'normal', 'draft', p_table_id, true)
  returning id into v_game;

  -- Card seats 0..3 become seats 1..4; seats 0 and 2 are team A, as at the table.
  insert into public.game_seats (game_id, seat, team, user_id, invite_status, confirmed_at, is_scorekeeper, verified_at)
  select v_game, s.seat + 1, case when s.seat % 2 = 0 then 'A' else 'B' end::public.team, s.user_id,
         'confirmed', now(), s.seat in (0, 1), now()
  from public.card_table_seats s
  where s.table_id = p_table_id;

  update public.games set status = 'inviting' where id = v_game;
  update public.games set status = 'live', started_at = t.created_at where id = v_game;

  insert into public.rounds (game_id, round_no, team_a_score, team_b_score, entered_by_seat, status, confirmed_by_seat, confirmed_at)
  select v_game, r.n::integer,
         coalesce((r.h #>> '{score,A,total}')::integer, 0) + coalesce((r.h #>> '{minimumPenalty,A}')::integer, 0),
         coalesce((r.h #>> '{score,B,total}')::integer, 0) + coalesce((r.h #>> '{minimumPenalty,B}')::integer, 0),
         1, 'confirmed', 2, now()
  from jsonb_array_elements(v_results) with ordinality as r(h, n);

  update public.games
     set status = 'finished', winner_team = t.winner::public.team, verified = true
   where id = v_game;

  perform set_config('buraco.card_game', 'off', true);

  select * into t_totals from public.v_game_totals where game_id = v_game;
  perform public.enqueue_notification(
    array(select m.user_id from public.club_members m where m.club_id = t.club_id),
    'game_finished', '/game/' || v_game,
    jsonb_build_object('winner', t.winner, 'a', t_totals.team_a_total, 'b', t_totals.team_b_total,
                       'team_a', public.team_names(v_game, 'A'), 'team_b', public.team_names(v_game, 'B')),
    v_game);
  return v_game;
end $$;

-- Same as 20261224000000_card_watch_replay; record_card_game errors no longer block the finish,
-- and the replay cleanup runs only on a finish and only over tables that are over.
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
  if p_status = 'finished' then
    -- Saving the game must never stop the table from finishing: on any error the table still
    -- ends (and replays), and the problem is logged.
    begin
      perform public.record_card_game(p_table_id);
    exception when others then
      raise warning 'record_card_game failed for table %: %', p_table_id, sqlerrm;
    end;
    -- Replays of tables over for more than 3 days go (running tables keep theirs).
    delete from public.card_table_frames f
     using public.card_tables o
     where o.id = f.table_id and o.status in ('finished', 'abandoned') and o.updated_at < now() - public.card_replay_days();
  end if;
  return true;
end $$;

-- Same as 20261223000000_card_games_count, reading from_cards.
create or replace view public.v_card_player_stats with (security_invoker = true) as
with ordered as (
  select pg.*,
         row_number() over (partition by pg.club_id, pg.user_id order by pg.finished_at, pg.game_id) as n,
         row_number() over (partition by pg.club_id, pg.user_id, pg.outcome = 'win' order by pg.finished_at, pg.game_id) as n_same
  from public.v_player_games pg
  where exists (select 1 from public.games g where g.id = pg.game_id and g.from_cards)
),
win_runs as (
  select club_id, user_id, count(*) as len, max(n) as last_n
  from ordered where outcome = 'win'
  group by club_id, user_id, n - n_same
),
totals as (
  select club_id, user_id,
         count(*)::integer as games,
         count(*) filter (where outcome = 'win')::integer as wins,
         count(*) filter (where outcome = 'loss')::integer as losses,
         count(*) filter (where outcome = 'draw')::integer as draws,
         round(avg(points_for), 1) as avg_points_per_game,
         round(sum(points_for)::numeric / nullif(sum(rounds_played), 0), 1) as avg_points_per_round,
         max(points_for - points_against) filter (where outcome = 'win') as biggest_win_margin,
         max(rounds_played) as longest_game_rounds,
         sum(cuts)::integer as cuts,
         max(n) as last_n
  from ordered
  group by club_id, user_id
)
select t.club_id, t.user_id, t.games, t.wins, t.losses, t.draws,
       round(t.wins::numeric / t.games, 4) as win_rate,
       t.avg_points_per_game, t.avg_points_per_round, t.biggest_win_margin, t.longest_game_rounds,
       t.cuts,
       round(t.cuts::numeric / t.games, 2) as cuts_per_game,
       coalesce((select r.len from win_runs r
                 where r.club_id = t.club_id and r.user_id = t.user_id and r.last_n = t.last_n), 0)::integer as current_streak,
       coalesce((select max(r.len) from win_runs r
                 where r.club_id = t.club_id and r.user_id = t.user_id), 0)::integer as best_streak
from totals t;

revoke execute on function public.freeze_card_game_rounds(), public.freeze_card_game_lines() from public, anon, authenticated;
revoke execute on function public.record_card_game(uuid) from public, anon, authenticated;
revoke execute on function public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb) to service_role;
