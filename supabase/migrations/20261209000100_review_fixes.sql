-- =============================================================================
-- 코드 리뷰 반영 (1bf8157 기준)
--  P0  같은 방에서 2라운드 이상: 이전 라운드 카드(결과 보기용으로 location = 'hand'로 남음)가
--      섞이지 않도록 모든 카드 조회·수정에 round_id 조건을 건다. 보호 카드 유일 인덱스도 라운드 기준.
--  P1  교환 문제 데드락·NULL 우회, 진행 중 handSize·measure 고정, 라운드 설정 일관성,
--      잠금 순서(TOCTOU), 교사 보조 RPC 검증, add_time 일시정지 중복 가산, 요청 빈도 제한, 인덱스.
-- 함수 본문은 직전 정의(20261208001000 또는 그 이전)를 그대로 옮기고 필요한 곳만 고쳤다.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 인덱스: 라운드 기준 카드 조회, 보호 카드 유일성, 자주 쓰는 경로
-- ---------------------------------------------------------------------------
-- 끝난 라운드의 보호 표시는 의미가 없다 (새 라운드 보호와 충돌하지 않도록 정리)
update public.cards c set is_protected = false
  from public.game_rounds g
 where g.id = c.round_id and c.is_protected and g.status = 'finished';

drop index if exists public.cards_owner_idx;
drop index if exists public.cards_one_protected_uq;
create index if not exists cards_owner_player_idx on public.cards (owner_player_id);
create index if not exists cards_round_owner_hand_idx on public.cards (round_id, owner_player_id) where location = 'hand';
create unique index if not exists cards_one_protected_uq on public.cards (round_id, owner_player_id) where is_protected;
create index if not exists cards_holder_idx on public.cards (holder_ref) where location in ('computer', 'offer');
create index if not exists cards_supply_value_idx on public.cards (round_id, value_ml, unit) where location = 'supply';
create index if not exists matches_round_finished_idx on public.matches (round_id, finished_at desc) where finished_at is not null;
create index if not exists matches_player_a_idx on public.matches (player_a_id);
create index if not exists matches_player_b_idx on public.matches (player_b_id);
create index if not exists supply_offers_player_idx on public.supply_offers (player_id);

-- ---------------------------------------------------------------------------
-- 교환 문제 데드락 보정: 교환 문제 기능 전에 '교환' 단계였던 대결은 문제 없이 열어 둔다
-- ---------------------------------------------------------------------------
update public.matches set exchange_unlocked = true
 where exchange_quiz is null and not exchange_unlocked and status in ('exchange', 'finished', 'cancelled');

-- ---------------------------------------------------------------------------
-- 라운드 종료: 보호 표시 정리 추가
-- ---------------------------------------------------------------------------
create or replace function public._finish_round(p_round_id uuid, p_reason text) returns void
language plpgsql as $$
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
  update public.game_rounds
     set status = 'finished', finished_at = now(), finish_reason = p_reason,
         ends_at = case when status = 'paused' then ends_at else least(ends_at, now()) end
   where id = p_round_id;
  update public.rooms set status = 'finished' where id = v_round.room_id and current_round_id = p_round_id;
  perform public._log(v_round.room_id, p_round_id, null, 'round_finished', jsonb_build_object('reason', p_reason));
  perform public._bump_room(v_round.room_id);
end $$;

-- ---------------------------------------------------------------------------
-- 매칭: 카드 조회에 round_id
-- ---------------------------------------------------------------------------
create or replace function public._try_pair(p_round_id uuid, p_player_id uuid) returns uuid
language plpgsql as $$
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

-- ---------------------------------------------------------------------------
-- 가위바위보 판정: 컴퓨터가 가져갈 카드도 이번 라운드에서만
-- ---------------------------------------------------------------------------
create or replace function public._resolve_rps(p_match_id uuid) returns void
language plpgsql as $$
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
       where round_id = m.round_id and owner_player_id = m.player_a_id and location = 'hand' and not is_protected
       order by random() limit 1 for update;
      select id into v_give from public.cards
       where round_id = m.round_id and holder_ref = m.id and location = 'computer'
       order by random() limit 1 for update;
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
             last_progress_at = case when exists (select 1 from public.cards where id = v_give and value_ml = target_ml and unit = target_unit) then now() else last_progress_at end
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
-- 늦게 들어온 학생: 방 설정이 아니라 '그 라운드'의 설정(measure·difficulty·step)을 따른다
-- ---------------------------------------------------------------------------
create or replace function public._late_join(p_round_id uuid, p_player_id uuid) returns void
language plpgsql as $$
declare
  v_settings jsonb;
  q record;
  v_qid uuid;
  v_avoid int[];
  v_step int;
  v_unit text;
  v_size int := public._hand_size(p_round_id);
  v_mine uuid;
  v_others uuid[];
  v_near int[];
  i int;
begin
  if exists (select 1 from public.player_round_states where round_id = p_round_id and player_id = p_player_id) then return; end if;
  select coalesce(settings, '{}'::jsonb) into v_settings from public.game_rounds where id = p_round_id;
  v_step := case when v_settings->>'step' = '10' then 10 else 100 end;
  -- measure 가 없는 라운드는 이 기능 전에 시작한 들이 라운드
  v_unit := public._pick_unit(coalesce(v_settings->>'measure', 'volume'));
  select coalesce(array_agg(target_ml), '{}') into v_avoid from public.player_round_states where round_id = p_round_id;
  select * into q from public._gen_question(coalesce(v_settings->>'difficulty', 'mixed'), v_step, v_avoid, v_unit);
  insert into public.player_round_states (round_id, player_id, target_ml, target_unit, supply_tokens)
  values (p_round_id, p_player_id, q.answer, v_unit, 1);
  insert into public.questions (round_id, player_id, purpose, question_type, operand_a_ml, operand_b_ml, a_format, b_format, level, question_text, answer_ml)
  values (p_round_id, p_player_id, 'main', q.kind, q.a, q.b, q.a_format, q.b_format, q.level,
          public._fmt(q.a, q.a_format) || case when q.kind = 'add' then ' + ' else ' − ' end || public._fmt(q.b, q.b_format), q.answer)
  returning id into v_qid;
  -- 목표 카드: 손에 1장, 보급 상자에 손패 수만큼. 나머지 손패는 다른 카드. 보급 상자 이용권 1회 지급.
  v_mine := public._new_card(p_round_id, q.answer, public._big_format(v_unit), 'supply', null, true);
  for i in 1..v_size loop
    perform public._new_card(p_round_id, q.answer,
      case when i % 2 = 0 then public._big_format(v_unit) else public._small_format(v_unit) end, 'supply', null, true);
  end loop;
  select coalesce(array_agg(id), '{}') into v_others from (
    select id from public.cards
     where round_id = p_round_id and location = 'supply' and not (value_ml = q.answer and unit = v_unit)
     order by (unit = v_unit) desc, random() limit v_size - 1 for update skip locked) z;
  v_near := public._near_miss(q.answer, v_step);
  while cardinality(v_others) < v_size - 1 loop
    v_others := v_others || public._new_card(p_round_id,
      coalesce(v_near[1 + cardinality(v_others) % greatest(1, cardinality(v_near))], q.answer + 1000),
      public._rand_format(v_unit), 'supply', null, true);
  end loop;
  update public.cards set location = 'hand', owner_player_id = p_player_id where id = any (v_others || v_mine);
end $$;

-- ---------------------------------------------------------------------------
-- 학생 RPC 공통: 방 잠금을 먼저 잡은 뒤 학생·방을 읽는다 (퇴장·라운드 전환과 엇갈리지 않도록)
-- ---------------------------------------------------------------------------
create or replace function public._playing(p_room_id uuid, out p public.players, out g public.game_rounds, out st public.player_round_states, out r public.rooms)
language plpgsql as $$
begin
  perform public._lock_room(p_room_id);
  p := public._my_player(p_room_id);
  update public.players set last_seen_at = now() where id = p.id;
  perform public._maintain(p_room_id);
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is null then perform public._err('NOT_STARTED'); end if;
  select * into g from public.game_rounds where id = r.current_round_id;
  if g.status = 'paused' then perform public._err('PAUSED'); end if;
  if g.status <> 'playing' then perform public._err('ROUND_OVER'); end if;
  select * into st from public.player_round_states where round_id = g.id and player_id = p.id for update;
  if not found then perform public._err('NOT_IN_ROUND'); end if;
  if st.phase = 'away' then perform public._err('RECONNECTING'); end if;
end $$;

