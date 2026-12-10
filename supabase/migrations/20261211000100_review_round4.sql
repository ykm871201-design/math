-- 코드 리뷰(4차) 반영 — Antigravity(Gemini Neon) · GPT Astra 6 교차 리뷰
--  1) 모둠 수 상한 12 → 40: 25명 이상 2인 모둠(13개 이상)도 편성되도록
--  2) 퇴장·강퇴된 학생이 「친구 찾는 중」으로 남아 다시 매칭되지 않게
--  3) 하트비트 복귀 경로: 방 잠금을 얻은 뒤 학생 자격을 다시 확인 (그 사이 강퇴·퇴장되면 카드를 돌려주지 않음)
--  4) 끝난 라운드에서 퇴장·강퇴해도 최종 손패를 회수하지 않음 (결과 보존)
--  5) 라운드가 끝날 때 학생 참여 상태를 기록 → 지난 회차 결과·모둠 순위가 이후 퇴장·강퇴로 바뀌지 않음
--  6) 재개할 때 승리 조건 다시 확인 (멈춘 동안 퇴장·강퇴로 모둠이 완성된 경우)
--  7) 승리 규칙(teamWinRule·endOnFirstWin)을 게임 중 바꾸면 진행 중 라운드에도 반영하고, 모든 판정이 라운드 기록을 본다
--  8) join_room 거절도 {ok:false, code}로 돌려줘 횟수 제한 기록이 되돌려지지 않게
--  9) 보급 상자를 열어 둔 채 미션을 완료하면 상자를 닫고 카드를 보급 더미로 돌림
-- 10) 게임 중 보호 기능을 끄면 보호 표시를 풀고, 보호 해제 요청은 언제나 받음
-- (내부 함수는 CREATE OR REPLACE 때 search_path 설정이 지워지므로 모두 다시 명시한다)

alter table public.player_round_states add column if not exists final_status text
  check (final_status in ('active', 'left', 'kicked'));
-- 이미 끝난 라운드는 지금 상태로 고정한다 (지금까지 보이던 결과 그대로, 앞으로는 바뀌지 않음)
update public.player_round_states s set final_status = p.status
  from public.players p, public.game_rounds g
 where p.id = s.player_id and g.id = s.round_id and g.status = 'finished' and s.final_status is null;

create or replace function public.set_teams(p_room_id uuid, p_teams jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  t jsonb;
  v_tid uuid;
  i int := 0;
  v_ids uuid[];
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._err('IN_PROGRESS'); end if;
  -- 최대 40명 × 2인 모둠 = 20개, 가상 학생까지 고려해 40개까지 (화면의 「모둠 추가」도 같은 상한)
  if p_teams is null or jsonb_typeof(p_teams) <> 'array' or jsonb_array_length(p_teams) > 40 then perform public._err('BAD_TEAMS'); end if;
  select coalesce(array_agg(x::uuid), '{}') into v_ids from jsonb_array_elements(p_teams) e, jsonb_array_elements_text(e->'player_ids') x;
  if (select count(*) from unnest(v_ids)) <> (select count(distinct x) from unnest(v_ids) x) then perform public._err('BAD_TEAMS'); end if;
  if exists (select 1 from unnest(v_ids) x where not exists (select 1 from public.players p where p.id = x and p.room_id = p_room_id and p.status = 'active')) then
    perform public._err('BAD_TEAMS');
  end if;
  update public.players set team_id = null where room_id = p_room_id;
  delete from public.teams where room_id = p_room_id;
  for t in select * from jsonb_array_elements(p_teams) loop
    i := i + 1;
    insert into public.teams (room_id, name, avatar, color, sort_order)
    values (p_room_id, left(coalesce(t->>'name', i || '모둠'), 20), coalesce(t->>'avatar', 'fox'), coalesce(t->>'color', '#805438'), i)
    returning id into v_tid;
    update public.players set team_id = v_tid
     where room_id = p_room_id and id in (select x::uuid from jsonb_array_elements_text(t->'player_ids') x);
  end loop;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- 2) 매칭을 요청하는 학생도 방에 남아 있는 학생이어야 한다 (상대 후보만 확인하던 것 보완)
create or replace function public._try_pair(p_round_id uuid, p_player_id uuid) returns uuid
language plpgsql set search_path = public, extensions as $$
declare
  v_round public.game_rounds;
  v_room public.rooms;
  me record;
  cand record;
  v_match uuid;
