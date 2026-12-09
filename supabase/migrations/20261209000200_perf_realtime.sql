-- =============================================================================
-- 반응 속도 개선
--  1) 방 잠금 경합 줄이기: 하트비트는 방 잠금 없이 처리하고, 서버 정비(_maintain)는
--     "잠금을 바로 얻을 수 있을 때만" 실행한다. 학생 행동(_playing)은 매번 정비하지 않는다.
--  2) 실시간 알림을 postgres_changes(테이블 변경 감시)에서 Broadcast(비공개 채널)로 바꾼다.
--     DB 함수가 realtime.send로 작은 신호를 보내고, 채널 권한은 realtime.messages RLS로 확인한다.
--     주제(topic): room:<방 id>(방 전체), act:<방 id>(교사용 활동), player:<학생 id>(내 신호)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 신호 보내기 (버전 행은 하트비트 비교용으로 계속 유지)
-- ---------------------------------------------------------------------------
-- realtime.send는 실패해도 경고만 남기므로 게임 처리를 막지 않는다 (보조 확인·하트비트가 메운다)
create or replace function public._signal(p_topic text, p_payload jsonb default '{}') returns void
language sql as $$
  select realtime.send(p_payload, 'sig', p_topic, true);
$$;

create or replace function public._bump_activity(p_room_id uuid) returns void
language sql as $$
  select public._signal('act:' || p_room_id);
$$;

create or replace function public._bump_room(p_room_id uuid) returns void
language plpgsql as $$
declare v int;
begin
  update public.room_signals set version = version + 1, updated_at = now() where room_id = p_room_id
  returning version into v;
  perform public._signal('room:' || p_room_id, jsonb_build_object('v', v));
  perform public._signal('act:' || p_room_id);
end $$;

create or replace function public._bump_players(p_room_id uuid, p_players uuid[]) returns void
language plpgsql as $$
declare x record;
begin
  for x in
    insert into public.player_signals as s (player_id, room_id, version, updated_at)
    select distinct u, p_room_id, 1, now() from unnest(p_players) as u where u is not null
    on conflict (player_id) do update set version = s.version + 1, updated_at = now()
    returning s.player_id, s.version
  loop
    perform public._signal('player:' || x.player_id, jsonb_build_object('v', x.version));
  end loop;
  perform public._signal('act:' || p_room_id);
end $$;