create or replace function public.join_room(p_code text, p_name text, p_number int, p_avatar text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  r public.rooms;
  p public.players;
  v_name text := trim(coalesce(p_name, ''));
  v_team uuid;
begin
  perform public._rate_limit('join:' || v_uid, 12, interval '1 minute');
  select * into r from public.rooms where room_code = trim(p_code) and expires_at > now();
  if not found then perform public._err('ROOM_NOT_FOUND'); end if;
  perform public._lock_room(r.id);
  -- 잠금을 기다리는 동안 라운드가 시작·종료되었을 수 있으니 다시 읽는다
  select * into r from public.rooms where id = r.id and expires_at > now();
  if not found then perform public._err('ROOM_NOT_FOUND'); end if;

  if v_name = '' then
    if p_number is null then perform public._err('NAME_REQUIRED'); end if;
    v_name := p_number || '번';
  end if;
  if char_length(v_name) > 12 then perform public._err('NAME_TOO_LONG'); end if;
  if p_number is not null and (p_number < 1 or p_number > 99) then perform public._err('BAD_NUMBER'); end if;
  if p_avatar is null or p_avatar not in ('fox', 'rabbit', 'redpanda', 'duck', 'bear', 'squirrel', 'hedgehog', 'penguin', 'wolf', 'owl', 'deer', 'cat') then
    perform public._err('BAD_AVATAR');
  end if;
  if exists (select 1 from public.players where room_id = r.id and auth_user_id = v_uid and status = 'kicked') then
    perform public._err('KICKED');
  end if;

  -- 이미 참가 중(새로고침·재접속): 같은 학생으로 이어서 참여
  select * into p from public.players where room_id = r.id and auth_user_id = v_uid and status = 'active';
  if found then
    update public.players set last_seen_at = now(), avatar = p_avatar where id = p.id;
    perform public._bump_room(r.id);
    return jsonb_build_object('player_id', p.id, 'room_id', r.id, 'rejoined', true);
  end if;

  -- 같은 이름·번호의 학생이 연결이 끊긴 상태라면 이 기기로 이어받기 (다른 기기에서 재접속)
  select * into p from public.players
   where room_id = r.id and status = 'active' and lower(name) = lower(v_name)
     and coalesce(student_number, 0) = coalesce(p_number, 0);
  if found then
    if p.is_bot or p.last_seen_at > now() - interval '30 seconds' then
      perform public._err('NAME_TAKEN');
    end if;
    update public.players set auth_user_id = v_uid, last_seen_at = now(), avatar = p_avatar where id = p.id;
    perform public._log(r.id, r.current_round_id, p.id, 'device_takeover', '{}');
    perform public._bump_room(r.id);
    return jsonb_build_object('player_id', p.id, 'room_id', r.id, 'rejoined', true);
  end if;

  if (select count(*) from public.players where room_id = r.id and status = 'active' and not is_bot) >= (r.settings->>'maxPlayers')::int then
    perform public._err('ROOM_FULL');
  end if;

  -- 모둠이 이미 있으면 인원이 가장 적은 모둠으로
  if r.game_mode = 'team' then
    select t.id into v_team from public.teams t
     where t.room_id = r.id
     order by (select count(*) from public.players x where x.team_id = t.id and x.status = 'active'), t.sort_order
     limit 1;
  end if;

  insert into public.players (room_id, auth_user_id, name, student_number, avatar, team_id)
  values (r.id, v_uid, v_name, p_number, p_avatar, v_team)
  returning * into p;
  insert into public.player_signals (player_id, room_id) values (p.id, r.id);

  if r.status in ('playing', 'paused') and r.current_round_id is not null then
    perform public._late_join(r.current_round_id, p.id);
  end if;
  perform public._log(r.id, r.current_round_id, p.id, 'joined', '{}');
  perform public._bump_room(r.id);
  return jsonb_build_object('player_id', p.id, 'room_id', r.id, 'rejoined', false);
exception when unique_violation then
  perform public._err('NAME_TAKEN');
  return null;
end $$;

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
  perform public._lock_room(p_room_id);
  -- 잠금 뒤에 다시 확인 (그 사이 퇴장·다른 기기 이어받기)
  p := public._my_player(p_room_id);
  v_was_offline := p.last_seen_at < now() - interval '20 seconds';
  update public.players set last_seen_at = now() where id = p.id;
  select * into r from public.rooms where id = p_room_id;
  -- 카드를 회수당한 뒤 돌아온 학생 복구
  if r.current_round_id is not null and r.status = 'playing' then
    select * into st from public.player_round_states where round_id = r.current_round_id and player_id = p.id;
    if st.reclaimed then
      perform public._restore_cards(r.current_round_id, p.id, st.target_ml,
        case when (select settings->>'step' from public.game_rounds where id = r.current_round_id) = '10' then 10 else 100 end);
      update public.player_round_states set reclaimed = false, phase = 'idle' where id = st.id;
      perform public._log(p_room_id, r.current_round_id, p.id, 'returned', '{}');
      perform public._bump_room(p_room_id);
      perform public._bump_players(p_room_id, array[p.id]);
    elsif v_was_offline then
      perform public._bump_activity(p_room_id);
    end if;
  end if;
  perform public._maintain(p_room_id);
  return jsonb_build_object(
    'server_now', now(),
    'room_version', (select version from public.room_signals where room_id = p_room_id),
    'player_version', (select version from public.player_signals where player_id = p.id)
  );
end $$;

create or replace function public.leave_room(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
  m public.matches;
begin
  perform public._lock_room(p_room_id);
  p := public._my_player(p_room_id);
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is not null then
    for m in select * from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
               and (player_a_id = p.id or player_b_id = p.id) loop
      perform public._close_match(m, 'cancelled', 'left');
    end loop;
    update public.cards set location = 'supply', holder_ref = null
     where round_id = r.current_round_id and location = 'offer'
       and holder_ref in (select id from public.supply_offers where round_id = r.current_round_id and player_id = p.id);
    update public.supply_offers set status = 'cancelled'
     where round_id = r.current_round_id and player_id = p.id and status in ('question', 'choosing');
    if not coalesce((select mission_completed from public.player_round_states where round_id = r.current_round_id and player_id = p.id), true) then
      perform public._reclaim_cards(r.current_round_id, p.id);
    end if;
  end if;
  update public.players set status = 'left' where id = p.id;
  perform public._log(p_room_id, r.current_round_id, p.id, 'left', '{}');
  perform public._bump_room(p_room_id);
  if r.current_round_id is not null then perform public._check_victory_all(r.current_round_id); end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 학생 화면: 모든 카드 조회에 round_id. 교환 문제가 없는 대결은 바로 열린 것으로 본다.
-- ---------------------------------------------------------------------------
create or replace function public.get_student_view(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
  g public.game_rounds;
  st public.player_round_states;
  q public.questions;
  m public.matches;
  v_side text;
  v_opp uuid;
  v_match jsonb := null;
  v_state jsonb := null;
  v_team jsonb := null;
  v_board jsonb := null;
  v_offer jsonb := null;
  v_supply record;
  v_unlocked boolean;
  v_show_opp_cards boolean;
  v_rank text;
begin
  p := public._my_player(p_room_id);
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is not null then
    select * into g from public.game_rounds where id = r.current_round_id;
    select * into st from public.player_round_states where round_id = g.id and player_id = p.id;
  end if;
  v_rank := r.settings->>'showRanking';

  if p.team_id is not null then
    select jsonb_build_object(
      'id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color,
      'members', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', x.id, 'name', x.name, 'avatar', x.avatar, 'is_me', x.id = p.id,
          'online', public._is_online(x),
          'question_completed', coalesce(xs.question_completed, false),
          'mission_completed', coalesce(xs.mission_completed, false),
          'progress', case when xs.question_completed and (r.settings->>'showMatchHints')::boolean
                           then (select count(*) from public.cards c where c.round_id = g.id and c.owner_player_id = x.id and c.location = 'hand'
                                    and c.value_ml = xs.target_ml and c.unit = xs.target_unit)
                           else null end
        ) order by x.join_seq)
        from public.players x
        left join public.player_round_states xs on xs.player_id = x.id and xs.round_id = g.id
        where x.team_id = t.id and x.status = 'active'), '[]'::jsonb)
    ) into v_team
    from public.teams t where t.id = p.team_id;
  end if;

  if st.id is not null then
    select * into q from public.questions where round_id = g.id and player_id = p.id and purpose = 'main';
    select * into v_supply from public._supply_status(g.id, p.id);
    select jsonb_build_object('id', o.id, 'status', o.status, 'question_type', o.question_type, 'question_text', o.question_text,
             'wrong_answers', o.wrong_answers, 'wrong_picks', o.wrong_picks,
             'cards', case when o.status = 'choosing' then coalesce((
                select jsonb_agg(jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'format', c.display_format, 'text', c.display_text) order by c.id)
                  from public.cards c where c.round_id = g.id and c.id = any (o.card_ids)), '[]'::jsonb) else '[]'::jsonb end)
      into v_offer
      from public.supply_offers o where o.player_id = p.id and o.round_id = g.id and o.status in ('question', 'choosing');

    v_state := jsonb_build_object(
      'question', jsonb_build_object('kind', q.question_type, 'a', q.operand_a_ml, 'b', q.operand_b_ml,
                                     'a_format', q.a_format, 'b_format', q.b_format, 'text', q.question_text),
      'question_completed', st.question_completed,
      'target_ml', case when st.question_completed then st.target_ml end,
      'target_unit', st.target_unit,
      'hand_size', public._hand_size(g.id),
      'wrong_attempts', st.wrong_attempts,
      'hints_used', st.hints_used,
      'hint_granted', st.hint_granted,
      'mission_completed', st.mission_completed,
      'completed_at', st.completed_at,
      'completion_seq', st.completion_seq,
      'phase', st.phase,
      'searching_since', st.searching_since,
      'wins', st.wins, 'losses', st.losses, 'draws', st.draws, 'lose_streak', st.lose_streak,
      'exchange_count', st.exchange_count,
      'extra_solved', st.extra_solved,
      'supply', jsonb_build_object('eligible', v_supply.eligible, 'reason', v_supply.reason, 'remaining', v_supply.remaining, 'used', st.supply_used),
      'offer', v_offer,
      'hand', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'format', c.display_format,
                                                             'text', c.display_text, 'protected', c.is_protected) order by c.created_at, c.id)
                          from public.cards c where c.round_id = g.id and c.owner_player_id = p.id and c.location = 'hand'), '[]'::jsonb),
      'last_exchange', (
        select jsonb_build_object('id', e.id, 'kind', e.kind, 'at', e.created_at,
                 'gave', jsonb_build_object('id', ga.id, 'text', ga.display_text, 'value_ml', ga.value_ml, 'format', ga.display_format),
                 'got', jsonb_build_object('id', gb.id, 'text', gb.display_text, 'value_ml', gb.value_ml, 'format', gb.display_format))
          from (
            select x.id, x.kind, x.created_at,
                   case when x.player_a_id = p.id then x.card_a_id else x.card_b_id end as gave_id,
                   case when x.player_a_id = p.id then x.card_b_id else x.card_a_id end as got_id
              from public.exchanges x
             where x.round_id = g.id and (x.player_a_id = p.id or x.player_b_id = p.id)
             order by x.created_at desc limit 1) e
          join public.cards ga on ga.id = e.gave_id
          join public.cards gb on gb.id = e.got_id)
    );

    -- 현재(또는 방금 끝난) 대결
    select * into m from public.matches
     where id = st.current_match_id
        or (round_id = g.id and (player_a_id = p.id or player_b_id = p.id) and finished_at > now() - interval '6 seconds')
     order by (id = st.current_match_id) desc nulls last, created_at desc limit 1;
    if m.id is not null then
      v_side := case when m.player_a_id = p.id then 'a' else 'b' end;
      v_opp := case when v_side = 'a' then m.player_b_id else m.player_a_id end;
      v_unlocked := m.exchange_unlocked or m.exchange_quiz is null;
      v_show_opp_cards := m.status = 'exchange' and m.winner_id = p.id and v_unlocked;
      v_match := jsonb_build_object(
        'id', m.id, 'status', m.status, 'result', m.result, 'rps_round', m.rps_round, 'side', v_side,
        'selection_deadline', m.selection_deadline, 'exchange_deadline', m.exchange_deadline,
        'my_choice', (select choice from public.match_choices where match_id = m.id and player_id = p.id and round_number = m.rps_round),
        'opponent_chosen', case when m.opponent_kind = 'computer' then true
                                else exists (select 1 from public.match_choices where match_id = m.id and player_id = v_opp and round_number = m.rps_round) end,
        'last_reveal', case when m.last_reveal is null then null else jsonb_build_object(
            'round', m.last_reveal->'round', 'outcome', m.last_reveal->>'outcome', 'at', m.last_reveal->'at',
            'mine', m.last_reveal->>v_side, 'theirs', m.last_reveal->>(case when v_side = 'a' then 'b' else 'a' end),
            'my_auto', m.last_reveal->('auto_' || v_side)) end,
        'i_won', m.winner_id = p.id,
        'computer_won', m.winner_is_computer,
        'quiz_pending', m.status = 'exchange' and not v_unlocked,
        'quiz', case when m.status = 'exchange' and m.winner_id = p.id and not v_unlocked then
                  jsonb_build_object('kind', m.exchange_quiz->>'kind', 'text', m.exchange_quiz->>'text', 'wrong', m.exchange_quiz_wrong) end,
        'opponent', case when m.opponent_kind = 'computer' then
            jsonb_build_object('is_computer', true, 'name', m.computer_name, 'avatar', m.computer_avatar, 'team', null,
              'cards', coalesce((select jsonb_agg(case when v_show_opp_cards
                           then jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'format', c.display_format, 'text', c.display_text, 'protected', false)
                           else jsonb_build_object('hidden', true, 'protected', false) end order by c.id)
                         from public.cards c where c.round_id = m.round_id and c.holder_ref = m.id and c.location = 'computer'), '[]'::jsonb))
          else (select jsonb_build_object('is_computer', false, 'name', op.name, 'avatar', op.avatar,
                   'team', (select jsonb_build_object('name', t.name, 'color', t.color, 'avatar', t.avatar) from public.teams t where t.id = op.team_id),
                   'online', public._is_online(op),
                   'cards', coalesce((select jsonb_agg(case when v_show_opp_cards
                           then jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'format', c.display_format, 'text', c.display_text, 'protected', c.is_protected)
                           else jsonb_build_object('hidden', true, 'protected', c.is_protected) end order by c.created_at, c.id)
                         from public.cards c where c.round_id = m.round_id and c.owner_player_id = op.id and c.location = 'hand'), '[]'::jsonb))
                  from public.players op where op.id = v_opp) end
      );
    end if;
  end if;

  -- 진행 현황 (개인 학습 기록은 제외)
  if g.id is not null then
    v_board := jsonb_build_object(
      'total', (select count(*) from public.player_round_states s join public.players x on x.id = s.player_id where s.round_id = g.id and x.status = 'active'),
      'completed', (select count(*) from public.player_round_states s join public.players x on x.id = s.player_id where s.round_id = g.id and x.status = 'active' and s.mission_completed),
      'winner_team_id', g.winner_team_id,
      'teams', case when r.game_mode = 'team' then coalesce((
          select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color,
                   'members', (select count(*) from public.players x where x.team_id = t.id and x.status = 'active'),
                   'completed', (select count(*) from public.players x join public.player_round_states s on s.player_id = x.id and s.round_id = g.id
                                  where x.team_id = t.id and x.status = 'active' and s.mission_completed),
                   'last_done_at', (select max(s.completed_at) from public.players x join public.player_round_states s on s.player_id = x.id and s.round_id = g.id
                                  where x.team_id = t.id and x.status = 'active')
                 ) order by t.sort_order) from public.teams t where t.room_id = r.id), '[]'::jsonb) else null end,
      'finishers', case when v_rank = 'none' then '[]'::jsonb else coalesce((
          select jsonb_agg(f) from (
            select jsonb_build_object('id', x.id, 'name', x.name, 'avatar', x.avatar, 'completed_at', s.completed_at, 'seq', s.completion_seq) as f
              from public.player_round_states s join public.players x on x.id = s.player_id
             where s.round_id = g.id and s.mission_completed and x.status = 'active'
             order by s.completed_at, s.completion_seq
             limit case when v_rank = 'top3' then 3 else 100 end) z), '[]'::jsonb) end
    );
  end if;

  return jsonb_build_object(
    'server_now', now(),
    'room', jsonb_build_object('id', r.id, 'code', r.room_code, 'name', r.room_name, 'mode', r.game_mode, 'status', r.status,
      'announcement', r.announcement->>'text',
      'settings', jsonb_build_object(
        'answerFormat', r.settings->'answerFormat', 'hintsEnabled', r.settings->'hintsEnabled', 'protectEnabled', r.settings->'protectEnabled',
        'supplyEnabled', r.settings->'supplyEnabled', 'showRanking', r.settings->'showRanking', 'showMatchHints', r.settings->'showMatchHints',
        'soundLocked', r.settings->'soundLocked', 'rpsSeconds', r.settings->'rpsSeconds', 'exchangeSeconds', r.settings->'exchangeSeconds',
        'teamWinRule', r.settings->'teamWinRule', 'step', r.settings->'step',
        'handSize', r.settings->'handSize', 'measure', r.settings->'measure', 'exchangeQuiz', r.settings->'exchangeQuiz')),
    'round', case when g.id is null then null else jsonb_build_object('id', g.id, 'no', g.round_no, 'status', g.status, 'started_at', g.started_at,
      'ends_at', g.ends_at, 'paused_at', g.paused_at, 'finished_at', g.finished_at, 'finish_reason', g.finish_reason) end,
    'me', jsonb_build_object('id', p.id, 'name', p.name, 'student_number', p.student_number, 'avatar', p.avatar, 'team_id', p.team_id,
      'teacher_message', p.teacher_message->>'text'),
    'team', v_team,
    'state', v_state,
    'match', v_match,
    'board', v_board,
    'cheers', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'from', fx.name, 'avatar', fx.avatar, 'cheer', e.event_data->>'cheer', 'at', e.created_at) order by e.id desc)
        from public.game_events e join public.players fx on fx.id = e.player_id
       where e.room_id = r.id and e.round_id = g.id and e.event_type = 'cheer' and e.created_at > now() - interval '20 seconds'
         and fx.team_id is not distinct from p.team_id and e.player_id <> p.id), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------------