begin
  select * into v_round from public.game_rounds where id = p_round_id;
  if v_round.status <> 'playing' then return null; end if;
  select * into v_room from public.rooms where id = v_round.room_id;
  select s.*, p.team_id into me
    from public.player_round_states s join public.players p on p.id = s.player_id
   where s.round_id = p_round_id and s.player_id = p_player_id and p.status = 'active';
  if not found or me.phase <> 'searching' then return null; end if;

  select s.player_id, s.target_ml, p.team_id,
         (case when v_room.game_mode = 'team' and p.team_id is distinct from me.team_id then 100 else 0 end)
       + (case when exists (select 1 from public.cards c where c.round_id = p_round_id and c.owner_player_id = s.player_id and c.location = 'hand'
                              and c.value_ml = me.target_ml and c.unit = me.target_unit and not c.is_protected)
                 or exists (select 1 from public.cards c where c.round_id = p_round_id and c.owner_player_id = me.player_id and c.location = 'hand'
                              and c.value_ml = s.target_ml and c.unit = s.target_unit and not c.is_protected)
               then 40 else 0 end)
       + least(60, extract(epoch from now() - coalesce(s.searching_since, now()))::int)
       - (case when s.player_id = any (me.recent_opponents[1:2]) then 60 else 0 end)
       + random() * 5 as score
    into cand
    from public.player_round_states s join public.players p on p.id = s.player_id
   where s.round_id = p_round_id and s.player_id <> p_player_id and s.phase = 'searching'
     and p.status = 'active' and s.question_completed and not s.mission_completed
     and public._is_online(p)
   order by score desc
   limit 1;
  if cand.player_id is null then return null; end if;

  insert into public.matches (round_id, player_a_id, player_b_id, opponent_kind, selection_deadline)
  values (p_round_id, p_player_id, cand.player_id, 'player', now() + make_interval(secs => (v_room.settings->>'rpsSeconds')::int))
  returning id into v_match;
  update public.player_round_states
     set phase = 'in_match', current_match_id = v_match, searching_since = null,
         recent_opponents = (array[case when player_id = p_player_id then cand.player_id else p_player_id end] || recent_opponents)[1:3]
   where round_id = p_round_id and player_id in (p_player_id, cand.player_id);
  perform public._bump_players(v_room.id, array[p_player_id, cand.player_id]);
  return v_match;
end $$;

create or replace function public._maintain(p_room_id uuid, p_force boolean default false)
returns void language plpgsql set search_path = public, extensions as $$
declare
  v_room public.rooms;
  v_round public.game_rounds;
  m public.matches;
  s record;
  v_has_a boolean;
  v_has_b boolean;
  v_on_a boolean;
  v_on_b boolean;
  v_grace int;
  v_reclaimed int := 0;
