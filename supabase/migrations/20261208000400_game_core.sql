-- =============================================================================
-- 게임 핵심 로직: 매칭, 가위바위보 판정, 컴퓨터 대결, 시간 초과·연결 끊김 처리(정비)
-- =============================================================================

-- 대결 상대 찾기. 성공하면 match id, 아니면 null.
-- 점수: 다른 모둠 +100, 서로 필요한 카드 보유 +40, 오래 기다림 +초, 최근 상대 -60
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
   where s.round_id = p_round_id and s.player_id = p_player_id;
  if me.phase <> 'searching' then return null; end if;

  select s.player_id, s.target_ml, p.team_id,
         (case when v_room.game_mode = 'team' and p.team_id is distinct from me.team_id then 100 else 0 end)
       + (case when exists (select 1 from public.cards c where c.owner_player_id = s.player_id and c.location = 'hand' and c.value_ml = me.target_ml and not c.is_protected)
                 or exists (select 1 from public.cards c where c.owner_player_id = me.player_id and c.location = 'hand' and c.value_ml = s.target_ml and not c.is_protected)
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

-- 컴퓨터 캐릭터와 대결 (상대가 없거나 홀수 인원일 때, 교사가 허용한 경우)
create or replace function public._computer_match(p_round_id uuid, p_player_id uuid) returns uuid
language plpgsql set search_path = public, extensions as $$
declare
  v_round public.game_rounds;
  v_room public.rooms;
  v_target int;
  v_match uuid;
  v_c1 uuid;
  v_c2 uuid;
  v_step int;
  v_names text[] := array['오리 목수', '부엉이 박사', '고슴도치 정원사', '사슴 우체부', '펭귄 요리사'];
  v_avatars text[] := array['duck', 'owl', 'hedgehog', 'deer', 'penguin'];
  v_i int := public._rand_int(1, 5);
begin
  select * into v_round from public.game_rounds where id = p_round_id;
  select * into v_room from public.rooms where id = v_round.room_id;
  v_step := (v_room.settings->>'step')::int;
  select target_ml into v_target from public.player_round_states where round_id = p_round_id and player_id = p_player_id;

  insert into public.matches (round_id, player_a_id, opponent_kind, computer_avatar, computer_name, computer_choice, selection_deadline)
  values (p_round_id, p_player_id, 'computer', v_avatars[v_i], v_names[v_i],
          (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)],
          now() + make_interval(secs => (v_room.settings->>'rpsSeconds')::int))
  returning id into v_match;

  -- 컴퓨터가 들 카드 2장: 학생에게 필요한 카드 1장 + 다른 카드 1장 (보급 상자에서)
  select id into v_c1 from public.cards
   where round_id = p_round_id and location = 'supply' and value_ml = v_target
   order by random() limit 1 for update skip locked;
  if v_c1 is null then
    v_c1 := public._new_card(p_round_id, v_target, case when random() < 0.5 then 'lml' else 'ml' end, 'supply', null, true);
  end if;
  select id into v_c2 from public.cards
   where round_id = p_round_id and location = 'supply' and id <> v_c1
   order by (value_ml = v_target), random() limit 1 for update skip locked;
  if v_c2 is null then
    v_c2 := public._new_card(p_round_id, (public._near_miss(v_target, v_step))[1], 'lml', 'supply', null, true);
  end if;
  update public.cards set location = 'computer', holder_ref = v_match where id in (v_c1, v_c2);

  update public.player_round_states
     set phase = 'in_match', current_match_id = v_match, searching_since = null
   where round_id = p_round_id and player_id = p_player_id;
  perform public._log(v_room.id, p_round_id, p_player_id, 'computer_match', jsonb_build_object('match_id', v_match));
  perform public._bump_players(v_room.id, array[p_player_id]);
  return v_match;
end $$;

-- 가위바위보 판정 (서버가 결정). 두 선택이 모두 있어야 공개한다.
create or replace function public._resolve_rps(p_match_id uuid) returns void
language plpgsql set search_path = public, extensions as $$
declare
  m public.matches;
  v_room public.rooms;
  ca text;
  cb text;
  auto_a boolean;
  auto_b boolean;
  v_outcome text;
  v_winner uuid;
  v_loser uuid;
  v_take uuid;
  v_give uuid;
  v_beats jsonb := '{"rock":"scissors","scissors":"paper","paper":"rock"}';