-- 교환·보호·미션: 카드 파라미터는 이번 라운드 카드만
-- ---------------------------------------------------------------------------
create or replace function public.exchange_cards(p_room_id uuid, p_match_id uuid, p_take_card uuid, p_give_card uuid, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  m public.matches;
  ct public.cards;
  cg public.cards;
  v_loser uuid;
begin
  select * into c from public._playing(p_room_id);
  if p_request_id is not null and exists (select 1 from public.exchanges where request_id = p_request_id) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  select * into m from public.matches where id = p_match_id and round_id = (c.g).id for update;
  if not found then perform public._err('NOT_YOUR_MATCH'); end if;
  if m.status <> 'exchange' then perform public._err('EXCHANGE_CLOSED'); end if;
  if m.winner_id is distinct from (c.p).id then perform public._err('NOT_WINNER'); end if;
  if not (m.exchange_unlocked or m.exchange_quiz is null) then perform public._err('QUIZ_FIRST'); end if;
  v_loser := case when m.player_a_id = (c.p).id then m.player_b_id else m.player_a_id end;

  select * into ct from public.cards where id = p_take_card and round_id = (c.g).id for update;
  select * into cg from public.cards where id = p_give_card and round_id = (c.g).id for update;
  if ct.id is null or cg.id is null then perform public._err('CARD_NOT_FOUND'); end if;
  if cg.owner_player_id is distinct from (c.p).id or cg.location <> 'hand' then perform public._err('NOT_YOUR_CARD'); end if;
  if cg.is_protected then perform public._err('GIVE_PROTECTED'); end if;
  if m.opponent_kind = 'computer' then
    if ct.location <> 'computer' or ct.holder_ref is distinct from m.id then perform public._err('CARD_NOT_FOUND'); end if;
  else
    if ct.owner_player_id is distinct from v_loser or ct.location <> 'hand' then perform public._err('CARD_NOT_FOUND'); end if;
    if ct.is_protected then perform public._err('CARD_PROTECTED'); end if;
  end if;

  if m.opponent_kind = 'computer' then
    update public.cards set location = 'computer', owner_player_id = null, holder_ref = m.id, is_protected = false where id = cg.id;
  else
    update public.cards set owner_player_id = v_loser, is_protected = false where id = cg.id;
  end if;
  update public.cards set location = 'hand', owner_player_id = (c.p).id, holder_ref = null, is_protected = false where id = ct.id;

  insert into public.exchanges (round_id, match_id, kind, player_a_id, player_b_id, card_a_id, card_b_id, request_id)
  values ((c.g).id, m.id, case when m.opponent_kind = 'computer' then 'computer' else 'match' end, (c.p).id, v_loser, cg.id, ct.id, p_request_id);

  update public.player_round_states
     set exchange_count = exchange_count + 1,
         last_progress_at = case
           when player_id = (c.p).id and ct.value_ml = target_ml and ct.unit = target_unit then now()
           when player_id = v_loser and cg.value_ml = target_ml and cg.unit = target_unit then now()
           else last_progress_at end
   where round_id = (c.g).id and player_id in ((c.p).id, v_loser);
  select * into m from public.matches where id = m.id;
  perform public._close_match(m, 'finished', 'exchanged');
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'exchange', jsonb_build_object('match_id', m.id, 'gave', cg.value_ml, 'got', ct.value_ml));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.set_protect(p_room_id uuid, p_card_id uuid, p_protect boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  cd public.cards;
begin
  if p_protect is null then perform public._err('BAD_REQUEST'); end if;
  select * into c from public._playing(p_room_id);
  if not ((c.r).settings->>'protectEnabled')::boolean then perform public._err('PROTECT_OFF'); end if;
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

-- ---------------------------------------------------------------------------
-- 보급 상자: 요청 빈도 제한, 이번 라운드 카드만, 닫기는 '내 열린 상자'가 맞을 때만 카드 반환
-- ---------------------------------------------------------------------------
create or replace function public.answer_supply(p_room_id uuid, p_offer_id uuid, p_answer int) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  o public.supply_offers;
  v_match uuid;
  v_decoys uuid[];
  v_step int;
  v_val int;
begin
  select * into c from public._playing(p_room_id);
  perform public._rate_limit('supply:' || (c.p).id, 30, interval '1 minute');
  select * into o from public.supply_offers where id = p_offer_id and round_id = (c.g).id and player_id = (c.p).id for update;
  if not found or o.status <> 'question' then perform public._err('OFFER_CLOSED'); end if;
  if p_answer is null then perform public._err('BAD_ANSWER'); end if;
  if p_answer <> o.question_value then
    update public.supply_offers set wrong_answers = wrong_answers + 1 where id = o.id;
    perform public._bump_players(p_room_id, array[(c.p).id]);
    return jsonb_build_object('correct', false);
  end if;
  v_step := case when (c.g).settings->>'step' = '10' then 10 else 100 end;
  -- 목표와 같은 카드 1장 (없으면 새로 만듦)
  select id into v_match from public.cards
   where round_id = (c.g).id and location = 'supply' and value_ml = (c.st).target_ml and unit = (c.st).target_unit
   order by random() limit 1 for update skip locked;
  if v_match is null then
    v_match := public._new_card((c.g).id, (c.st).target_ml, public._rand_format((c.st).target_unit), 'supply', null, true);
  end if;
  -- 헷갈리기 쉬운 다른 카드 2장
  select coalesce(array_agg(id), '{}') into v_decoys from (
    select id from public.cards
     where round_id = (c.g).id and location = 'supply' and not (value_ml = (c.st).target_ml and unit = (c.st).target_unit)
     order by (unit = (c.st).target_unit and value_ml = any (public._near_miss((c.st).target_ml, v_step))) desc, (unit = (c.st).target_unit) desc, random()
     limit 2 for update skip locked) z;
  foreach v_val in array public._near_miss((c.st).target_ml, v_step) loop
    exit when coalesce(array_length(v_decoys, 1), 0) >= 2;
    v_decoys := v_decoys || public._new_card((c.g).id, v_val, public._rand_format((c.st).target_unit), 'supply', null, true);
  end loop;
  update public.cards set location = 'offer', holder_ref = o.id where round_id = (c.g).id and id = any (v_decoys || v_match);
  update public.supply_offers set status = 'choosing', card_ids = (select array_agg(x order by random()) from unnest(v_decoys || v_match) x) where id = o.id;
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('correct', true);
end $$;

create or replace function public.pick_supply(p_room_id uuid, p_offer_id uuid, p_card_id uuid, p_give_card_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  o public.supply_offers;
  pick public.cards;
  give public.cards;
begin
  select * into c from public._playing(p_room_id);
  perform public._rate_limit('supply:' || (c.p).id, 30, interval '1 minute');
  select * into o from public.supply_offers where id = p_offer_id and round_id = (c.g).id and player_id = (c.p).id for update;
  if not found or o.status <> 'choosing' then perform public._err('OFFER_CLOSED'); end if;
  if p_card_id is null or not (p_card_id = any (o.card_ids)) then perform public._err('CARD_NOT_FOUND'); end if;
  select * into pick from public.cards where id = p_card_id and round_id = (c.g).id for update;
  select * into give from public.cards where id = p_give_card_id and round_id = (c.g).id for update;
  if give.id is null or give.owner_player_id is distinct from (c.p).id or give.location <> 'hand' then perform public._err('NOT_YOUR_CARD'); end if;
  if give.is_protected then perform public._err('GIVE_PROTECTED'); end if;
  if pick.id is null or pick.location <> 'offer' or pick.holder_ref is distinct from o.id then perform public._err('CARD_NOT_FOUND'); end if;
  -- 정답 카드를 자동으로 알려 주지 않는다: 다른 카드를 고르면 다시 고르게 한다.
  if pick.value_ml <> (c.st).target_ml or pick.unit <> (c.st).target_unit then
    update public.supply_offers set wrong_picks = wrong_picks + 1 where id = o.id;
    perform public._bump_players(p_room_id, array[(c.p).id]);
    return jsonb_build_object('ok', false, 'code', 'NOT_MATCH');
  end if;
  update public.cards set location = 'supply', owner_player_id = null, is_protected = false where id = give.id;
  update public.cards set location = 'hand', owner_player_id = (c.p).id, holder_ref = null where id = pick.id;
  update public.cards set location = 'supply', holder_ref = null where round_id = (c.g).id and holder_ref = o.id and location = 'offer';
  update public.supply_offers set status = 'done' where id = o.id;
  insert into public.exchanges (round_id, kind, player_a_id, card_a_id, card_b_id)
  values ((c.g).id, 'supply', (c.p).id, give.id, pick.id);
  update public.player_round_states
     set supply_used = supply_used + case when supply_tokens > 0 then 0 else 1 end,
         supply_tokens = greatest(0, supply_tokens - 1),
         lose_streak = 0, last_progress_at = now()
   where id = (c.st).id;
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'supply_used', jsonb_build_object('reason', o.reason));
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.close_supply(p_room_id uuid, p_offer_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c record;
begin
  select * into c from public._playing(p_room_id);
  -- 먼저 '내 열린 상자'인지 확인하며 닫고, 맞을 때만 보여 주던 카드를 보급 상자로 돌린다
  update public.supply_offers set status = 'cancelled'
   where id = p_offer_id and round_id = (c.g).id and player_id = (c.p).id and status in ('question', 'choosing');
  if found then
    update public.cards set location = 'supply', holder_ref = null
     where round_id = (c.g).id and holder_ref = p_offer_id and location = 'offer';
    perform public._bump_players(p_room_id, array[(c.p).id]);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 교환 문제 답하기: NULL 답 거부, 문제가 없는 대결은 안전하게 열어 줌
-- ---------------------------------------------------------------------------
create or replace function public.answer_exchange_quiz(p_room_id uuid, p_match_id uuid, p_answer int) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  m public.matches;
begin
  select * into c from public._playing(p_room_id);
  perform public._rate_limit('quiz:' || (c.p).id, 30, interval '1 minute');
  if p_answer is null then perform public._err('BAD_ANSWER'); end if;
  select * into m from public.matches where id = p_match_id and round_id = (c.g).id for update;
  if not found then perform public._err('NOT_YOUR_MATCH'); end if;
  if m.status <> 'exchange' then perform public._err('EXCHANGE_CLOSED'); end if;
  if m.winner_id is distinct from (c.p).id then perform public._err('NOT_WINNER'); end if;
  if m.exchange_unlocked then return jsonb_build_object('correct', true, 'already', true); end if;
  if m.exchange_quiz is null or (m.exchange_quiz->>'value') is null then
    -- 문제가 붙지 않은 대결(이전 버전에서 시작 등): 막히지 않도록 바로 연다
    update public.matches set exchange_unlocked = true where id = m.id;
    perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
    return jsonb_build_object('correct', true, 'already', true);
  end if;
  if p_answer <> (m.exchange_quiz->>'value')::int then
    update public.matches set exchange_quiz_wrong = exchange_quiz_wrong + 1 where id = m.id;
    perform public._log(p_room_id, (c.g).id, (c.p).id, 'exchange_quiz_wrong', jsonb_build_object('match_id', m.id, 'answer', p_answer));
    perform public._bump_players(p_room_id, array[(c.p).id]);
    return jsonb_build_object('correct', false);
  end if;
  update public.matches
     set exchange_unlocked = true,
         exchange_deadline = now() + make_interval(secs => ((c.r).settings->>'exchangeSeconds')::int)
   where id = m.id;
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'exchange_quiz_solved', jsonb_build_object('match_id', m.id, 'wrong', m.exchange_quiz_wrong));
  perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
  return jsonb_build_object('correct', true);
end $$;

-- ---------------------------------------------------------------------------
-- 교사 RPC: 방 잠금 → 권한 확인·읽기 순서로 (잠금 대기 중 바뀐 상태를 보지 못하는 문제 방지)
-- ---------------------------------------------------------------------------
create or replace function public.update_room(p_room_id uuid, p_name text, p_mode text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_new jsonb;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  v_new := public._sanitize_settings(r.settings || coalesce(p_settings, '{}'::jsonb));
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
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true, 'settings', v_new);
end $$;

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
  if p_teams is null or jsonb_typeof(p_teams) <> 'array' or jsonb_array_length(p_teams) > 12 then perform public._err('BAD_TEAMS'); end if;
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

-- 라운드 시작. payload 의 손패는 학생마다 손패 수(handSize)장, 카드 표기는 lml/ml/kgg/g.
-- NULL 값이 검사를 건너뛰지 못하도록 모든 비교를 coalesce 로 감싼다.
create or replace function public.start_round(p_room_id uuid, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_round uuid;
  v_no int;
  v_step int;
  v_n int;
  e jsonb;
  c jsonb;
  v_pid uuid;
  v_kind text;
  v_a int;
  v_b int;
  v_ans int;
  v_size int;
  v_unit text;
  v_matching int;
  v_targets text[] := '{}';
  v_hand_vals text[] := '{}';
  v_reserve_vals text[] := '{}';
  v_qid uuid;
  v_active uuid[];
  v_payload_ids uuid[];
  v_team_fill uuid;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._err('IN_PROGRESS'); end if;
  if p_payload is null or jsonb_typeof(p_payload->'players') is distinct from 'array'
     or (p_payload ? 'reserve' and jsonb_typeof(p_payload->'reserve') <> 'array') then
    perform public._err('BAD_DECK');
  end if;
  r.settings := public._sanitize_settings(r.settings);
  v_step := (r.settings->>'step')::int;
  v_size := (r.settings->>'handSize')::int;

  select coalesce(array_agg(id order by id), '{}') into v_active from public.players where room_id = p_room_id and status = 'active';
  select coalesce(array_agg((x->>'player_id')::uuid order by (x->>'player_id')::uuid), '{}') into v_payload_ids
    from jsonb_array_elements(p_payload->'players') x;
  if v_active <> v_payload_ids then perform public._err('PLAYERS_CHANGED'); end if;
  v_n := coalesce(array_length(v_active, 1), 0);
  if v_n < 1 or (v_n < 2 and not (r.settings->>'computerFill')::boolean) then perform public._err('NOT_ENOUGH_PLAYERS'); end if;

  -- 모둠전: 모둠이 없는 학생은 인원이 적은 모둠으로
  if r.game_mode = 'team' then
    if not exists (select 1 from public.teams where room_id = p_room_id) then perform public._err('NO_TEAMS'); end if;
    for v_pid in select id from public.players where room_id = p_room_id and status = 'active' and team_id is null loop
      select t.id into v_team_fill from public.teams t where t.room_id = p_room_id
       order by (select count(*) from public.players x where x.team_id = t.id and x.status = 'active'), t.sort_order limit 1;
      update public.players set team_id = v_team_fill where id = v_pid;
    end loop;
  end if;

  -- 검증 1: 문제 (서버가 답을 다시 계산)
  for e in select * from jsonb_array_elements(p_payload->'players') loop
    v_kind := e->'question'->>'kind';
    v_a := (e->'question'->>'a')::int;
    v_b := (e->'question'->>'b')::int;
    if coalesce(v_kind, '') not in ('add', 'sub') or v_a is null or v_b is null or v_a <= 0 or v_b <= 0
       or v_a % v_step <> 0 or v_b % v_step <> 0
       or coalesce(e->'question'->>'aFormat', 'lml') not in ('lml', 'ml', 'kgg', 'g')
       or coalesce(e->'question'->>'bFormat', 'lml') not in ('lml', 'ml', 'kgg', 'g')
       or public._unit_of(e->'question'->>'aFormat') <> public._unit_of(e->'question'->>'bFormat') then
      perform public._err('BAD_DECK');
    end if;
    v_ans := case when v_kind = 'add' then v_a + v_b else v_a - v_b end;
    if v_ans < 1000 or v_ans > 9900 then perform public._err('BAD_DECK'); end if;
    v_unit := public._unit_of(e->'question'->>'aFormat');
    v_targets := v_targets || array_fill(v_unit || ':' || v_ans, array[v_size]);
    if jsonb_typeof(e->'hand') is distinct from 'array' or jsonb_array_length(e->'hand') <> v_size then perform public._err('BAD_DECK'); end if;
    v_matching := 0;
    for c in select * from jsonb_array_elements(e->'hand') loop
      if (c->>'value')::int is null or (c->>'value')::int <= 0 or (c->>'value')::int > 9990
         or coalesce(c->>'format', '') not in ('lml', 'ml', 'kgg', 'g') then
        perform public._err('BAD_DECK');
      end if;
      v_hand_vals := v_hand_vals || (public._unit_of(c->>'format') || ':' || ((c->>'value')::int));
      if public._unit_of(c->>'format') = v_unit and (c->>'value')::int = v_ans then v_matching := v_matching + 1; end if;
    end loop;
    if v_matching = v_size and v_n > 1 then
      perform public._err('BAD_DECK'); -- 처음부터 완성된 학생
    end if;
  end loop;
  for c in select * from jsonb_array_elements(coalesce(p_payload->'reserve', '[]'::jsonb)) loop
    if (c->>'value')::int is null or (c->>'value')::int <= 0 or (c->>'value')::int > 9990
       or coalesce(c->>'format', '') not in ('lml', 'ml', 'kgg', 'g') then
      perform public._err('BAD_DECK');
    end if;
    v_reserve_vals := v_reserve_vals || (public._unit_of(c->>'format') || ':' || ((c->>'value')::int));
  end loop;
  if jsonb_array_length(coalesce(p_payload->'reserve', '[]'::jsonb)) > v_n * 3 + 40 then perform public._err('BAD_DECK'); end if;

  -- 검증 2: 손패 전체 = 목표(단위:양) × 손패 수 (덱 전체가 누군가에게 필요한 카드) / 1명일 때는 예비 카드에 목표 카드가 손패 수만큼
  if v_n > 1 then
    if (select array_agg(x order by x) from unnest(v_hand_vals) x) is distinct from (select array_agg(x order by x) from unnest(v_targets) x) then
      perform public._err('BAD_DECK');
    end if;
    -- 예비 카드: 목표마다 인원 수 이상
    if exists (
      select 1 from (select t, count(*) / v_size as n from unnest(v_targets) t group by t) need
       where (select count(*) from unnest(v_reserve_vals) rv where rv = need.t) < need.n) then
      perform public._err('BAD_DECK');
    end if;
  else
    if (select count(*) from unnest(v_reserve_vals) rv where rv = v_targets[1]) < v_size then perform public._err('BAD_DECK'); end if;
  end if;

  -- 이전 라운드 데이터와 섞이지 않도록 새 라운드 생성
  select coalesce(max(round_no), 0) + 1 into v_no from public.game_rounds where room_id = p_room_id;
  insert into public.game_rounds (room_id, round_no, settings, ends_at)
  values (p_room_id, v_no, r.settings, now() + make_interval(secs => (r.settings->>'timeLimitSec')::int))
  returning id into v_round;

  for e in select * from jsonb_array_elements(p_payload->'players') loop
    v_pid := (e->>'player_id')::uuid;
    v_kind := e->'question'->>'kind';
    v_a := (e->'question'->>'a')::int;
    v_b := (e->'question'->>'b')::int;
    v_ans := case when v_kind = 'add' then v_a + v_b else v_a - v_b end;
    insert into public.player_round_states (round_id, player_id, target_ml, target_unit)
    values (v_round, v_pid, v_ans, public._unit_of(e->'question'->>'aFormat'));
    insert into public.questions (round_id, player_id, purpose, question_type, operand_a_ml, operand_b_ml, a_format, b_format, level, question_text, answer_ml)
    values (v_round, v_pid, 'main', v_kind, v_a, v_b, coalesce(e->'question'->>'aFormat', 'lml'), coalesce(e->'question'->>'bFormat', 'lml'),
            e->'question'->>'level',
            public._fmt(v_a, coalesce(e->'question'->>'aFormat', 'lml')) || case when v_kind = 'add' then ' + ' else ' − ' end
              || public._fmt(v_b, coalesce(e->'question'->>'bFormat', 'lml')),
            v_ans)
    returning id into v_qid;
    for c in select * from jsonb_array_elements(e->'hand') loop
      perform public._new_card(v_round, (c->>'value')::int, c->>'format', 'hand', v_pid);
    end loop;
    insert into public.player_signals (player_id, room_id) values (v_pid, p_room_id) on conflict do nothing;
  end loop;
  for c in select * from jsonb_array_elements(coalesce(p_payload->'reserve', '[]'::jsonb)) loop
    perform public._new_card(v_round, (c->>'value')::int, c->>'format', 'supply');
  end loop;

  update public.players set teacher_message = null where room_id = p_room_id;
  update public.rooms set status = 'playing', current_round_id = v_round, announcement = null where id = p_room_id;
  perform public._log(p_room_id, v_round, null, 'round_started', jsonb_build_object('round_no', v_no, 'players', v_n));
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true, 'round_id', v_round, 'round_no', v_no);
end $$;

create or replace function public.resume_round(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
  update public.rooms set status = 'playing' where id = p_room_id;
  select coalesce(array_agg(player_id), '{}') into v_ids from public.player_round_states where round_id = g.id;
  perform public._log(p_room_id, g.id, null, 'resumed', jsonb_build_object('paused_seconds', extract(epoch from v_delta)));
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, v_ids);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.end_round(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  if r.current_round_id is null or r.status not in ('playing', 'paused') then perform public._err('NOT_PLAYING'); end if;
  perform public._finish_round(r.current_round_id, 'teacher');
  return jsonb_build_object('ok', true);
end $$;

-- 시간 추가: 일시정지 중이면 정지 시각 기준으로 늘린다 (재개 때 정지 시간이 다시 더해지므로 중복 가산 방지)
create or replace function public.add_time(p_room_id uuid, p_seconds int) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  if r.status not in ('playing', 'paused') or r.current_round_id is null then perform public._err('NOT_PLAYING'); end if;
  if p_seconds is null or p_seconds not between 10 and 900 then perform public._err('BAD_TIME'); end if;
  update public.game_rounds
     set ends_at = case when status = 'paused' and paused_at is not null then greatest(ends_at, paused_at)
                        else greatest(ends_at, now()) end
                   + make_interval(secs => p_seconds)
   where id = r.current_round_id;
  perform public._log(p_room_id, r.current_round_id, null, 'time_added', jsonb_build_object('seconds', p_seconds));
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.reset_to_lobby(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._finish_round(r.current_round_id, 'teacher'); end if;
  update public.rooms set status = 'lobby', announcement = null where id = p_room_id;
  update public.players set teacher_message = null where room_id = p_room_id;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- 교사 보조 RPC 공통: 그 방의 학생인지 확인
create or replace function public._room_player(p_room_id uuid, p_player_id uuid) returns void
language plpgsql as $$
begin
  if p_player_id is null or not exists (select 1 from public.players where id = p_player_id and room_id = p_room_id) then
    perform public._err('PLAYER_NOT_FOUND');
  end if;
end $$;

create or replace function public.kick_player(p_room_id uuid, p_player_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  m public.matches;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  perform public._room_player(p_room_id, p_player_id);
  if r.current_round_id is not null then
    for m in select * from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
               and (player_a_id = p_player_id or player_b_id = p_player_id) loop
      perform public._close_match(m, 'cancelled', 'kicked');
    end loop;
    if not coalesce((select mission_completed from public.player_round_states where round_id = r.current_round_id and player_id = p_player_id), true) then
      perform public._reclaim_cards(r.current_round_id, p_player_id);
    end if;
    update public.cards set location = 'supply', holder_ref = null
     where round_id = r.current_round_id and location = 'offer'
       and holder_ref in (select id from public.supply_offers where round_id = r.current_round_id and player_id = p_player_id);
    update public.supply_offers set status = 'cancelled' where player_id = p_player_id and status in ('question', 'choosing');
  end if;
  update public.players set status = 'kicked' where id = p_player_id;
  perform public._log(p_room_id, r.current_round_id, p_player_id, 'kicked', '{}');
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, array[p_player_id]);
  if r.current_round_id is not null then perform public._check_victory_all(r.current_round_id); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.cancel_player_match(p_room_id uuid, p_player_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  m public.matches;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  perform public._room_player(p_room_id, p_player_id);
  if r.current_round_id is null then return jsonb_build_object('ok', true); end if;
  for m in select * from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
             and (player_a_id = p_player_id or player_b_id = p_player_id) loop
    perform public._close_match(m, 'cancelled', 'teacher');
  end loop;
  update public.player_round_states set phase = 'idle', searching_since = null
   where round_id = r.current_round_id and player_id = p_player_id and phase = 'searching';
  perform public._bump_players(p_room_id, array[p_player_id]);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.grant_hint(p_room_id uuid, p_player_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  perform public._room_player(p_room_id, p_player_id);
  if r.current_round_id is null or r.status not in ('playing', 'paused') then perform public._err('NOT_PLAYING'); end if;
  update public.player_round_states set hint_granted = least(3, greatest(hint_granted, hints_used) + 1)
   where round_id = r.current_round_id and player_id = p_player_id;
  perform public._bump_players(p_room_id, array[p_player_id]);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.grant_supply(p_room_id uuid, p_player_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  perform public._room_player(p_room_id, p_player_id);
  if r.current_round_id is null or r.status not in ('playing', 'paused') then perform public._err('NOT_PLAYING'); end if;
  update public.player_round_states set supply_tokens = least(5, supply_tokens + 1)
   where round_id = r.current_round_id and player_id = p_player_id;
  perform public._log(p_room_id, r.current_round_id, p_player_id, 'supply_granted', '{}');
  perform public._bump_players(p_room_id, array[p_player_id]);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.announce(p_room_id uuid, p_text text, p_player_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_msg jsonb;
begin
  r := public._teacher_room(p_room_id);
  if char_length(trim(coalesce(p_text, ''))) not between 1 and 120 then perform public._err('BAD_MESSAGE'); end if;
  if p_player_id is not null then perform public._room_player(p_room_id, p_player_id); end if;
  v_msg := jsonb_build_object('text', trim(p_text), 'at', now(), 'id', gen_random_uuid());
  if p_player_id is null then
    update public.rooms set announcement = v_msg where id = p_room_id;
    perform public._bump_room(p_room_id);
  else
    update public.players set teacher_message = v_msg where id = p_player_id and room_id = p_room_id;
    perform public._bump_players(p_room_id, array[p_player_id]);
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.clear_announcement(p_room_id uuid, p_player_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  if p_player_id is null then
    update public.rooms set announcement = null where id = p_room_id;
    perform public._bump_room(p_room_id);
  else
    perform public._room_player(p_room_id, p_player_id);
    update public.players set teacher_message = null where id = p_player_id and room_id = p_room_id;
    perform public._bump_players(p_room_id, array[p_player_id]);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 교사 대시보드·전광판: 이번 라운드 카드만, 손패 수는 라운드 기준
-- ---------------------------------------------------------------------------
create or replace function public.get_teacher_view(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
begin
  r := public._teacher_room(p_room_id);
  -- 교사 화면이 열려 있으면 정비도 함께 (잠금 대기 없이 시도)
  if pg_try_advisory_xact_lock(hashtextextended(p_room_id::text, 7)) then
    perform public._maintain(p_room_id);
    select * into r from public.rooms where id = p_room_id;
  end if;
  select * into g from public.game_rounds where id = r.current_round_id;
  return jsonb_build_object(
    'server_now', now(),
    'room', jsonb_build_object('id', r.id, 'code', r.room_code, 'name', r.room_name, 'mode', r.game_mode, 'status', r.status,
              'settings', r.settings, 'announcement', r.announcement->>'text', 'dev_mode', r.dev_mode, 'created_at', r.created_at, 'expires_at', r.expires_at),
    'round', case when g.id is null then null else to_jsonb(g) end,
    'rounds', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'no', x.round_no, 'status', x.status, 'started_at', x.started_at, 'finished_at', x.finished_at) order by x.round_no desc)
                          from public.game_rounds x where x.room_id = r.id), '[]'::jsonb),
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color, 'sort_order', t.sort_order) order by t.sort_order)
                         from public.teams t where t.room_id = r.id), '[]'::jsonb),
    'players', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'student_number', p.student_number, 'avatar', p.avatar, 'team_id', p.team_id,
        'is_bot', p.is_bot, 'dev_offline', p.dev_offline, 'online', public._is_online(p), 'last_seen_at', p.last_seen_at, 'joined_at', p.joined_at,
        'teacher_message', p.teacher_message->>'text',
        'state', case when s.id is null then null else jsonb_build_object(
          'question', q.question_text, 'answer_ml', q.answer_ml, 'target_ml', s.target_ml, 'target_unit', s.target_unit,
          'question_completed', s.question_completed, 'question_completed_at', s.question_completed_at,
          'wrong_attempts', s.wrong_attempts, 'hints_used', s.hints_used, 'hint_granted', s.hint_granted,
          'mission_completed', s.mission_completed, 'completed_at', s.completed_at, 'completion_seq', s.completion_seq,
          'phase', s.phase, 'wins', s.wins, 'losses', s.losses, 'draws', s.draws, 'lose_streak', s.lose_streak,
          'exchange_count', s.exchange_count, 'supply_used', s.supply_used, 'supply_tokens', s.supply_tokens,
          'extra_solved', s.extra_solved, 'reclaimed', s.reclaimed,
          'current_match_id', s.current_match_id,
          'hand', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'format', c.display_format, 'text', c.display_text, 'protected', c.is_protected) order by c.created_at, c.id)
                             from public.cards c where c.round_id = g.id and c.owner_player_id = p.id and c.location = 'hand'), '[]'::jsonb)) end
      ) order by p.join_seq)
      from public.players p
      left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
      left join public.questions q on q.player_id = p.id and q.round_id = g.id and q.purpose = 'main'
      where p.room_id = r.id and p.status = 'active'), '[]'::jsonb),
    'matches', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'a', m.player_a_id, 'b', m.player_b_id, 'kind', m.opponent_kind,
                   'computer_name', m.computer_name, 'status', m.status, 'rps_round', m.rps_round, 'winner_id', m.winner_id))
                 from public.matches m where m.round_id = g.id and m.status in ('choosing', 'exchange')), '[]'::jsonb),
    'card_stats', case when g.id is null then null else (
      select jsonb_build_object('hand', count(*) filter (where location = 'hand'), 'supply', count(*) filter (where location = 'supply'),
               'offer', count(*) filter (where location = 'offer'), 'computer', count(*) filter (where location = 'computer'),
               'minted', count(*) filter (where minted), 'total', count(*))
        from public.cards where round_id = g.id) end,
    'events', coalesce((select jsonb_agg(z order by (z->>'id')::bigint desc) from (
        select jsonb_build_object('id', e.id, 'type', e.event_type, 'player_id', e.player_id, 'data', e.event_data, 'at', e.created_at) as z
          from public.game_events e where e.room_id = r.id and e.round_id is not distinct from g.id
         order by e.id desc limit 30) y), '[]'::jsonb)
  );