begin
  select * into v_room from public.rooms where id = p_room_id;
  if v_room.current_round_id is null then return; end if;
  if not p_force and v_room.last_maintained_at is not null and v_room.last_maintained_at > now() - interval '1 second' then
    return;
  end if;
  update public.rooms set last_maintained_at = now() where id = p_room_id;
  select * into v_round from public.game_rounds where id = v_room.current_round_id;
  if v_round.status <> 'playing' then return; end if;

  -- 1) 게임 시간 종료
  if now() >= v_round.ends_at then
    perform public._finish_round(v_round.id, 'time_up');
    return;
  end if;

  -- 2) 가위바위보 선택 시간 초과
  for m in select * from public.matches where round_id = v_round.id and status = 'choosing' and selection_deadline < now() loop
    v_has_a := exists (select 1 from public.match_choices where match_id = m.id and player_id = m.player_a_id and round_number = m.rps_round);
    v_on_a := (select public._is_online(p) from public.players p where p.id = m.player_a_id);
    if m.opponent_kind = 'computer' then
      if not v_has_a and v_on_a then
        insert into public.match_choices (match_id, player_id, round_number, choice, auto_selected)
        values (m.id, m.player_a_id, m.rps_round, (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)], true)
        on conflict do nothing;
        perform public._resolve_rps(m.id);
      else
        perform public._close_match(m, 'cancelled', 'timeout');
      end if;
      continue;
    end if;
    v_has_b := exists (select 1 from public.match_choices where match_id = m.id and player_id = m.player_b_id and round_number = m.rps_round);
    v_on_b := (select public._is_online(p) from public.players p where p.id = m.player_b_id);
    if (not v_has_a and not v_has_b) or (not v_has_a and not v_on_a) or (not v_has_b and not v_on_b) then
      perform public._close_match(m, 'cancelled', 'timeout');
      perform public._log(p_room_id, v_round.id, null, 'match_cancelled', jsonb_build_object('match_id', m.id, 'reason', 'timeout'));
    else
      -- 응답하지 않은 학생은 자동 선택
      if not v_has_a then
        insert into public.match_choices (match_id, player_id, round_number, choice, auto_selected)
        values (m.id, m.player_a_id, m.rps_round, (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)], true) on conflict do nothing;
      end if;
      if not v_has_b then
        insert into public.match_choices (match_id, player_id, round_number, choice, auto_selected)
        values (m.id, m.player_b_id, m.rps_round, (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)], true) on conflict do nothing;
      end if;
      perform public._resolve_rps(m.id);
    end if;
  end loop;

  -- 3) 카드 교환 시간 초과 → 교환 없이 종료
  for m in select * from public.matches where round_id = v_round.id and status = 'exchange' and exchange_deadline < now() loop
    perform public._close_match(m, 'finished', 'exchange_timeout');
  end loop;

  -- 4) 연결 끊김: 대기 중이던 학생은 대기 해제, 유예 시간이 지나면 카드 회수
  update public.player_round_states st set phase = 'idle', searching_since = null
    from public.players p
   where p.id = st.player_id and st.round_id = v_round.id and st.phase = 'searching' and not public._is_online(p);

  v_grace := (v_room.settings->>'reconnectGraceSec')::int;
  for s in
    select st.player_id, st.current_match_id
      from public.player_round_states st join public.players p on p.id = st.player_id
     where st.round_id = v_round.id and not st.mission_completed and not st.reclaimed and p.status = 'active'
       and ((p.is_bot and p.dev_offline and p.last_seen_at < now() - make_interval(secs => v_grace))
            or (not p.is_bot and p.last_seen_at < now() - make_interval(secs => v_grace)))
  loop
    if s.current_match_id is not null then
      select * into m from public.matches where id = s.current_match_id;
      if m.status in ('choosing', 'exchange') then perform public._close_match(m, 'cancelled', 'disconnected'); end if;
    end if;
    -- 열어 둔 보급 상자: 보여 주던 카드를 보급 더미로 돌리고 상자를 닫는다
    update public.cards set location = 'supply', holder_ref = null
     where round_id = v_round.id and location = 'offer'
       and holder_ref in (select id from public.supply_offers where round_id = v_round.id and player_id = s.player_id);
    update public.supply_offers set status = 'cancelled'
     where round_id = v_round.id and player_id = s.player_id and status in ('question', 'choosing');
    perform public._reclaim_cards(v_round.id, s.player_id);
    update public.player_round_states set reclaimed = true, phase = 'away', searching_since = null, current_match_id = null
     where round_id = v_round.id and player_id = s.player_id;
    perform public._log(p_room_id, v_round.id, s.player_id, 'cards_reclaimed', '{}');
    perform public._bump_room(p_room_id);
    v_reclaimed := v_reclaimed + 1;
  end loop;
  -- 남은 학생이 모두 끝났거나, 마지막 미완료 모둠원이 빠져 모둠이 완성된 경우
  if v_reclaimed > 0 then
    perform public._check_team_wins(v_round.id);
    perform public._check_victory_all(v_round.id);
    select * into v_round from public.game_rounds where id = v_round.id;
    if v_round.status <> 'playing' then return; end if;
  end if;

  -- 5) 아직 짝이 없는 대기 학생끼리 매칭, 오래 기다리면 컴퓨터 상대 (방에 남아 있는 학생만)
  for s in
    select st.player_id, st.searching_since
      from public.player_round_states st join public.players p on p.id = st.player_id
     where st.round_id = v_round.id and st.phase = 'searching' and p.status = 'active'
     order by st.searching_since nulls last
  loop
    if (select phase from public.player_round_states where round_id = v_round.id and player_id = s.player_id) <> 'searching' then
      continue;
    end if;
    if public._try_pair(v_round.id, s.player_id) is null
       and (v_room.settings->>'computerFill')::boolean
       and s.searching_since < now() - interval '8 seconds' then
      perform public._computer_match(v_round.id, s.player_id);
    end if;
  end loop;
end $$;

create or replace function public._return_player(p_room_id uuid, p_player_id uuid)
returns boolean language plpgsql set search_path = public, extensions as $$
declare
  r public.rooms;
  st public.player_round_states;
begin
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is null or r.status <> 'playing' then return false; end if;
  -- 3) 퇴장·강퇴된 학생에게는 카드를 돌려주지 않는다
  if not exists (select 1 from public.players where id = p_player_id and room_id = p_room_id and status = 'active') then
    return false;
  end if;
  select * into st from public.player_round_states where round_id = r.current_round_id and player_id = p_player_id for update;
  if not found or not st.reclaimed then return false; end if;
  perform public._restore_cards(r.current_round_id, p_player_id, st.target_ml,
    case when (select settings->>'step' from public.game_rounds where id = r.current_round_id) = '10' then 10 else 100 end);
  update public.player_round_states set reclaimed = false, phase = 'idle' where id = st.id;
  perform public._log(p_room_id, r.current_round_id, p_player_id, 'returned', '{}');
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, array[p_player_id]);
  return true;
end $$;

create or replace function public.heartbeat(p_room_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
  v_reclaimed boolean := false;
  v_was_offline boolean;
begin
  p := public._my_player(p_room_id);
  perform public._rate_limit('hb:' || p.id, 40, interval '1 minute');
  v_was_offline := p.last_seen_at < now() - interval '20 seconds';
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is not null and r.status = 'playing' then
    select coalesce(reclaimed, false) into v_reclaimed
      from public.player_round_states where round_id = r.current_round_id and player_id = p.id;
  end if;

  if coalesce(v_reclaimed, false) then
    perform public._lock_room(p_room_id);
    -- 3) 잠금을 기다리는 동안 강퇴·퇴장·다른 기기 인계가 끝났을 수 있으니 자격을 다시 확인한다 (아니면 NOT_IN_ROOM)
    p := public._my_player(p_room_id);
    update public.players set last_seen_at = now()
     where id = p.id and room_id = p_room_id and status = 'active' and auth_user_id = auth.uid();
    perform public._return_player(p_room_id, p.id);
    perform public._maintain(p_room_id);
  else
    update public.players set last_seen_at = now()
     where id = p.id and room_id = p_room_id and status = 'active' and auth_user_id = auth.uid();
    if r.current_round_id is not null and r.status = 'playing' then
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