begin
  select * into m from public.matches where id = p_match_id for update;
  if m.status <> 'choosing' then return; end if;
  select r.* into v_room from public.rooms r join public.game_rounds g on g.room_id = r.id where g.id = m.round_id;

  select choice, auto_selected into ca, auto_a from public.match_choices
   where match_id = m.id and player_id = m.player_a_id and round_number = m.rps_round;
  if m.opponent_kind = 'computer' then
    cb := m.computer_choice;
    auto_b := false;
  else
    select choice, auto_selected into cb, auto_b from public.match_choices
     where match_id = m.id and player_id = m.player_b_id and round_number = m.rps_round;
  end if;
  if ca is null or cb is null then return; end if;

  v_outcome := case when ca = cb then 'draw' when v_beats->>ca = cb then 'a' else 'b' end;

  if v_outcome = 'draw' then
    update public.matches
       set rps_round = rps_round + 1,
           selection_deadline = now() + make_interval(secs => (v_room.settings->>'rpsSeconds')::int),
           computer_choice = case when opponent_kind = 'computer' then (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)] end,
           last_reveal = jsonb_build_object('round', m.rps_round, 'a', ca, 'b', cb, 'outcome', 'draw', 'auto_a', auto_a, 'auto_b', auto_b, 'at', now())
     where id = m.id;
    update public.player_round_states set draws = draws + 1
     where round_id = m.round_id and player_id in (m.player_a_id, m.player_b_id);
    perform public._bump_players(v_room.id, array[m.player_a_id, m.player_b_id]);
    return;
  end if;

  if m.opponent_kind = 'computer' then
    if v_outcome = 'a' then
      update public.matches
         set status = 'exchange', winner_id = m.player_a_id,
             exchange_deadline = now() + make_interval(secs => (v_room.settings->>'exchangeSeconds')::int),
             last_reveal = jsonb_build_object('round', m.rps_round, 'a', ca, 'b', cb, 'outcome', 'a', 'auto_a', auto_a, 'auto_b', false, 'at', now())
       where id = m.id;
      update public.player_round_states set wins = wins + 1, lose_streak = 0 where round_id = m.round_id and player_id = m.player_a_id;
      perform public._bump_players(v_room.id, array[m.player_a_id]);
    else
      -- 컴퓨터 승리: 컴퓨터가 학생의 보호되지 않은 카드 1장을 무작위로 가져가고 자기 카드 1장을 준다.
      select id into v_take from public.cards
       where owner_player_id = m.player_a_id and location = 'hand' and not is_protected
       order by random() limit 1 for update;
      select id into v_give from public.cards where holder_ref = m.id and location = 'computer' order by random() limit 1 for update;
      update public.cards set location = 'computer', owner_player_id = null, holder_ref = m.id, is_protected = false where id = v_take;
      update public.cards set location = 'hand', owner_player_id = m.player_a_id, holder_ref = null where id = v_give;
      insert into public.exchanges (round_id, match_id, kind, player_a_id, card_a_id, card_b_id)
      values (m.round_id, m.id, 'computer', m.player_a_id, v_take, v_give);
      update public.matches
         set winner_is_computer = true,
             last_reveal = jsonb_build_object('round', m.rps_round, 'a', ca, 'b', cb, 'outcome', 'b', 'auto_a', auto_a, 'auto_b', false, 'at', now())
       where id = m.id;
      update public.player_round_states
         set losses = losses + 1, lose_streak = lose_streak + 1, exchange_count = exchange_count + 1,
             last_progress_at = case when (select value_ml from public.cards where id = v_give) = target_ml then now() else last_progress_at end
       where round_id = m.round_id and player_id = m.player_a_id;
      select * into m from public.matches where id = m.id;
      perform public._close_match(m, 'finished', 'computer_exchanged');
    end if;
    return;
  end if;

  v_winner := case when v_outcome = 'a' then m.player_a_id else m.player_b_id end;
  v_loser := case when v_outcome = 'a' then m.player_b_id else m.player_a_id end;
  update public.matches
     set status = 'exchange', winner_id = v_winner,
         exchange_deadline = now() + make_interval(secs => (v_room.settings->>'exchangeSeconds')::int),
         last_reveal = jsonb_build_object('round', m.rps_round, 'a', ca, 'b', cb, 'outcome', v_outcome, 'auto_a', auto_a, 'auto_b', auto_b, 'at', now())
   where id = m.id;
  update public.player_round_states set wins = wins + 1, lose_streak = 0 where round_id = m.round_id and player_id = v_winner;
  update public.player_round_states set losses = losses + 1, lose_streak = lose_streak + 1 where round_id = m.round_id and player_id = v_loser;
  perform public._bump_players(v_room.id, array[m.player_a_id, m.player_b_id]);
