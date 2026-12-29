-- =============================================================================
-- 학생용 RPC
-- =============================================================================

-- 참여 코드 확인 (방 이름·상태만 공개)
create or replace function public.peek_room(p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._rate_limit('peek:' || public._uid(), 30, interval '1 minute');
  select * into r from public.rooms where room_code = trim(p_code) and expires_at > now();
  if not found then perform public._err('ROOM_NOT_FOUND'); end if;
  return jsonb_build_object(
    'room_id', r.id, 'room_name', r.room_name, 'game_mode', r.game_mode, 'status', r.status,
    'player_count', (select count(*) from public.players where room_id = r.id and status = 'active' and not is_bot),
    'max_players', (r.settings->>'maxPlayers')::int,
    'my_player', (select jsonb_build_object('id', p.id, 'name', p.name, 'student_number', p.student_number, 'avatar', p.avatar)
                    from public.players p where p.room_id = r.id and p.auth_user_id = auth.uid() and p.status = 'active')
  );
end $$;

-- 늦게 들어온 학생: 문제와 카드 준비
create or replace function public._late_join(p_round_id uuid, p_player_id uuid) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_room public.rooms;
  q record;
  v_qid uuid;
  v_avoid int[];
  v_step int;
  v_other uuid;
  v_mine uuid;
begin
  if exists (select 1 from public.player_round_states where round_id = p_round_id and player_id = p_player_id) then return; end if;
  select r.* into v_room from public.rooms r join public.game_rounds g on g.room_id = r.id where g.id = p_round_id;
  v_step := (v_room.settings->>'step')::int;
  select coalesce(array_agg(target_ml), '{}') into v_avoid from public.player_round_states where round_id = p_round_id;
  select * into q from public._gen_question(v_room.settings->>'difficulty', v_step, v_avoid);
  insert into public.player_round_states (round_id, player_id, target_ml, supply_tokens)
  values (p_round_id, p_player_id, q.answer, 1);
  insert into public.questions (round_id, player_id, purpose, question_type, operand_a_ml, operand_b_ml, a_format, b_format, level, question_text, answer_ml)
  values (p_round_id, p_player_id, 'main', q.kind, q.a, q.b, q.a_format, q.b_format, q.level,
          public._fmt(q.a, q.a_format) || case when q.kind = 'add' then ' + ' else ' − ' end || public._fmt(q.b, q.b_format), q.answer)
  returning id into v_qid;
  -- 목표 카드 1장은 손에, 1장(+예비 1장)은 보급 상자에. 보급 상자 이용권 1회 지급.
  v_mine := public._new_card(p_round_id, q.answer, 'lml', 'supply', null, true);
  perform public._new_card(p_round_id, q.answer, 'ml', 'supply', null, true);
  perform public._new_card(p_round_id, q.answer, case when random() < 0.5 then 'lml' else 'ml' end, 'supply', null, true);
  select id into v_other from public.cards
   where round_id = p_round_id and location = 'supply' and value_ml <> q.answer
   order by random() limit 1 for update skip locked;
  if v_other is null then
    v_other := public._new_card(p_round_id, (public._near_miss(q.answer, v_step))[1], 'ml', 'supply', null, true);
  end if;
  update public.cards set location = 'hand', owner_player_id = p_player_id where id in (v_mine, v_other);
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

  if v_name = '' then
    if p_number is null then perform public._err('NAME_REQUIRED'); end if;
    v_name := p_number || '번';
  end if;
  if char_length(v_name) > 12 then perform public._err('NAME_TOO_LONG'); end if;
  if p_number is not null and (p_number < 1 or p_number > 99) then perform public._err('BAD_NUMBER'); end if;
  if p_avatar not in ('fox', 'rabbit', 'redpanda', 'duck', 'bear', 'squirrel', 'hedgehog', 'penguin', 'wolf', 'owl', 'deer', 'cat') then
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

-- 학생 화면에 필요한 데이터만 (정답·상대의 선택·다른 학생의 학습 기록은 포함하지 않음)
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
                           then (select count(*) from public.cards c where c.owner_player_id = x.id and c.location = 'hand' and c.value_ml = xs.target_ml)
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
                  from public.cards c where c.id = any (o.card_ids)), '[]'::jsonb) else '[]'::jsonb end)
      into v_offer
      from public.supply_offers o where o.player_id = p.id and o.round_id = g.id and o.status in ('question', 'choosing');

    v_state := jsonb_build_object(
      'question', jsonb_build_object('kind', q.question_type, 'a', q.operand_a_ml, 'b', q.operand_b_ml,
                                     'a_format', q.a_format, 'b_format', q.b_format, 'text', q.question_text),
      'question_completed', st.question_completed,
      'target_ml', case when st.question_completed then st.target_ml end,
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
                          from public.cards c where c.owner_player_id = p.id and c.location = 'hand'), '[]'::jsonb),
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
      v_show_opp_cards := m.status = 'exchange' and m.winner_id = p.id;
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
        'opponent', case when m.opponent_kind = 'computer' then
            jsonb_build_object('is_computer', true, 'name', m.computer_name, 'avatar', m.computer_avatar, 'team', null,
              'cards', coalesce((select jsonb_agg(case when v_show_opp_cards
                           then jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'format', c.display_format, 'text', c.display_text, 'protected', false)
                           else jsonb_build_object('hidden', true, 'protected', false) end order by c.id)
                         from public.cards c where c.holder_ref = m.id and c.location = 'computer'), '[]'::jsonb))
          else (select jsonb_build_object('is_computer', false, 'name', op.name, 'avatar', op.avatar,
                   'team', (select jsonb_build_object('name', t.name, 'color', t.color, 'avatar', t.avatar) from public.teams t where t.id = op.team_id),
                   'online', public._is_online(op),
                   'cards', coalesce((select jsonb_agg(case when v_show_opp_cards
                           then jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'format', c.display_format, 'text', c.display_text, 'protected', c.is_protected)
                           else jsonb_build_object('hidden', true, 'protected', c.is_protected) end order by c.created_at, c.id)
                         from public.cards c where c.owner_player_id = op.id and c.location = 'hand'), '[]'::jsonb))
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
        'teamWinRule', r.settings->'teamWinRule', 'step', r.settings->'step')),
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