create or replace function public.leave_room(p_room_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
  m public.matches;
  v_live boolean := false;
begin
  perform public._lock_room(p_room_id);
  p := public._my_player(p_room_id);
  update public.players set status = 'left' where id = p.id;
  select * into r from public.rooms where id = p_room_id;
  -- 4) 끝난 라운드의 손패는 결과 기록이므로 건드리지 않는다 (진행·멈춤 중일 때만 정리)
  if r.current_round_id is not null then
    v_live := coalesce((select status in ('playing', 'paused') from public.game_rounds where id = r.current_round_id), false);
  end if;
  if v_live then
    for m in select * from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
               and (player_a_id = p.id or player_b_id = p.id) loop
      perform public._close_match(m, 'cancelled', 'left');
    end loop;
    -- 2) 친구를 찾던 중이었다면 대기에서 뺀다
    update public.player_round_states set phase = 'idle', searching_since = null
     where round_id = r.current_round_id and player_id = p.id and phase = 'searching';
    update public.cards set location = 'supply', holder_ref = null
     where round_id = r.current_round_id and location = 'offer'
       and holder_ref in (select id from public.supply_offers where round_id = r.current_round_id and player_id = p.id);
    update public.supply_offers set status = 'cancelled'
     where round_id = r.current_round_id and player_id = p.id and status in ('question', 'choosing');
    if not coalesce((select mission_completed from public.player_round_states where round_id = r.current_round_id and player_id = p.id), true) then
      perform public._reclaim_cards(r.current_round_id, p.id);
    end if;
  end if;
  perform public._log(p_room_id, r.current_round_id, p.id, 'left', '{}');
  perform public._bump_room(p_room_id);
  if r.current_round_id is not null then
    perform public._check_team_wins(r.current_round_id);
    perform public._check_victory_all(r.current_round_id);
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.kick_player(p_room_id uuid, p_player_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  m public.matches;
  v_live boolean := false;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  perform public._room_player(p_room_id, p_player_id);
  update public.players set status = 'kicked' where id = p_player_id;
  -- 4) 끝난 라운드의 손패는 결과 기록이므로 건드리지 않는다 (진행·멈춤 중일 때만 정리)
  if r.current_round_id is not null then
    v_live := coalesce((select status in ('playing', 'paused') from public.game_rounds where id = r.current_round_id), false);
  end if;
  if v_live then
    for m in select * from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
               and (player_a_id = p_player_id or player_b_id = p_player_id) loop
      perform public._close_match(m, 'cancelled', 'kicked');
    end loop;
    -- 2) 친구를 찾던 중이었다면 대기에서 뺀다
    update public.player_round_states set phase = 'idle', searching_since = null
     where round_id = r.current_round_id and player_id = p_player_id and phase = 'searching';
    if not coalesce((select mission_completed from public.player_round_states where round_id = r.current_round_id and player_id = p_player_id), true) then
      perform public._reclaim_cards(r.current_round_id, p_player_id);
    end if;
    update public.cards set location = 'supply', holder_ref = null
     where round_id = r.current_round_id and location = 'offer'
       and holder_ref in (select id from public.supply_offers where round_id = r.current_round_id and player_id = p_player_id);
    update public.supply_offers set status = 'cancelled' where player_id = p_player_id and status in ('question', 'choosing');
  end if;
  perform public._log(p_room_id, r.current_round_id, p_player_id, 'kicked', '{}');
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, array[p_player_id]);
  if r.current_round_id is not null then
    perform public._check_team_wins(r.current_round_id);
    perform public._check_victory_all(r.current_round_id);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- 5) 라운드가 끝나는 순간의 학생 참여 상태를 기록한다
create or replace function public._finish_round(p_round_id uuid, p_reason text) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_round public.game_rounds;
  m public.matches;
begin
  select * into v_round from public.game_rounds where id = p_round_id for update;
  if v_round.status = 'finished' then return; end if;
  for m in select * from public.matches where round_id = p_round_id and status in ('choosing', 'exchange') loop
    perform public._close_match(m, 'cancelled', 'round_end');
  end loop;
  -- 보여 주던 보급 카드 정리
  update public.cards set location = 'supply', holder_ref = null where round_id = p_round_id and location = 'offer';
  update public.supply_offers set status = 'cancelled' where round_id = p_round_id and status in ('question', 'choosing');
  -- 보호 표시는 라운드 안에서만 의미가 있다
  update public.cards set is_protected = false where round_id = p_round_id and is_protected;
  update public.player_round_states set phase = case when mission_completed then 'done' else 'idle' end, searching_since = null
   where round_id = p_round_id and phase in ('searching', 'in_match');
  update public.player_round_states s set final_status = p.status
    from public.players p
   where p.id = s.player_id and s.round_id = p_round_id;
  update public.game_rounds
     set status = 'finished', finished_at = now(), finish_reason = p_reason,
         ends_at = case when status = 'paused' then ends_at else least(ends_at, now()) end
   where id = p_round_id;
  update public.rooms set status = 'finished' where id = v_round.room_id and current_round_id = p_round_id;
  perform public._log(v_round.room_id, p_round_id, null, 'round_finished', jsonb_build_object('reason', p_reason));
  perform public._bump_room(v_round.room_id);