end $$;

create or replace function public.get_display_view(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
  v_rank text;
begin
  r := public._teacher_room(p_room_id);
  select * into g from public.game_rounds where id = r.current_round_id;
  v_rank := r.settings->>'showRanking';
  return jsonb_build_object(
    'server_now', now(),
    'room', jsonb_build_object('id', r.id, 'code', r.room_code, 'name', r.room_name, 'mode', r.game_mode, 'status', r.status,
              'announcement', r.announcement->>'text',
              -- 진행/완료 라운드가 있으면 그 라운드의 손패 수 (이전 2장 라운드가 5장으로 보이지 않도록)
              'handSize', case when g.id is not null then to_jsonb(public._hand_size(g.id)) else coalesce(r.settings->'handSize', '5'::jsonb) end,
              'showRanking', v_rank, 'teamWinRule', r.settings->'teamWinRule'),
    'round', case when g.id is null then null else jsonb_build_object('id', g.id, 'no', g.round_no, 'status', g.status, 'started_at', g.started_at,
              'ends_at', g.ends_at, 'paused_at', g.paused_at, 'finished_at', g.finished_at, 'winner_team_id', g.winner_team_id) end,
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color,
               'members', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar,
                              'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
                              'matching', case when s.question_completed then (select count(*) from public.cards c where c.round_id = g.id and c.owner_player_id = p.id
                                             and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
                            order by p.join_seq)
                            from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
                           where p.team_id = t.id and p.status = 'active'), '[]'::jsonb)) order by t.sort_order)
               from public.teams t where t.room_id = r.id), '[]'::jsonb),
    'players', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar, 'team_id', p.team_id,
               'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
               'matching', case when s.question_completed then (select count(*) from public.cards c where c.round_id = g.id and c.owner_player_id = p.id
                              and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
               order by p.join_seq)
               from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
              where p.room_id = r.id and p.status = 'active'), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------------
