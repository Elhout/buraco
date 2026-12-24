-- Table voice chat and screenshot notices (docs/SPEC.md, "Cards tab").
--
-- Voice is peer to peer (WebRTC) between the people at one online table. The database only
-- carries the signalling: card_voice_signal checks who is calling, stamps the sender and their
-- role, and broadcasts the message on the table's private Realtime topic ("card-voice:<table>").
-- Nobody can broadcast into that topic directly, so a message's sender and role can be trusted.
-- Players may talk; watchers may only listen: a watcher can never offer a connection, and the
-- answer they send may not carry a sending direction, so no player's app ever accepts their sound.
--
-- Screenshots: a phone that sees a screenshot at a table reports it (report_card_screenshot);
-- everyone at the table (players and watchers) reads the row and shows a notice.

/** How the caller is at a table: 'player' (seated), 'watcher', or null (neither). */
create function public.card_table_role(p_table_id uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.card_table_seats s where s.table_id = p_table_id and s.user_id = (select auth.uid())) then 'player'
    when exists (select 1 from public.card_table_watchers w where w.table_id = p_table_id and w.user_id = (select auth.uid())) then 'watcher'
  end
$$;

/** The caller's role at the table a voice topic belongs to; null for any other topic. */
create function public.card_voice_topic_role(p_topic text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_topic ~ '^card-voice:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then public.card_table_role(substring(p_topic from 12)::uuid)
  end
$$;

/**
 * Sends one voice signalling message to everyone at the table (p_to null: hello, state, bye) or
 * to one person there (here, offer, answer, ice). The receivers get
 * {from, role, to, kind, data} with `from` and `role` set here, never by the sender.
 */
create function public.card_voice_signal(p_table_id uuid, p_to uuid, p_kind text, p_data jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_role text := public.card_table_role(p_table_id);
  v_to_role text;
  v_status text;
  v_data jsonb := coalesce(p_data, '{}'::jsonb);
begin
  if v_me is null or v_role is null then
    raise exception 'you are not at this table' using errcode = 'insufficient_privilege';
  end if;
  select status into v_status from public.card_tables where id = p_table_id;
  if v_status is distinct from 'playing' and v_status is distinct from 'finished' then
    raise exception 'this table is not being played' using errcode = 'invalid_parameter_value';
  end if;
  if p_kind is null or p_kind not in ('hello', 'here', 'offer', 'answer', 'ice', 'state', 'bye') then
    raise exception 'unknown kind of message' using errcode = 'invalid_parameter_value';
  end if;
  if octet_length(v_data::text) > 16000 then
    raise exception 'message too large' using errcode = 'invalid_parameter_value';
  end if;

  if p_to is null then
    if p_kind not in ('hello', 'state', 'bye') then
      raise exception 'this message needs a receiver' using errcode = 'invalid_parameter_value';
    end if;
  else
    if p_to = v_me then
      raise exception 'you cannot signal yourself' using errcode = 'invalid_parameter_value';
    end if;
    v_to_role := case
      when exists (select 1 from public.card_table_seats s where s.table_id = p_table_id and s.user_id = p_to) then 'player'
      when exists (select 1 from public.card_table_watchers w where w.table_id = p_table_id and w.user_id = p_to) then 'watcher'
    end;
    if v_to_role is null then
      raise exception 'the receiver is not at this table' using errcode = 'invalid_parameter_value';
    end if;
  end if;

  if v_role = 'watcher' then
    -- Watchers listen only. Players connect to them, never the other way round, and two watchers
    -- never connect; what a watcher answers may only receive.
    if p_kind = 'offer' or v_to_role = 'watcher' then
      raise exception 'watchers cannot do that' using errcode = 'insufficient_privilege';
    end if;
    if p_kind = 'answer' and (
      coalesce(v_data ->> 'sdp', '') !~ 'a=(recvonly|inactive)'
      or (v_data ->> 'sdp') ~ 'a=(sendrecv|sendonly)'
    ) then
      raise exception 'watchers listen only' using errcode = 'insufficient_privilege';
    end if;
    if p_kind in ('hello', 'here', 'state') then
      v_data := v_data || jsonb_build_object('muted', true);
    end if;
  end if;

  perform realtime.send(
    jsonb_build_object('from', v_me, 'role', v_role, 'to', p_to, 'kind', p_kind, 'data', v_data),
    'signal',
    'card-voice:' || p_table_id::text,
    true
  );
end $$;

revoke execute on function public.card_table_role(uuid), public.card_voice_topic_role(text),
  public.card_voice_signal(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.card_table_role(uuid), public.card_voice_topic_role(text),
  public.card_voice_signal(uuid, uuid, text, jsonb) to authenticated;

-- Who may join a table's private voice topic: its players and its watchers. There is no insert
-- policy on purpose: messages only enter through card_voice_signal.
do $$
begin
  if to_regclass('realtime.messages') is not null and to_regprocedure('realtime.topic()') is not null then
    execute $policy$
      create policy card_voice_listen on realtime.messages for select to authenticated
        using (realtime.messages.extension = 'broadcast' and public.card_voice_topic_role((select realtime.topic())) is not null)
    $policy$;
  else
    raise notice 'realtime.messages not found: the voice topic policy was not created';
  end if;
end $$;

-- ================================================================ screenshots

create table public.card_table_screenshots (
  id         bigint generated always as identity primary key,
  table_id   uuid not null references public.card_tables (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index card_table_screenshots_table_idx on public.card_table_screenshots (table_id, user_id, created_at desc);

alter table public.card_table_screenshots enable row level security;

create policy card_table_screenshots_select on public.card_table_screenshots for select to authenticated
  using (public.card_table_role(table_id) is not null);

revoke all on public.card_table_screenshots from anon;
revoke insert, update, delete, truncate on public.card_table_screenshots from authenticated;
grant select on public.card_table_screenshots to authenticated;

/**
 * Someone at the table (a player or a watcher) took a screenshot: record it so everyone there is
 * told. At most one notice per person per table every 10 seconds; false when it was held back.
 */
create function public.report_card_screenshot(p_table_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := auth.uid();
  v_status text;
begin
  if v_me is null or public.card_table_role(p_table_id) is null then
    raise exception 'you are not at this table' using errcode = 'insufficient_privilege';
  end if;
  -- One at a time per table, so two reports at once cannot both slip under the limit.
  select status into v_status from public.card_tables where id = p_table_id for update;
  if v_status is distinct from 'playing' and v_status is distinct from 'finished' then
    raise exception 'this table is not being played' using errcode = 'invalid_parameter_value';
  end if;
  if exists (
    select 1 from public.card_table_screenshots
    where table_id = p_table_id and user_id = v_me and created_at > now() - interval '10 seconds'
  ) then
    return false;
  end if;
  insert into public.card_table_screenshots (table_id, user_id) values (p_table_id, v_me);
  return true;
end $$;

revoke execute on function public.report_card_screenshot(uuid) from public, anon;
grant execute on function public.report_card_screenshot(uuid) to authenticated;

-- The notice reaches everyone at the table live (Realtime applies the read policy above).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.card_table_screenshots;
  end if;
end $$;