end $$;

create or replace function public.get_results(p_room_id uuid, p_round_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
begin
  r := public._teacher_room(p_room_id);
  select * into g from public.game_rounds where id = coalesce(p_round_id, r.current_round_id) and room_id = r.id;
  if g.id is null then perform public._err('NO_ROUND'); end if;
  return jsonb_build_object(
    -- legacy: 기록 보존 이전 라운드 — 당시 모둠 정보가 없어 개인 기록으로만 보여 준다
    'room', jsonb_build_object('id', r.id, 'name', r.room_name, 'mode', coalesce(g.game_mode, 'individual'), 'code', r.room_code,
                               'settings', g.settings, 'legacy', g.game_mode is null),
    'round', to_jsonb(g) - 'teams',
    'teams', case when g.game_mode = 'team' then coalesce(g.teams, '[]'::jsonb) else '[]'::jsonb end,
    'players', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'student_number', p.student_number, 'avatar', p.avatar,
        -- 5) 끝난 라운드는 끝날 때의 상태 (이후 퇴장·강퇴가 지난 결과를 바꾸지 않게), 진행 중·옛 라운드는 현재 상태
        'team_id', case when g.game_mode = 'team' then s.team_id end, 'status', coalesce(s.final_status, p.status), 'is_bot', p.is_bot,
        'question', jsonb_build_object('kind', q.question_type, 'a', q.operand_a_ml, 'b', q.operand_b_ml, 'a_format', q.a_format, 'b_format', q.b_format,
                       'text', q.question_text, 'answer_ml', q.answer_ml, 'level', q.level),
        'attempts', coalesce((select jsonb_agg(jsonb_build_object('answer', a.submitted_answer, 'l', a.submitted_l, 'ml', a.submitted_ml,
                       'correct', a.is_correct, 'at', a.submitted_at) order by a.submitted_at) from public.question_attempts a where a.question_id = q.id), '[]'::jsonb),
        'supply_questions', coalesce((select jsonb_agg(jsonb_build_object('text', o.question_text, 'wrong_answers', o.wrong_answers, 'wrong_picks', o.wrong_picks, 'status', o.status))
                       from public.supply_offers o where o.round_id = g.id and o.player_id = p.id), '[]'::jsonb),
        'state', jsonb_build_object('question_completed', s.question_completed, 'question_completed_at', s.question_completed_at,
                       'mission_completed', s.mission_completed, 'completed_at', s.completed_at, 'completion_seq', s.completion_seq,
                       'wrong_attempts', s.wrong_attempts, 'hints_used', s.hints_used, 'wins', s.wins, 'losses', s.losses, 'draws', s.draws,
                       'exchange_count', s.exchange_count, 'supply_used', s.supply_used, 'extra_tried', s.extra_tried, 'extra_solved', s.extra_solved,
                       'target_ml', s.target_ml, 'target_unit', s.target_unit),
        'final_cards', coalesce((select jsonb_agg(c.display_text order by c.created_at) from public.cards c where c.owner_player_id = p.id and c.round_id = g.id and c.location = 'hand'), '[]'::jsonb)
      ) order by p.student_number nulls last, p.join_seq)
      from public.player_round_states s
      join public.players p on p.id = s.player_id
      left join public.questions q on q.player_id = p.id and q.round_id = g.id and q.purpose = 'main'
      where s.round_id = g.id), '[]'::jsonb)
  );
end $$;