-- 개발용 가상 학생: 잠금 먼저, 이번 라운드 카드만, 교환 문제 해금 시 신호
-- ---------------------------------------------------------------------------
create or replace function public.dev_add_bots(p_room_id uuid, p_count int) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  i int;
  v_n int;
  v_pid uuid;
  v_names text[] := array['하늘', '바다', '구름', '별님', '달님', '해님', '눈송이', '솔방울', '도토리', '단풍', '이슬', '무지개', '보리', '콩이', '밤톨'];
  v_avatars text[] := array['fox', 'rabbit', 'redpanda', 'duck', 'bear', 'squirrel', 'hedgehog', 'penguin', 'wolf', 'owl', 'deer', 'cat'];
begin
  perform public._lock_room(p_room_id);
  r := public._dev_room(p_room_id);
  if p_count is null or p_count not between 1 and 30 then perform public._err('BAD_COUNT'); end if;
  select count(*) into v_n from public.players where room_id = p_room_id and status = 'active';
  for i in 1..least(p_count, 40 - v_n) loop
    insert into public.players (room_id, name, student_number, avatar, is_bot)
    values (p_room_id, '가상' || v_names[1 + (v_n + i - 1) % array_length(v_names, 1)], v_n + i,
            v_avatars[1 + (v_n + i - 1) % 12], true)
    returning id into v_pid;
    insert into public.player_signals (player_id, room_id) values (v_pid, p_room_id);
    if r.status in ('playing', 'paused') then perform public._late_join(r.current_round_id, v_pid); end if;
  end loop;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.dev_bot_step(p_room_id uuid, p_accuracy numeric default 0.75) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
  b record;
  m public.matches;
  q public.questions;
  v_ans int;
  v_take uuid;
  v_give uuid;
  v_loser uuid;
  v_actions int := 0;
  v_step int;