-- 채널 구독 권한: 방 참가자는 room, 교사는 act, 학생 본인은 player 주제만 받을 수 있다.
create or replace function public.can_listen(p_topic text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  v_kind text := split_part(coalesce(p_topic, ''), ':', 1);
  v_raw text := split_part(coalesce(p_topic, ''), ':', 2);
  v_id uuid;
begin
  if v_raw !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return false;
  end if;
  v_id := v_raw::uuid;
  return case v_kind
    when 'room' then public.is_room_member(v_id)
    when 'act' then public.is_room_teacher(v_id)
    when 'player' then public.is_my_player(v_id)
    else false
  end;
end $$;
revoke execute on function public.can_listen(text) from public, anon;
grant execute on function public.can_listen(text) to authenticated;

revoke execute on function public._signal(text, jsonb) from public, anon, authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists potion_listen on realtime.messages';
    execute $p$create policy potion_listen on realtime.messages for select to authenticated
      using (realtime.messages.extension = 'broadcast' and public.can_listen(realtime.topic()))$p$;
  end if;
end $$;

-- 신호 테이블은 더 이상 postgres_changes로 내보내지 않는다 (WAL 감시 비용 절약)
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['room_signals', 'room_activity', 'player_signals'] loop
      if exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime drop table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 정비: 잠금을 바로 얻을 수 있을 때만 (다른 처리가 진행 중이면 그쪽이 끝난 뒤 다음 기회에)
-- ---------------------------------------------------------------------------
create or replace function public._try_maintain(p_room_id uuid, p_force boolean default false) returns boolean
language plpgsql as $$
begin
  if not pg_try_advisory_xact_lock(hashtextextended(p_room_id::text, 7)) then
    return false;
  end if;
  perform public._maintain(p_room_id, p_force);
  return true;
end $$;
revoke execute on function public._try_maintain(uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 하트비트: 방 잠금 없이 접속 시각만 갱신 (카드 복구가 필요할 때만 잠금)
-- ---------------------------------------------------------------------------
create or replace function public.heartbeat(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
  st public.player_round_states;
  v_was_offline boolean;
begin
  p := public._my_player(p_room_id);
  perform public._rate_limit('hb:' || p.id, 40, interval '1 minute');
  v_was_offline := p.last_seen_at < now() - interval '20 seconds';
  update public.players set last_seen_at = now() where id = p.id;
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is not null and r.status = 'playing' then
    select * into st from public.player_round_states where round_id = r.current_round_id and player_id = p.id;
    if st.reclaimed then
      -- 카드를 회수당한 뒤 돌아온 학생 복구: 잠금 뒤에 다시 확인
      perform public._lock_room(p_room_id);
      p := public._my_player(p_room_id);
      select * into r from public.rooms where id = p_room_id;
      select * into st from public.player_round_states where round_id = r.current_round_id and player_id = p.id for update;
      if found and st.reclaimed and r.status = 'playing' then
        perform public._restore_cards(r.current_round_id, p.id, st.target_ml,
          case when (select settings->>'step' from public.game_rounds where id = r.current_round_id) = '10' then 10 else 100 end);
        update public.player_round_states set reclaimed = false, phase = 'idle' where id = st.id;
        perform public._log(p_room_id, r.current_round_id, p.id, 'returned', '{}');
        perform public._bump_room(p_room_id);
        perform public._bump_players(p_room_id, array[p.id]);
      end if;
      perform public._maintain(p_room_id);
    else
      if v_was_offline then
        perform public._bump_activity(p_room_id);
      end if;
      if r.last_maintained_at is null or r.last_maintained_at < now() - interval '1 second' then
        perform public._try_maintain(p_room_id);
      end if;
    end if;
  end if;
  return jsonb_build_object(
    'server_now', now(),
    'room_version', (select version from public.room_signals where room_id = p_room_id),
    'player_version', (select version from public.player_signals where player_id = p.id)
  );
end $$;

-- ---------------------------------------------------------------------------
-- tick (마감 시각에 보내는 정비 요청): 다른 처리가 잠금을 쥐고 있으면 기다리지 않고 busy로 답한다.
-- ---------------------------------------------------------------------------
create or replace function public.tick(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_done boolean;
begin
  if not public.is_room_member(p_room_id) then perform public._err('NOT_IN_ROOM'); end if;
  perform public._rate_limit('tick:' || public._uid(), 60, interval '1 minute');
  v_done := public._try_maintain(p_room_id, true);
  return jsonb_build_object('server_now', now(), 'busy', not v_done);
end $$;

-- ---------------------------------------------------------------------------
-- 학생 행동 공통 준비: 전체 정비 대신 "게임 시간 종료"만 확인한다
-- (가위바위보 시간 초과·접속 끊김·자동 매칭은 하트비트와 tick이 처리)
-- ---------------------------------------------------------------------------
create or replace function public._playing(p_room_id uuid, out p public.players, out g public.game_rounds, out st public.player_round_states, out r public.rooms)
language plpgsql as $$
begin
  perform public._lock_room(p_room_id);
  p := public._my_player(p_room_id);
  update public.players set last_seen_at = now() where id = p.id;
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is null then perform public._err('NOT_STARTED'); end if;
  select * into g from public.game_rounds where id = r.current_round_id;
  if g.status = 'playing' and now() >= g.ends_at then
    perform public._maintain(p_room_id, true);
    select * into g from public.game_rounds where id = r.current_round_id;
  end if;
  if g.status = 'paused' then perform public._err('PAUSED'); end if;
  if g.status <> 'playing' then perform public._err('ROUND_OVER'); end if;
  select * into st from public.player_round_states where round_id = g.id and player_id = p.id for update;
  if not found then perform public._err('NOT_IN_ROUND'); end if;
  if st.phase = 'away' then perform public._err('RECONNECTING'); end if;
end $$;

revoke execute on function public._bump_room(uuid), public._bump_players(uuid, uuid[]), public._bump_activity(uuid), public._playing(uuid)
  from public, anon, authenticated;