create or replace function public.resume_round(p_room_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
  v_delta interval;
  v_ids uuid[];
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  if r.status <> 'paused' then perform public._err('NOT_PAUSED'); end if;
  select * into g from public.game_rounds where id = r.current_round_id for update;
  if g.status <> 'paused' or g.paused_at is null then perform public._err('NOT_PAUSED'); end if;
  v_delta := now() - g.paused_at;
  update public.game_rounds set status = 'playing', paused_at = null, ends_at = ends_at + v_delta where id = g.id;
  update public.matches
     set selection_deadline = selection_deadline + v_delta, exchange_deadline = exchange_deadline + v_delta
   where round_id = g.id and status in ('choosing', 'exchange');
  update public.player_round_states set searching_since = searching_since + v_delta,
         last_progress_at = last_progress_at + v_delta
   where round_id = g.id;
  -- 멈춘 동안은 연결 끊김 시간으로 세지 않는다 (90초 넘게 멈췄다 재개해도 카드 회수·대결 취소가 몰리지 않게)
  update public.players set last_seen_at = least(now(), last_seen_at + v_delta)
   where room_id = p_room_id and status = 'active' and last_seen_at < now();
  update public.rooms set status = 'playing' where id = p_room_id;
  select coalesce(array_agg(player_id), '{}') into v_ids from public.player_round_states where round_id = g.id;
  perform public._log(p_room_id, g.id, null, 'resumed', jsonb_build_object('paused_seconds', extract(epoch from v_delta)));
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, v_ids);
  -- 6) 멈춘 동안 퇴장·강퇴로 모둠이 완성되었거나 남은 학생이 모두 끝났을 수 있다
  --    (멈춤 중에는 판정 함수가 아무것도 하지 않으므로 여기서 다시 확인)
  perform public._check_team_wins(g.id);
  perform public._check_victory_all(g.id);
  return jsonb_build_object('ok', true);
end $$;

-- 7) 미션 완료 때의 승리 판정도 _check_team_wins·결과 화면과 같은 기록(라운드 설정·라운드 모둠)을 본다.
--    예전에는 방 설정(rooms.settings)·현재 모둠(players.team_id)을 읽어, 게임 중 승리 규칙을 바꾸면
--    완료 때와 퇴장 때의 판정이 서로 달랐다. 옛 라운드(기록 없음)는 방 정보로 대신한다.
create or replace function public._check_victory(p_round_id uuid, p_player_id uuid) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_round public.game_rounds;
  v_room public.rooms;
  v_settings jsonb;
  v_team uuid;
  v_left int;
begin
  select * into v_round from public.game_rounds where id = p_round_id;
  select * into v_room from public.rooms where id = v_round.room_id;
  v_settings := coalesce(v_round.settings, v_room.settings);
  if coalesce(v_round.game_mode, v_room.game_mode) = 'team' then
    select coalesce(s.team_id, p.team_id) into v_team
      from public.player_round_states s join public.players p on p.id = s.player_id
     where s.round_id = p_round_id and s.player_id = p_player_id;
    if v_team is not null and v_round.winner_team_id is null and coalesce(v_settings->>'teamWinRule', 'all') = 'all' then
      select count(*) into v_left
        from public.player_round_states s join public.players p on p.id = s.player_id
       where s.round_id = p_round_id and coalesce(s.team_id, p.team_id) = v_team and p.status = 'active'
         and not s.mission_completed and s.phase <> 'away';
      if v_left = 0 then
        update public.game_rounds set winner_team_id = v_team where id = p_round_id;
        perform public._log(v_room.id, p_round_id, p_player_id, 'team_win', jsonb_build_object('team_id', v_team));
        if (v_settings->>'endOnFirstWin')::boolean then
          perform public._finish_round(p_round_id, 'first_win');
          return;
        end if;
      end if;
    end if;
  else
    if v_round.first_finisher_id is null then
      update public.game_rounds set first_finisher_id = p_player_id where id = p_round_id;
      perform public._log(v_room.id, p_round_id, p_player_id, 'first_finisher', '{}');
      if (v_settings->>'endOnFirstWin')::boolean then
        perform public._finish_round(p_round_id, 'first_win');
        return;
      end if;
    end if;
  end if;
  -- 모두 완료하면 라운드 종료
  select count(*) into v_left
    from public.player_round_states s join public.players p on p.id = s.player_id
   where s.round_id = p_round_id and p.status = 'active' and not s.mission_completed and s.phase <> 'away';
  if v_left = 0 then
    perform public._finish_round(p_round_id, 'all_done');
  end if;
end $$;

create or replace function public.update_room(p_room_id uuid, p_name text, p_mode text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_new jsonb;
  v_live boolean;
  v_ids uuid[];
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  v_new := public._sanitize_settings(r.settings || coalesce(p_settings, '{}'::jsonb));
  v_live := r.status in ('playing', 'paused') and r.current_round_id is not null;
  if r.status in ('playing', 'paused') then
    -- 진행 중 변경 불가 항목은 유지 (손패 수·문제 종류는 라운드 카드와 맞아야 한다)
    v_new := v_new || jsonb_build_object(
      'timeLimitSec', r.settings->'timeLimitSec', 'difficulty', r.settings->'difficulty', 'step', r.settings->'step',
      'answerFormat', r.settings->'answerFormat', 'teamSize', r.settings->'teamSize',
      'handSize', r.settings->'handSize', 'measure', r.settings->'measure');
    p_mode := r.game_mode;
  end if;
  update public.rooms
     set room_name = coalesce(nullif(trim(p_name), ''), room_name),
         game_mode = case when p_mode in ('team', 'individual') then p_mode else game_mode end,
         settings = v_new
   where id = p_room_id;
  if v_live then
    -- 7) 게임 중 바꾼 승리 규칙은 진행 중인 라운드 기록에도 반영한다 (모든 승리 판정과 결과 화면이 라운드 기록을 본다)
    update public.game_rounds
       set settings = settings || jsonb_build_object('teamWinRule', v_new->'teamWinRule', 'endOnFirstWin', v_new->'endOnFirstWin')
     where id = r.current_round_id;
    -- 10) 게임 중 보호 기능을 끄면 이미 걸린 보호도 푼다 (끈 뒤에는 학생이 직접 풀 수 없고 교환만 막히므로)
    if not coalesce((v_new->>'protectEnabled')::boolean, true) then
      select coalesce(array_agg(distinct owner_player_id), '{}') into v_ids
        from public.cards where round_id = r.current_round_id and is_protected and owner_player_id is not null;
      update public.cards set is_protected = false where round_id = r.current_round_id and is_protected;
      perform public._bump_players(p_room_id, v_ids);
    end if;
    -- 모두 완료 규칙으로 바꾼 순간 이미 모두 끝난 모둠이 있을 수 있다 (진행 중일 때만 판정)
    perform public._check_team_wins(r.current_round_id);
  end if;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true, 'settings', v_new);