begin
  perform public._lock_room(p_room_id);
  r := public._dev_room(p_room_id);
  select * into g from public.game_rounds where id = r.current_round_id;
  if g.id is null or g.status <> 'playing' then return jsonb_build_object('ok', true, 'actions', 0); end if;
  v_step := case when g.settings->>'step' = '10' then 10 else 100 end;

  for b in
    select p.id, p.dev_offline, s.question_completed, s.mission_completed, s.phase, s.current_match_id, s.target_ml, s.target_unit, s.reclaimed
      from public.players p join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
     where p.room_id = p_room_id and p.is_bot and p.status = 'active'
     order by random()
  loop
    if b.dev_offline then continue; end if;
    update public.players set last_seen_at = now() where id = b.id;
    if b.reclaimed then
      perform public._restore_cards(g.id, b.id, b.target_ml, v_step);
      update public.player_round_states set reclaimed = false, phase = 'idle' where round_id = g.id and player_id = b.id;
      continue;
    end if;
    if b.mission_completed then continue; end if;
    -- 1) 계산 문제
    if not b.question_completed then
      select * into q from public.questions where round_id = g.id and player_id = b.id and purpose = 'main';
      v_ans := case when random() < p_accuracy then q.answer_ml else q.answer_ml + (array[1000, -100, 100, 900])[public._rand_int(1, 4)] end;
      insert into public.question_attempts (question_id, player_id, submitted_answer, submitted_l, submitted_ml, is_correct)
      values (q.id, b.id, v_ans, v_ans / 1000, v_ans % 1000, v_ans = q.answer_ml);
      update public.player_round_states
         set question_completed = (v_ans = q.answer_ml),
             question_completed_at = case when v_ans = q.answer_ml then now() end,
             last_progress_at = now(),
             wrong_attempts = wrong_attempts + case when v_ans = q.answer_ml then 0 else 1 end
       where round_id = g.id and player_id = b.id;
      v_actions := v_actions + 1;
      continue;
    end if;
    -- 2) 미션 완료 확인
    if (select count(*) from public.cards where round_id = g.id and owner_player_id = b.id and location = 'hand'
          and value_ml = b.target_ml and unit = b.target_unit) = public._hand_size(g.id)
       and b.phase <> 'in_match' then
      update public.game_rounds set completion_counter = completion_counter + 1 where id = g.id;
      update public.player_round_states
         set mission_completed = true, completed_at = clock_timestamp(), phase = 'done',
             completion_seq = (select completion_counter from public.game_rounds where id = g.id)
       where round_id = g.id and player_id = b.id;
      update public.cards set is_protected = false where round_id = g.id and owner_player_id = b.id and is_protected;
      perform public._log(p_room_id, g.id, b.id, 'mission_complete', '{}');
      perform public._bump_room(p_room_id);
      perform public._check_victory(g.id, b.id);
      select * into g from public.game_rounds where id = g.id;
      exit when g.status <> 'playing';
      v_actions := v_actions + 1;
      continue;
    end if;
    -- 3) 대결 중
    if b.phase = 'in_match' then
      select * into m from public.matches where id = b.current_match_id;
      if m.status = 'choosing' then
        insert into public.match_choices (match_id, player_id, round_number, choice)
        values (m.id, b.id, m.rps_round, (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)])
        on conflict do nothing;
        perform public._resolve_rps(m.id);
        v_actions := v_actions + 1;
      elsif m.status = 'exchange' and m.winner_id = b.id and not (m.exchange_unlocked or m.exchange_quiz is null) then
        -- 교환 문제: 정답률만큼 맞힘
        if random() < p_accuracy then
          update public.matches set exchange_unlocked = true,
                 exchange_deadline = now() + make_interval(secs => (r.settings->>'exchangeSeconds')::int) where id = m.id;
          perform public._log(p_room_id, g.id, b.id, 'exchange_quiz_solved', jsonb_build_object('match_id', m.id, 'wrong', m.exchange_quiz_wrong));
        else
          update public.matches set exchange_quiz_wrong = exchange_quiz_wrong + 1 where id = m.id;
        end if;
        perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
        v_actions := v_actions + 1;
      elsif m.status = 'exchange' and m.winner_id = b.id then
        v_loser := case when m.player_a_id = b.id then m.player_b_id else m.player_a_id end;
        if m.opponent_kind = 'computer' then
          select id into v_take from public.cards where round_id = g.id and holder_ref = m.id and location = 'computer'
           order by (value_ml = b.target_ml and unit = b.target_unit) desc, random() limit 1;
        else
          select id into v_take from public.cards where round_id = g.id and owner_player_id = v_loser and location = 'hand' and not is_protected
           order by (value_ml = b.target_ml and unit = b.target_unit) desc, random() limit 1;
        end if;
        select id into v_give from public.cards where round_id = g.id and owner_player_id = b.id and location = 'hand' and not is_protected
         order by (value_ml = b.target_ml and unit = b.target_unit), random() limit 1;
        if v_take is not null and v_give is not null and exists (select 1 from public.cards where id = v_take and value_ml = b.target_ml and unit = b.target_unit) then
          if m.opponent_kind = 'computer' then
            update public.cards set location = 'computer', owner_player_id = null, holder_ref = m.id, is_protected = false where id = v_give;
          else
            update public.cards set owner_player_id = v_loser, is_protected = false where id = v_give;
          end if;
          update public.cards set location = 'hand', owner_player_id = b.id, holder_ref = null, is_protected = false where id = v_take;
          insert into public.exchanges (round_id, match_id, kind, player_a_id, player_b_id, card_a_id, card_b_id)
          values (g.id, m.id, case when m.opponent_kind = 'computer' then 'computer' else 'match' end, b.id, v_loser, v_give, v_take);
          update public.player_round_states set exchange_count = exchange_count + 1, last_progress_at = now()
           where round_id = g.id and player_id in (b.id, v_loser);
          select * into m from public.matches where id = m.id;
          perform public._close_match(m, 'finished', 'exchanged');
        else
          perform public._close_match(m, 'finished', 'skipped');
        end if;
        v_actions := v_actions + 1;
      end if;
      continue;
    end if;
    -- 4) 친구 만나기
    if b.phase = 'idle' then
      update public.player_round_states set phase = 'searching', searching_since = now() where round_id = g.id and player_id = b.id;
      perform public._try_pair(g.id, b.id);
      v_actions := v_actions + 1;
    end if;
  end loop;
  perform public._maintain(p_room_id, true);
  perform public._bump_activity(p_room_id);
  return jsonb_build_object('ok', true, 'actions', v_actions);
end $$;

-- ---------------------------------------------------------------------------
-- 실행 권한·search_path 다시 정리 (새 함수 포함)
-- ---------------------------------------------------------------------------
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname, p.proconfig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
    if f.proname not like '\_%' and f.proname not in ('cleanup_expired_rooms') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
    if not exists (select 1 from unnest(coalesce(f.proconfig, '{}'::text[])) c where c like 'search_path=%') then
      execute format('alter function %s set search_path = public, extensions', f.sig);
    end if;
  end loop;
end $$;
