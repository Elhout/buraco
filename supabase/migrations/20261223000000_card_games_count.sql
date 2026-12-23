-- Online card games count on the leaderboard (docs/SPEC.md, "Cards tab", phase 4).
--
-- When an online card table finishes, card_table_commit saves it as a normal scoreboard game:
-- finished and verified (the server dealt and scored every hand, so there is nothing to confirm),
-- one confirmed round per hand, the four players in their teams. History, stats, the club board
-- and the "game over" push then work as for any game. v_card_player_stats is the same board over
-- card games only (the Cards board on the Players tab). Practice games never reach the server.
-- Tables ended early (abandoned) do not count.

alter table public.games
  add column card_table_id uuid unique references public.card_tables (id) on delete set null;

-- A player may also be seated in a live paper game: a finished card game is history, not a seat.
-- Same as 20261103000000_one_game_at_a_time, plus the transaction-local buraco.card_game flag that
-- only record_card_game sets (clients cannot run set_config).
create or replace function public.assert_player_free() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('buraco.card_game', true), '') = 'on' then
    return new;
  end if;
  if new.user_id is not null and exists (
    select 1
    from public.game_seats s
    join public.games g on g.id = s.game_id
    where s.user_id = new.user_id
      and s.game_id <> new.game_id
      and g.status in ('inviting', 'live')
  ) then
    raise exception 'player is already playing another game' using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- Same as 20261026000000_hardening, skipping recorded card games (they are never in progress).
create or replace function public.limit_active_games() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('buraco.card_game', true), '') = 'on' then
    return new;
  end if;
  if new.tournament_match_id is null and (
    select count(*) from public.games
    where host_id = new.host_id and tournament_match_id is null and status in ('draft', 'inviting', 'live')
  ) >= 5 then
    raise exception 'too many games in progress' using errcode = 'invalid_parameter_value';
  end if;
  return new;
end $$;

/**
 * Saves a finished card table as a finished, verified game. Each hand in view.results becomes a
 * confirmed round: the hand's score plus the 75 points rule penalty, so the totals match the table.
 * Rounds are inserted already confirmed, so no live-score push goes out; the club gets the usual
 * "game over" push. Returns the game id, or null when there is nothing to save.
 */
create function public.record_card_game(p_table_id uuid) returns uuid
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

  insert into public.games (club_id, host_id, mode, status, card_table_id)
  values (t.club_id, t.created_by, 'normal', 'draft', p_table_id)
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

-- Same as 20261127000000_card_tables, plus saving the game when the table finishes.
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
  if p_status = 'finished' then
    perform public.record_card_game(p_table_id);
  end if;
  return true;
end $$;

-- The club board over online card games only (same columns as v_player_stats).
create view public.v_card_player_stats with (security_invoker = true) as
with ordered as (
  select pg.*,
         row_number() over (partition by pg.club_id, pg.user_id order by pg.finished_at, pg.game_id) as n,
         row_number() over (partition by pg.club_id, pg.user_id, pg.outcome = 'win' order by pg.finished_at, pg.game_id) as n_same
  from public.v_player_games pg
  where exists (select 1 from public.games g where g.id = pg.game_id and g.card_table_id is not null)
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

revoke all on public.v_card_player_stats from anon;
grant select on public.v_card_player_stats to authenticated;

revoke execute on function public.record_card_game(uuid) from public, anon, authenticated;
revoke execute on function public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.card_table_commit(uuid, integer, text, jsonb, jsonb, jsonb) to service_role;
