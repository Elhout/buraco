-- Card tables: an optional turn timer (30, 45 or 60 seconds), chosen when the table is opened.
-- When a player's time runs out, the card-table Edge Function lets the computer play that turn
-- (the deadline itself lives in the table's view, written by the Edge Function).

alter table public.card_tables
  add column turn_seconds smallint check (turn_seconds in (30, 45, 60));

drop function public.create_card_table(uuid);

create function public.create_card_table(p_club_id uuid, p_turn_seconds integer default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_id uuid;
begin
  if v_me is null or not public.is_club_member(p_club_id) then
    raise exception 'not a member of this club' using errcode = 'insufficient_privilege';
  end if;
  if p_turn_seconds is not null and p_turn_seconds not in (30, 45, 60) then
    raise exception 'turn time must be 30, 45 or 60 seconds' using errcode = 'invalid_parameter_value';
  end if;
  insert into public.card_tables (club_id, created_by, turn_seconds) values (p_club_id, v_me, p_turn_seconds) returning id into v_id;
  insert into public.card_table_seats (table_id, seat, user_id) values (v_id, 0, v_me);
  return v_id;
end $$;

revoke execute on function public.create_card_table(uuid, integer) from public, anon;
grant execute on function public.create_card_table(uuid, integer) to authenticated;