end $$;

create or replace function public.join_room(p_code text, p_name text, p_number integer, p_avatar text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  r public.rooms;
  p public.players;
  v_name text := trim(coalesce(p_name, ''));
  v_team uuid;
  v_grace int;
begin
  if not public._rate_ok('join:' || v_uid, 12, interval '1 minute') then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED');
  end if;
  select * into r from public.rooms where room_code = trim(p_code) and expires_at > now();
  if not found then return jsonb_build_object('ok', false, 'code', 'ROOM_NOT_FOUND'); end if;
  perform public._lock_room(r.id);
  -- 잠금을 기다리는 동안 라운드가 시작·종료되었을 수 있으니 다시 읽는다
  select * into r from public.rooms where id = r.id and expires_at > now();
  if not found then return jsonb_build_object('ok', false, 'code', 'ROOM_NOT_FOUND'); end if;

  -- 8) 이 아래의 거절은 모두 예외 대신 {ok:false, code}: 예외를 던지면 위 _rate_ok 기록까지 되돌려져
  --    이름·번호를 횟수 제한 없이 대입해 볼 수 있었다.
  if v_name = '' then
    if p_number is null then return jsonb_build_object('ok', false, 'code', 'NAME_REQUIRED'); end if;
    v_name := p_number || '번';
  end if;
  if char_length(v_name) > 12 then return jsonb_build_object('ok', false, 'code', 'NAME_TOO_LONG'); end if;
  if p_number is not null and (p_number < 1 or p_number > 99) then return jsonb_build_object('ok', false, 'code', 'BAD_NUMBER'); end if;
  if p_avatar is null or p_avatar not in ('fox', 'rabbit', 'redpanda', 'duck', 'bear', 'squirrel', 'hedgehog', 'penguin', 'wolf', 'owl', 'deer', 'cat') then
    return jsonb_build_object('ok', false, 'code', 'BAD_AVATAR');
  end if;
  if exists (select 1 from public.players where room_id = r.id and auth_user_id = v_uid and status = 'kicked') then
    return jsonb_build_object('ok', false, 'code', 'KICKED');
  end if;

  -- 이미 참가 중(새로고침·재접속): 같은 학생으로 이어서 참여
  select * into p from public.players where room_id = r.id and auth_user_id = v_uid and status = 'active';
  if found then
    update public.players set last_seen_at = now(), avatar = p_avatar where id = p.id;
    perform public._bump_room(r.id);
    return jsonb_build_object('ok', true, 'player_id', p.id, 'room_id', r.id, 'rejoined', true);
  end if;

  -- 같은 이름·번호의 학생이 연결이 끊긴 상태라면 이 기기로 이어받기 (다른 기기에서 재접속).
  -- 다른 친구가 이름만 적고 가로채지 못하도록, 재접속 유예 시간(기본 90초)이 지나야 허용한다.
  select * into p from public.players
   where room_id = r.id and status = 'active' and lower(name) = lower(v_name)
     and coalesce(student_number, 0) = coalesce(p_number, 0);
  if found then
    if p.is_bot then return jsonb_build_object('ok', false, 'code', 'NAME_TAKEN'); end if;
    v_grace := greatest(30, coalesce((r.settings->>'reconnectGraceSec')::int, 90));
    if p.last_seen_at > now() - make_interval(secs => 20) then return jsonb_build_object('ok', false, 'code', 'NAME_TAKEN'); end if;
    if p.last_seen_at > now() - make_interval(secs => v_grace) then return jsonb_build_object('ok', false, 'code', 'TAKEOVER_WAIT'); end if;
    update public.players set auth_user_id = v_uid, last_seen_at = now(), avatar = p_avatar where id = p.id;
    perform public._log(r.id, r.current_round_id, p.id, 'device_takeover', '{}');
    perform public._bump_room(r.id);
    return jsonb_build_object('ok', true, 'player_id', p.id, 'room_id', r.id, 'rejoined', true);
  end if;

  if (select count(*) from public.players where room_id = r.id and status = 'active' and not is_bot) >= (r.settings->>'maxPlayers')::int then
    return jsonb_build_object('ok', false, 'code', 'ROOM_FULL');
  end if;

  -- 모둠이 이미 있으면 인원이 가장 적은 모둠으로
  if r.game_mode = 'team' then
    select t.id into v_team from public.teams t
     where t.room_id = r.id
     order by (select count(*) from public.players x where x.team_id = t.id and x.status = 'active'), t.sort_order
     limit 1;
  end if;

  -- 이름 중복(유일 인덱스)은 이 블록 안에서만 되돌린다. 함수 전체에 예외 처리를 걸면
  -- 블록이 통째로 되돌려져 _rate_ok 기록도 사라진다.
  begin
    insert into public.players (room_id, auth_user_id, name, student_number, avatar, team_id)
    values (r.id, v_uid, v_name, p_number, p_avatar, v_team)
    returning * into p;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'code', 'NAME_TAKEN');
  end;
  insert into public.player_signals (player_id, room_id) values (p.id, r.id);

  if r.status in ('playing', 'paused') and r.current_round_id is not null then
    perform public._late_join(r.current_round_id, p.id);
  end if;
  perform public._log(r.id, r.current_round_id, p.id, 'joined', '{}');
  perform public._bump_room(r.id);
  return jsonb_build_object('ok', true, 'player_id', p.id, 'room_id', r.id, 'rejoined', false);