-- 하트비트: 접속 상태 갱신 + 정비. 클라이언트는 받은 버전으로 놓친 변경을 확인한다.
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
  v_was_offline := p.last_seen_at < now() - interval '20 seconds';
  update public.players set last_seen_at = now() where id = p.id;
  select * into r from public.rooms where id = p_room_id;
  -- 카드를 회수당한 뒤 돌아온 학생 복구
  if r.current_round_id is not null and r.status = 'playing' then
    select * into st from public.player_round_states where round_id = r.current_round_id and player_id = p.id;
    if st.reclaimed then
      perform public._restore_cards(r.current_round_id, p.id, st.target_ml, (r.settings->>'step')::int);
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

-- 카운트다운이 끝났을 때 즉시 정비 요청
create or replace function public.tick(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not public.is_room_member(p_room_id) then perform public._err('NOT_IN_ROOM'); end if;
  perform public._rate_limit('tick:' || public._uid(), 60, interval '1 minute');
  perform public._lock_room(p_room_id);
  perform public._maintain(p_room_id, true);
  return jsonb_build_object('server_now', now());
end $$;

-- 게임 진행 중인 학생과 라운드를 잠그고 가져온다
create or replace function public._playing(p_room_id uuid, out p public.players, out g public.game_rounds, out st public.player_round_states, out r public.rooms)
language plpgsql set search_path = public, extensions as $$
begin
  p := public._my_player(p_room_id);
  perform public._lock_room(p_room_id);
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

create or replace function public.submit_answer(p_room_id uuid, p_l int default null, p_ml int default null, p_total int default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  q public.questions;
  v_total int;
  v_correct boolean;
begin
  select * into c from public._playing(p_room_id);
  perform public._rate_limit('ans:' || (c.p).id, 30, interval '1 minute');
  if (c.st).question_completed then
    return jsonb_build_object('correct', true, 'already', true);
  end if;
  select * into q from public.questions where round_id = (c.g).id and player_id = (c.p).id and purpose = 'main';
  if p_total is not null then
    v_total := p_total;
  else
    if p_ml is not null and (p_ml < 0 or p_ml > 999) then perform public._err('ML_OVERFLOW'); end if;
    v_total := coalesce(p_l, 0) * 1000 + coalesce(p_ml, 0);
  end if;
  if v_total < 0 or v_total > 99999 then perform public._err('BAD_ANSWER'); end if;
  v_correct := v_total = q.answer_ml;
  insert into public.question_attempts (question_id, player_id, submitted_answer, submitted_l, submitted_ml, is_correct)
  values (q.id, (c.p).id, v_total, p_l, p_ml, v_correct);
  if v_correct then
    update public.player_round_states
       set question_completed = true, question_completed_at = now(), last_progress_at = now()
     where id = (c.st).id;
    perform public._bump_room(p_room_id);
  else
    update public.player_round_states set wrong_attempts = wrong_attempts + 1 where id = (c.st).id;
    perform public._bump_activity(p_room_id);
  end if;
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('correct', v_correct, 'wrong_attempts', (c.st).wrong_attempts + case when v_correct then 0 else 1 end);
end $$;

create or replace function public.use_hint(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  v_unlocked int;
begin
  select * into c from public._playing(p_room_id);
  if not ((c.r).settings->>'hintsEnabled')::boolean and (c.st).hint_granted = 0 then perform public._err('HINTS_OFF'); end if;
  v_unlocked := least(3, greatest(
    case when (c.st).wrong_attempts >= 4 then 3 when (c.st).wrong_attempts >= 3 then 2 when (c.st).wrong_attempts >= 2 then 1 else 0 end,
    (c.st).hint_granted));
  if (c.st).hints_used >= v_unlocked then perform public._err('HINT_LOCKED'); end if;
  update public.player_round_states set hints_used = hints_used + 1 where id = (c.st).id;
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('hints_used', (c.st).hints_used + 1);
end $$;

create or replace function public.request_match(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  v_match uuid;
begin
  select * into c from public._playing(p_room_id);
  perform public._rate_limit('match:' || (c.p).id, 30, interval '1 minute');
  if not (c.st).question_completed then perform public._err('SOLVE_FIRST'); end if;
  if (c.st).mission_completed then perform public._err('ALREADY_DONE'); end if;
  if (c.st).phase = 'in_match' then
    return jsonb_build_object('status', 'matched', 'match_id', (c.st).current_match_id);
  end if;
  if exists (select 1 from public.supply_offers where player_id = (c.p).id and round_id = (c.g).id and status in ('question', 'choosing')) then
    perform public._err('SUPPLY_OPEN');
  end if;
  if (c.st).phase <> 'searching' then
    update public.player_round_states set phase = 'searching', searching_since = now() where id = (c.st).id;
  end if;
  v_match := public._try_pair((c.g).id, (c.p).id);
  perform public._bump_players(p_room_id, array[(c.p).id]);
  if v_match is null then
    return jsonb_build_object('status', 'searching');
  end if;
  return jsonb_build_object('status', 'matched', 'match_id', v_match);
end $$;

create or replace function public.cancel_search(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c record;
begin
  select * into c from public._playing(p_room_id);
  if (c.st).phase = 'searching' then
    update public.player_round_states set phase = 'idle', searching_since = null where id = (c.st).id;
    perform public._bump_players(p_room_id, array[(c.p).id]);
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.submit_choice(p_room_id uuid, p_match_id uuid, p_rps_round int, p_choice text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  m public.matches;
begin
  if p_choice not in ('scissors', 'rock', 'paper') then perform public._err('BAD_CHOICE'); end if;
  select * into c from public._playing(p_room_id);
  select * into m from public.matches where id = p_match_id and round_id = (c.g).id for update;
  if not found or (m.player_a_id <> (c.p).id and m.player_b_id is distinct from (c.p).id) then perform public._err('NOT_YOUR_MATCH'); end if;
  if m.status <> 'choosing' or m.rps_round <> p_rps_round then
    return jsonb_build_object('ok', false, 'code', 'STALE');
  end if;
  insert into public.match_choices (match_id, player_id, round_number, choice)
  values (m.id, (c.p).id, m.rps_round, p_choice)
  on conflict (match_id, player_id, round_number) do nothing;
  perform public._resolve_rps(m.id);
  perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
  return jsonb_build_object('ok', true);
end $$;

-- 승자의 카드 교환: 한 트랜잭션에서 두 카드의 소유권을 동시에 바꾼다.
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
  v_loser := case when m.player_a_id = (c.p).id then m.player_b_id else m.player_a_id end;

  select * into ct from public.cards where id = p_take_card for update;
  select * into cg from public.cards where id = p_give_card for update;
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
           when player_id = (c.p).id and ct.value_ml = target_ml then now()
           when player_id = v_loser and cg.value_ml = target_ml then now()
           else last_progress_at end
   where round_id = (c.g).id and player_id in ((c.p).id, v_loser);
  select * into m from public.matches where id = m.id;
  perform public._close_match(m, 'finished', 'exchanged');
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'exchange', jsonb_build_object('match_id', m.id, 'gave', cg.value_ml, 'got', ct.value_ml));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.skip_exchange(p_room_id uuid, p_match_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  m public.matches;
begin
  select * into c from public._playing(p_room_id);
  select * into m from public.matches where id = p_match_id and round_id = (c.g).id for update;
  if not found then perform public._err('NOT_YOUR_MATCH'); end if;
  if m.status <> 'exchange' then return jsonb_build_object('ok', true, 'already', true); end if;
  if m.winner_id is distinct from (c.p).id then perform public._err('NOT_WINNER'); end if;
  perform public._close_match(m, 'finished', 'skipped');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.set_protect(p_room_id uuid, p_card_id uuid, p_protect boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  cd public.cards;
begin
  select * into c from public._playing(p_room_id);
  if not ((c.r).settings->>'protectEnabled')::boolean then perform public._err('PROTECT_OFF'); end if;
  if (c.st).phase = 'in_match' then perform public._err('IN_MATCH'); end if;
  select * into cd from public.cards where id = p_card_id for update;
  if cd.owner_player_id is distinct from (c.p).id or cd.location <> 'hand' then perform public._err('NOT_YOUR_CARD'); end if;
  if p_protect then
    if not (c.st).question_completed then perform public._err('SOLVE_FIRST'); end if;
    if cd.value_ml <> (c.st).target_ml then perform public._err('PROTECT_NOT_MATCH'); end if;
    update public.cards set is_protected = false where owner_player_id = (c.p).id and location = 'hand' and id <> cd.id and is_protected;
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
begin
  select * into c from public._playing(p_room_id);
  if (c.st).mission_completed then return jsonb_build_object('ok', true, 'already', true); end if;
  if not (c.st).question_completed then perform public._err('SOLVE_FIRST'); end if;
  if (c.st).phase = 'in_match' then perform public._err('IN_MATCH'); end if;
  select count(*), count(*) filter (where value_ml = (c.st).target_ml) into v_total, v_match
    from public.cards where owner_player_id = (c.p).id and location = 'hand';
  if v_total <> 2 or v_match <> 2 then
    return jsonb_build_object('ok', false, 'code', 'NOT_YET', 'matching', v_match);
  end if;
  update public.game_rounds set completion_counter = completion_counter + 1 where id = (c.g).id returning completion_counter into v_seq;
  update public.player_round_states
     set mission_completed = true, completed_at = clock_timestamp(), completion_seq = v_seq, phase = 'done', searching_since = null
   where id = (c.st).id;
  update public.cards set is_protected = false where owner_player_id = (c.p).id and is_protected;
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'mission_complete', jsonb_build_object('seq', v_seq));
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, array[(c.p).id]);
  perform public._check_victory((c.g).id, (c.p).id);
  return jsonb_build_object('ok', true, 'seq', v_seq);
end $$;

-- ---------------------------------------------------------------------------
-- 보급 상자
-- ---------------------------------------------------------------------------
create or replace function public.open_supply(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  v_st record;
  v_kind text;
  v_value int;
  v_step int;
  v_id uuid;
begin
  select * into c from public._playing(p_room_id);
  if exists (select 1 from public.supply_offers where player_id = (c.p).id and round_id = (c.g).id and status in ('question', 'choosing')) then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  select * into v_st from public._supply_status((c.g).id, (c.p).id);
  if not v_st.eligible then perform public._err('SUPPLY_LOCKED'); end if;
  if (c.st).phase = 'searching' then
    update public.player_round_states set phase = 'idle', searching_since = null where id = (c.st).id;
  end if;
  v_step := ((c.r).settings->>'step')::int;
  v_kind := case when random() < 0.5 then 'to_ml' else 'to_lml' end;
  v_value := public._rand_int(1, 9) * 1000 + public._ml_part(v_step, v_step, 900);
  insert into public.supply_offers (round_id, player_id, question_type, question_value, question_text, reason)
  values ((c.g).id, (c.p).id, v_kind, v_value,
          case when v_kind = 'to_ml' then public._fmt(v_value, 'lml') || '는 몇 mL일까요?'
               else public._fmt(v_value, 'ml') || '는 몇 L 몇 mL일까요?' end,
          v_st.reason)
  returning id into v_id;
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('ok', true, 'offer_id', v_id);
end $$;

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
  select * into o from public.supply_offers where id = p_offer_id and player_id = (c.p).id for update;
  if not found or o.status <> 'question' then perform public._err('OFFER_CLOSED'); end if;
  if p_answer is distinct from o.question_value then
    update public.supply_offers set wrong_answers = wrong_answers + 1 where id = o.id;
    perform public._bump_players(p_room_id, array[(c.p).id]);
    return jsonb_build_object('correct', false);
  end if;
  v_step := ((c.r).settings->>'step')::int;
  -- 목표와 같은 카드 1장 (없으면 새로 만듦)
  select id into v_match from public.cards
   where round_id = (c.g).id and location = 'supply' and value_ml = (c.st).target_ml
   order by random() limit 1 for update skip locked;
  if v_match is null then
    v_match := public._new_card((c.g).id, (c.st).target_ml, case when random() < 0.5 then 'lml' else 'ml' end, 'supply', null, true);
  end if;
  -- 헷갈리기 쉬운 다른 카드 2장
  select coalesce(array_agg(id), '{}') into v_decoys from (
    select id from public.cards
     where round_id = (c.g).id and location = 'supply' and value_ml <> (c.st).target_ml
     order by (value_ml = any (public._near_miss((c.st).target_ml, v_step))) desc, random()
     limit 2 for update skip locked) z;
  foreach v_val in array public._near_miss((c.st).target_ml, v_step) loop
    exit when coalesce(array_length(v_decoys, 1), 0) >= 2;
    v_decoys := v_decoys || public._new_card((c.g).id, v_val, case when random() < 0.5 then 'lml' else 'ml' end, 'supply', null, true);
  end loop;
  update public.cards set location = 'offer', holder_ref = o.id where id = any (v_decoys || v_match);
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
  select * into o from public.supply_offers where id = p_offer_id and player_id = (c.p).id for update;
  if not found or o.status <> 'choosing' then perform public._err('OFFER_CLOSED'); end if;
  if not (p_card_id = any (o.card_ids)) then perform public._err('CARD_NOT_FOUND'); end if;
  select * into pick from public.cards where id = p_card_id for update;
  select * into give from public.cards where id = p_give_card_id for update;
  if give.owner_player_id is distinct from (c.p).id or give.location <> 'hand' then perform public._err('NOT_YOUR_CARD'); end if;
  if give.is_protected then perform public._err('GIVE_PROTECTED'); end if;
  if pick.location <> 'offer' or pick.holder_ref is distinct from o.id then perform public._err('CARD_NOT_FOUND'); end if;
  -- 정답 카드를 자동으로 알려 주지 않는다: 다른 카드를 고르면 다시 고르게 한다.
  if pick.value_ml <> (c.st).target_ml then
    update public.supply_offers set wrong_picks = wrong_picks + 1 where id = o.id;
    perform public._bump_players(p_room_id, array[(c.p).id]);
    return jsonb_build_object('ok', false, 'code', 'NOT_MATCH');
  end if;
  update public.cards set location = 'supply', owner_player_id = null, is_protected = false where id = give.id;
  update public.cards set location = 'hand', owner_player_id = (c.p).id, holder_ref = null where id = pick.id;
  update public.cards set location = 'supply', holder_ref = null where holder_ref = o.id and location = 'offer';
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
  update public.cards set location = 'supply', holder_ref = null where holder_ref = p_offer_id and location = 'offer';
  update public.supply_offers set status = 'cancelled' where id = p_offer_id and player_id = (c.p).id and status in ('question', 'choosing');
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 응원 / 추가 미션 / 나가기
-- ---------------------------------------------------------------------------
create or replace function public.send_cheer(p_room_id uuid, p_cheer text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  v_mates uuid[];
begin
  if p_cheer not in ('fighting', 'almost', 'best', 'slowly') then perform public._err('BAD_CHEER'); end if;
  select * into c from public._playing(p_room_id);
  if not (c.st).mission_completed then perform public._err('FINISH_FIRST'); end if;
  if (c.st).last_cheer_at > now() - interval '8 seconds' then perform public._err('CHEER_COOLDOWN'); end if;
  update public.player_round_states set last_cheer_at = now() where id = (c.st).id;
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'cheer', jsonb_build_object('cheer', p_cheer));
  select coalesce(array_agg(id), '{}') into v_mates from public.players
   where room_id = p_room_id and status = 'active' and team_id is not distinct from (c.p).team_id and id <> (c.p).id;
  perform public._bump_players(p_room_id, v_mates);
  return jsonb_build_object('ok', true);
end $$;

-- 추가 미션 기록 (순위에 영향 없음)
create or replace function public.record_extra(p_room_id uuid, p_correct boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
begin
  p := public._my_player(p_room_id);
  perform public._rate_limit('extra:' || p.id, 30, interval '1 minute');
  select * into r from public.rooms where id = p_room_id;
  update public.player_round_states
     set extra_tried = extra_tried + 1, extra_solved = extra_solved + case when p_correct then 1 else 0 end
   where round_id = r.current_round_id and player_id = p.id and mission_completed;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.leave_room(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
  m public.matches;
begin
  p := public._my_player(p_room_id);
  perform public._lock_room(p_room_id);
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is not null then
    for m in select * from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
               and (player_a_id = p.id or player_b_id = p.id) loop
      perform public._close_match(m, 'cancelled', 'left');
    end loop;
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

-- 누군가 빠져서 남은 학생이 모두 완료 상태가 된 경우 라운드 종료
create or replace function public._check_victory_all(p_round_id uuid) returns void
language plpgsql set search_path = public, extensions as $$
declare v_left int; v_status text;
begin
  select status into v_status from public.game_rounds where id = p_round_id;
  if v_status <> 'playing' then return; end if;
  select count(*) into v_left
    from public.player_round_states s join public.players p on p.id = s.player_id
   where s.round_id = p_round_id and p.status = 'active' and not s.mission_completed and s.phase <> 'away';
  if v_left = 0 and exists (select 1 from public.player_round_states s join public.players p on p.id = s.player_id
                             where s.round_id = p_round_id and p.status = 'active' and s.mission_completed) then
    perform public._finish_round(p_round_id, 'all_done');
  end if;
end $$;

-- 이 파일에서 추가한 정확한 함수 시그니처만 대상으로 한다.
revoke execute on function
  public.peek_room(text),
  public._late_join(uuid, uuid),
  public.join_room(text, text, int, text),
  public.get_student_view(uuid),
  public.heartbeat(uuid),
  public.tick(uuid),
  public._playing(uuid),
  public.submit_answer(uuid, int, int, int),
  public.use_hint(uuid),
  public.request_match(uuid),
  public.cancel_search(uuid),
  public.submit_choice(uuid, uuid, int, text),
  public.exchange_cards(uuid, uuid, uuid, uuid, uuid),
  public.skip_exchange(uuid, uuid),
  public.set_protect(uuid, uuid, boolean),
  public.claim_mission(uuid),
  public.open_supply(uuid),
  public.answer_supply(uuid, uuid, int),
  public.pick_supply(uuid, uuid, uuid, uuid),
  public.close_supply(uuid, uuid),
  public.send_cheer(uuid, text),
  public.record_extra(uuid, boolean),
  public.leave_room(uuid),
  public._check_victory_all(uuid)
from public, anon, authenticated;
grant execute on function
  public.peek_room(text),
  public.join_room(text, text, int, text),
  public.get_student_view(uuid),
  public.heartbeat(uuid),
  public.tick(uuid),
  public.submit_answer(uuid, int, int, int),
  public.use_hint(uuid),
  public.request_match(uuid),
  public.cancel_search(uuid),
  public.submit_choice(uuid, uuid, int, text),
  public.exchange_cards(uuid, uuid, uuid, uuid, uuid),
  public.skip_exchange(uuid, uuid),
  public.set_protect(uuid, uuid, boolean),
  public.claim_mission(uuid),
  public.open_supply(uuid),
  public.answer_supply(uuid, uuid, int),
  public.pick_supply(uuid, uuid, uuid, uuid),
  public.close_supply(uuid, uuid),
  public.send_cheer(uuid, text),
  public.record_extra(uuid, boolean),
  public.leave_room(uuid)
to authenticated;