end $$;

-- ---------------------------------------------------------------------------
-- 정비: 시간 초과, 연결 끊김, 남은 매칭, 컴퓨터 보충, 게임 종료 시각
-- 학생의 하트비트/교사 화면/카운트다운 종료 시점에 호출된다 (방 잠금 상태에서 실행).
-- ---------------------------------------------------------------------------
create or replace function public._maintain(p_room_id uuid, p_force boolean default false) returns void
language plpgsql set search_path = public, extensions as $$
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
    perform public._reclaim_cards(v_round.id, s.player_id);
    update public.player_round_states set reclaimed = true, phase = 'away', searching_since = null, current_match_id = null
     where round_id = v_round.id and player_id = s.player_id;
    perform public._log(p_room_id, v_round.id, s.player_id, 'cards_reclaimed', '{}');
    perform public._bump_room(p_room_id);
  end loop;

  -- 5) 아직 짝이 없는 대기 학생끼리 매칭, 오래 기다리면 컴퓨터 상대
  for s in
    select st.player_id, st.searching_since
      from public.player_round_states st
     where st.round_id = v_round.id and st.phase = 'searching'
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

-- 보급 상자 이용 가능 여부와 이유
create or replace function public._supply_status(p_round_id uuid, p_player_id uuid)
returns table (eligible boolean, reason text, remaining int)
language plpgsql stable set search_path = public, extensions as $$
declare
  st public.player_round_states;
  v_room public.rooms;
  v_others int;
  v_limit int;
begin
  select * into st from public.player_round_states where round_id = p_round_id and player_id = p_player_id;
  select r.* into v_room from public.rooms r join public.game_rounds g on g.room_id = r.id where g.id = p_round_id;
  eligible := false; reason := null;
  v_limit := (v_room.settings->>'supplyMaxUses')::int;
  remaining := greatest(0, v_limit - st.supply_used) + st.supply_tokens;
  if st is null or not st.question_completed or st.mission_completed or st.phase = 'in_match' or st.phase = 'away' then
    return next; return;
  end if;
  -- 정체 방지: 대결할 수 있는 다른 미완료 학생이 없음 → 설정과 관계없이 허용
  select count(*) into v_others
    from public.player_round_states s2 join public.players p on p.id = s2.player_id
   where s2.round_id = p_round_id and s2.player_id <> p_player_id and p.status = 'active'
     and not s2.mission_completed and s2.phase <> 'away' and public._is_online(p);
  if v_others = 0 then
    eligible := true; reason := 'stall'; return next; return;
  end if;
  if st.supply_tokens > 0 then
    eligible := true; reason := 'teacher'; return next; return;
  end if;
  if not (v_room.settings->>'supplyEnabled')::boolean or st.supply_used >= v_limit then
    return next; return;
  end if;
  if st.lose_streak >= 3 then
    eligible := true; reason := 'lose_streak';
  elsif st.last_progress_at < now() - make_interval(secs => (v_room.settings->>'supplyIdleSec')::int) then
    eligible := true; reason := 'idle';
  elsif st.phase = 'searching' and st.searching_since < now() - interval '20 seconds' then
    eligible := true; reason := 'no_opponent';
  end if;
  return next;
end $$;

-- 이 파일에서 추가한 정확한 함수 시그니처만 대상으로 한다.
revoke execute on function
  public._try_pair(uuid, uuid),
  public._computer_match(uuid, uuid),
  public._resolve_rps(uuid),
  public._maintain(uuid, boolean),
  public._supply_status(uuid, uuid)
from public, anon, authenticated;