end $$;

create or replace function public.claim_mission(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  v_match int;
  v_total int;
  v_seq int;
  v_size int;
begin
  select * into c from public._playing(p_room_id);
  if (c.st).mission_completed then return jsonb_build_object('ok', true, 'already', true); end if;
  if not (c.st).question_completed then perform public._err('SOLVE_FIRST'); end if;
  if (c.st).phase = 'in_match' then perform public._err('IN_MATCH'); end if;
  v_size := public._hand_size((c.g).id);
  select count(*), count(*) filter (where value_ml = (c.st).target_ml and unit = (c.st).target_unit) into v_total, v_match
    from public.cards where round_id = (c.g).id and owner_player_id = (c.p).id and location = 'hand';
  if v_total <> v_size or v_match <> v_size then
    return jsonb_build_object('ok', false, 'code', 'NOT_YET', 'matching', v_match, 'need', v_size);
  end if;
  -- 9) 보급 상자를 열어 둔 채 완료하면 상자를 닫고 보여 주던 카드를 보급 더미로 돌린다
  --    (완료한 학생 화면에는 상자가 보이지 않아 라운드가 끝날 때까지 카드 3장이 묶였다)
  update public.cards set location = 'supply', holder_ref = null
   where round_id = (c.g).id and location = 'offer'
     and holder_ref in (select id from public.supply_offers where round_id = (c.g).id and player_id = (c.p).id);
  update public.supply_offers set status = 'cancelled'
   where round_id = (c.g).id and player_id = (c.p).id and status in ('question', 'choosing');
  update public.game_rounds set completion_counter = completion_counter + 1 where id = (c.g).id returning completion_counter into v_seq;
  update public.player_round_states
     set mission_completed = true, completed_at = clock_timestamp(), completion_seq = v_seq, phase = 'done', searching_since = null
   where id = (c.st).id;
  update public.cards set is_protected = false where round_id = (c.g).id and owner_player_id = (c.p).id and is_protected;
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'mission_complete', jsonb_build_object('seq', v_seq));
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, array[(c.p).id]);
  perform public._check_victory((c.g).id, (c.p).id);
  return jsonb_build_object('ok', true, 'seq', v_seq);
end $$;

create or replace function public.set_protect(p_room_id uuid, p_card_id uuid, p_protect boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  cd public.cards;
begin
  if p_protect is null then perform public._err('BAD_REQUEST'); end if;
  select * into c from public._playing(p_room_id);
  -- 10) 보호 기능이 꺼져 있어도 보호를 푸는 요청은 받는다
  if p_protect and not ((c.r).settings->>'protectEnabled')::boolean then perform public._err('PROTECT_OFF'); end if;
  if (c.st).phase = 'in_match' then perform public._err('IN_MATCH'); end if;
  select * into cd from public.cards where id = p_card_id and round_id = (c.g).id for update;
  if cd.id is null or cd.owner_player_id is distinct from (c.p).id or cd.location <> 'hand' then perform public._err('NOT_YOUR_CARD'); end if;
  if p_protect then
    if not (c.st).question_completed then perform public._err('SOLVE_FIRST'); end if;
    if cd.value_ml <> (c.st).target_ml or cd.unit <> (c.st).target_unit then perform public._err('PROTECT_NOT_MATCH'); end if;
    update public.cards set is_protected = false
     where round_id = (c.g).id and owner_player_id = (c.p).id and location = 'hand' and id <> cd.id and is_protected;
  end if;
  update public.cards set is_protected = p_protect where id = cd.id;
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('ok', true);
end $$;

