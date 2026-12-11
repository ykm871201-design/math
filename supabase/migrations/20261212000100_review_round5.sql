-- 코드 리뷰(5차) 반영 — Antigravity · GPT-6-Astra 교차 리뷰
--  1) 종료된 라운드의 학생·전자칠판 화면(get_student_view·get_display_view)도 라운드 스냅샷과 final_status 사용
--  2) away(카드 회수) 학생에 대한 서버 승리 판정과 결과·전자칠판 순위 기준 일치 (get_results에 phase·reclaimed 포함)
--  3) 게임 중 승리 규칙(teamWinRule·endOnFirstWin) 변경 시 기존 winner_team_id 정리 및 이미 충족된 첫 승리 즉시 종료 (+ resume_round 보완)
--  4) delete_room·cleanup_expired_rooms·pause_round·claim_room·dev_set_offline 잠금 순서 및 만료·알림 보강
--  5) hintsEnabled = false일 때 교사 힌트 지급이 오답 기반 자동 힌트까지 해금하지 않도록 수정
--  6) dev_bot_step이 행동 전에 _maintain을 실행하고 대결 선택·교환 마감 시각과 라운드 종료 시각을 준수하도록 수정
--  7) 진행 중 라운드 모둠전 늦은 참여(join_room·dev_add_bots) 시 이미 우승·완료된 모둠·빈 모둠을 피해서 배정
--  8) record_extra는 라운드가 playing 상태일 때만 허용
--  9) submit_answer 전체 NULL 입력 및 p_l * 1000 32비트 정수 오버플로 방어
-- 10) announce 메시지 길이 제한을 UI·오류 안내와 동일하게 1~80글자로 통일
-- 11) get_teacher_view 최근 기록(events)에 학생 이름(player_name)을 포함해 퇴장·강퇴 후에도 표시
-- (CREATE OR REPLACE 시 search_path 설정이 초기화되므로 모든 함수에 명시한다)

-- ---------------------------------------------------------------------------
-- 7) 모둠전 참여 시 모둠 배정 도우미
--    진행·멈춤 중인 라운드에서는 이미 우승했거나 전원 완료된 모둠·빈 모둠을 후순위로 미룬다.
-- ---------------------------------------------------------------------------
create or replace function public._pick_team_for_join(p_room_id uuid) returns uuid
language plpgsql set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
  v_team uuid;
begin
  select * into r from public.rooms where id = p_room_id;
  if not found or r.game_mode <> 'team' then return null; end if;

  if r.status in ('playing', 'paused') and r.current_round_id is not null then
    select * into g from public.game_rounds where id = r.current_round_id;
    select t.id into v_team
      from public.teams t
     where t.room_id = p_room_id
     order by
       -- 1순위: 이미 우승 확정된 모둠 제외
       case when g.winner_team_id is not null and t.id = g.winner_team_id then 1 else 0 end,
       -- 2순위: 현재 라운드 활성(비-away) 참여자가 전원 완료한 모둠 제외
       case when exists (
              select 1 from public.player_round_states s join public.players x on x.id = s.player_id
               where s.round_id = g.id and coalesce(s.team_id, x.team_id) = t.id
                 and x.status = 'active' and s.phase <> 'away' and not s.reclaimed)
             and not exists (
              select 1 from public.player_round_states s join public.players x on x.id = s.player_id
               where s.round_id = g.id and coalesce(s.team_id, x.team_id) = t.id
                 and x.status = 'active' and s.phase <> 'away' and not s.reclaimed and not s.mission_completed)
            then 1 else 0 end,
       -- 3순위: 모둠원 전원이 빠져 비어 버린 모둠은 진행 중인 모둠 다음으로
       case when (select count(*) from public.players x where x.team_id = t.id and x.status = 'active') = 0 then 1 else 0 end,
       -- 4순위: 진행 중인 모둠 중 인원이 가장 적은 모둠
       (select count(*) from public.players x where x.team_id = t.id and x.status = 'active'),
       t.sort_order
     limit 1;
    return v_team;
  end if;

  select t.id into v_team
    from public.teams t
   where t.room_id = p_room_id
   order by (select count(*) from public.players x where x.team_id = t.id and x.status = 'active'), t.sort_order
   limit 1;
  return v_team;
end $$;

-- ---------------------------------------------------------------------------
-- 1) + 2) 학생 화면: 종료된 라운드는 라운드 스냅샷·final_status 기준, away 제외 일관화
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
  v_use_snap boolean := false;
  v_mode text;
  v_settings jsonb;
  v_win_rule text;
begin
  p := public._my_player(p_room_id);
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is not null then
    select * into g from public.game_rounds where id = r.current_round_id;
    select * into st from public.player_round_states where round_id = g.id and player_id = p.id;
  end if;

  v_use_snap := g.id is not null and g.status = 'finished' and r.status = 'finished';
  -- legacy(기록 보존 이전) 종료 라운드는 get_results와 동일하게 개인 기록으로 처리한다
  v_mode := case when v_use_snap then coalesce(g.game_mode, 'individual') else r.game_mode end;
  v_settings := case when g.id is not null and r.status <> 'lobby' then r.settings || coalesce(g.settings, '{}'::jsonb) else r.settings end;
  v_rank := coalesce(r.settings->>'showRanking', v_settings->>'showRanking', 'all');
  v_win_rule := coalesce(v_settings->>'teamWinRule', 'all');

  if v_use_snap then
    if v_mode = 'team' and g.teams is not null and st.team_id is not null then
      select jsonb_build_object(
        'id', (t->>'id')::uuid, 'name', t->>'name', 'avatar', t->>'avatar', 'color', t->>'color',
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
          from public.player_round_states xs
          join public.players x on x.id = xs.player_id
          where xs.round_id = g.id and xs.team_id = st.team_id
            and coalesce(xs.final_status, x.status) = 'active'), '[]'::jsonb)
      ) into v_team
      from jsonb_array_elements(g.teams) t
      where (t->>'id')::uuid = st.team_id;
    end if;
  elsif p.team_id is not null then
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

  -- 진행 현황 (종료된 라운드는 스냅샷·final_status 기준, 진행 중 라운드는 현재 상태 기준)
  if g.id is not null then
    v_board := jsonb_build_object(
      'total', (select count(*) from public.player_round_states s join public.players x on x.id = s.player_id
                 where s.round_id = g.id
                   and (case when v_use_snap then coalesce(s.final_status, x.status) else x.status end) = 'active'
                   and s.phase <> 'away' and not s.reclaimed),
      'completed', (select count(*) from public.player_round_states s join public.players x on x.id = s.player_id
                     where s.round_id = g.id
                       and (case when v_use_snap then coalesce(s.final_status, x.status) else x.status end) = 'active'
                       and s.mission_completed),
      'winner_team_id', case when v_win_rule = 'all' then g.winner_team_id else null end,
      'teams', case
        when v_mode <> 'team' then null
        when v_use_snap and g.teams is null then '[]'::jsonb
        when v_use_snap then coalesce((
          select jsonb_agg(jsonb_build_object(
                   'id', (t->>'id')::uuid, 'name', t->>'name', 'avatar', t->>'avatar', 'color', t->>'color',
                   'members', (select count(*) from public.player_round_states s join public.players x on x.id = s.player_id
                                where s.round_id = g.id and s.team_id = (t->>'id')::uuid
                                  and coalesce(s.final_status, x.status) = 'active' and s.phase <> 'away' and not s.reclaimed),
                   'completed', (select count(*) from public.player_round_states s join public.players x on x.id = s.player_id
                                  where s.round_id = g.id and s.team_id = (t->>'id')::uuid
                                    and coalesce(s.final_status, x.status) = 'active' and s.mission_completed),
                   'last_done_at', (select max(s.completed_at) from public.player_round_states s join public.players x on x.id = s.player_id
                                     where s.round_id = g.id and s.team_id = (t->>'id')::uuid
                                       and coalesce(s.final_status, x.status) = 'active' and s.mission_completed)
                 ) order by coalesce((t->>'sort_order')::int, 0))
            from jsonb_array_elements(g.teams) t), '[]'::jsonb)
        else coalesce((
          select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color,
                   'members', (select count(*) from public.players x
                                 left join public.player_round_states s on s.player_id = x.id and s.round_id = g.id
                                where (case when r.status = 'lobby' then x.team_id else coalesce(s.team_id, x.team_id) end) = t.id
                                  and x.status = 'active'
                                  and coalesce(s.phase, 'idle') <> 'away' and not coalesce(s.reclaimed, false)),
                   'completed', (select count(*) from public.players x join public.player_round_states s on s.player_id = x.id and s.round_id = g.id
                                  where (case when r.status = 'lobby' then x.team_id else coalesce(s.team_id, x.team_id) end) = t.id
                                    and x.status = 'active'
                                    and s.mission_completed),
                   'last_done_at', (select max(s.completed_at) from public.players x join public.player_round_states s on s.player_id = x.id and s.round_id = g.id
                                     where (case when r.status = 'lobby' then x.team_id else coalesce(s.team_id, x.team_id) end) = t.id
                                       and x.status = 'active'
                                       and s.mission_completed)
                 ) order by t.sort_order) from public.teams t where t.room_id = r.id), '[]'::jsonb)
        end,
      'finishers', case when v_rank = 'none' then '[]'::jsonb else coalesce((
          select jsonb_agg(f) from (
            select jsonb_build_object('id', x.id, 'name', x.name, 'avatar', x.avatar, 'completed_at', s.completed_at, 'seq', s.completion_seq) as f
              from public.player_round_states s join public.players x on x.id = s.player_id
             where s.round_id = g.id and s.mission_completed
               and (case when v_use_snap then coalesce(s.final_status, x.status) else x.status end) = 'active'
             order by s.completed_at, s.completion_seq
             limit case when v_rank = 'top3' then 3 else 100 end) z), '[]'::jsonb) end
    );
  end if;

  return jsonb_build_object(
    'server_now', now(),
    'room', jsonb_build_object('id', r.id, 'code', r.room_code, 'name', r.room_name, 'mode', v_mode, 'status', r.status,
      'announcement', r.announcement->>'text',
      'settings', jsonb_build_object(
        'answerFormat', v_settings->'answerFormat', 'hintsEnabled', r.settings->'hintsEnabled', 'protectEnabled', r.settings->'protectEnabled',
        'supplyEnabled', r.settings->'supplyEnabled', 'showRanking', to_jsonb(v_rank), 'showMatchHints', r.settings->'showMatchHints',
        'soundLocked', r.settings->'soundLocked', 'rpsSeconds', r.settings->'rpsSeconds', 'exchangeSeconds', r.settings->'exchangeSeconds',
        'teamWinRule', to_jsonb(v_win_rule), 'step', v_settings->'step',
        'handSize', v_settings->'handSize', 'measure', v_settings->'measure', 'exchangeQuiz', v_settings->'exchangeQuiz')),
    'round', case when g.id is null then null else jsonb_build_object('id', g.id, 'no', g.round_no, 'status', g.status, 'started_at', g.started_at,
      'ends_at', g.ends_at, 'paused_at', g.paused_at, 'finished_at', g.finished_at, 'finish_reason', g.finish_reason) end,
    'me', jsonb_build_object('id', p.id, 'name', p.name, 'student_number', p.student_number, 'avatar', p.avatar,
      'team_id', case when v_use_snap then st.team_id else p.team_id end,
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
-- 1) + 2) 전자칠판 화면: 종료된 라운드는 스냅샷·final_status 기준, away 플래그 포함
-- ---------------------------------------------------------------------------
create or replace function public.get_display_view(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
  v_rank text;
  v_use_snap boolean := false;
  v_mode text;
  v_win_rule text;
begin
  r := public._teacher_room(p_room_id);
  select * into g from public.game_rounds where id = r.current_round_id;
  v_use_snap := g.id is not null and g.status = 'finished' and r.status = 'finished';
  v_rank := r.settings->>'showRanking';
  -- legacy(기록 보존 이전) 종료 라운드는 get_results와 동일하게 개인 기록으로 처리한다
  v_mode := case when v_use_snap then coalesce(g.game_mode, 'individual') else r.game_mode end;
  v_win_rule := case
    when g.id is not null and r.status <> 'lobby' then coalesce(g.settings->>'teamWinRule', r.settings->>'teamWinRule', 'all')
    else coalesce(r.settings->>'teamWinRule', 'all')
  end;

  return jsonb_build_object(
    'server_now', now(),
    'room', jsonb_build_object('id', r.id, 'code', r.room_code, 'name', r.room_name, 'mode', v_mode, 'status', r.status,
              'announcement', r.announcement->>'text',
              'handSize', case when g.id is not null and r.status <> 'lobby' then to_jsonb(public._hand_size(g.id)) else coalesce(r.settings->'handSize', '5'::jsonb) end,
              'showRanking', v_rank, 'teamWinRule', to_jsonb(v_win_rule)),
    'round', case when g.id is null then null else jsonb_build_object('id', g.id, 'no', g.round_no, 'status', g.status, 'started_at', g.started_at,
              'ends_at', g.ends_at, 'paused_at', g.paused_at, 'finished_at', g.finished_at,
              'winner_team_id', case when v_win_rule = 'all' then g.winner_team_id else null end) end,
    'teams', case
      when v_use_snap and (v_mode <> 'team' or g.teams is null) then '[]'::jsonb
      when v_use_snap then coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', (t->>'id')::uuid, 'name', t->>'name', 'avatar', t->>'avatar', 'color', t->>'color',
                 'members', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', p.id, 'name', p.name, 'avatar', p.avatar,
                            'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
                            'away', (s.phase = 'away' or s.reclaimed),
                            'matching', case when s.question_completed then (select count(*) from public.cards c where c.round_id = g.id and c.owner_player_id = p.id
                                           and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
                          order by p.join_seq)
                     from public.player_round_states s join public.players p on p.id = s.player_id
                    where s.round_id = g.id and s.team_id = (t->>'id')::uuid
                      and coalesce(s.final_status, p.status) = 'active'), '[]'::jsonb))
               order by coalesce((t->>'sort_order')::int, 0))
          from jsonb_array_elements(g.teams) t), '[]'::jsonb)
      else coalesce((
        select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color,
                 'members', coalesce((
                   select jsonb_agg(jsonb_build_object(
                            'id', p.id, 'name', p.name, 'avatar', p.avatar,
                            'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
                            'away', (coalesce(s.phase, '') = 'away' or coalesce(s.reclaimed, false)),
                            'matching', case when s.question_completed then (select count(*) from public.cards c where c.round_id = g.id and c.owner_player_id = p.id
                                           and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
                          order by p.join_seq)
                     from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
                    where (case when r.status = 'lobby' then p.team_id else coalesce(s.team_id, p.team_id) end) = t.id
                      and p.status = 'active'), '[]'::jsonb))
               order by t.sort_order)
          from public.teams t where t.room_id = r.id), '[]'::jsonb)
      end,
    'players', case
      when v_use_snap then coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', p.id, 'name', p.name, 'avatar', p.avatar,
                 'team_id', case when v_mode = 'team' then coalesce(s.team_id, p.team_id) end,
                 'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
                 'away', (s.phase = 'away' or s.reclaimed),
                 'matching', case when s.question_completed then (select count(*) from public.cards c where c.round_id = g.id and c.owner_player_id = p.id
                                and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
               order by p.join_seq)
          from public.player_round_states s join public.players p on p.id = s.player_id
         where s.round_id = g.id and coalesce(s.final_status, p.status) = 'active'), '[]'::jsonb)
      else coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', p.id, 'name', p.name, 'avatar', p.avatar, 'team_id', p.team_id,
                 'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
                 'away', (coalesce(s.phase, '') = 'away' or coalesce(s.reclaimed, false)),
                 'matching', case when s.question_completed then (select count(*) from public.cards c where c.round_id = g.id and c.owner_player_id = p.id
                                and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
               order by p.join_seq)
          from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
         where p.room_id = r.id and p.status = 'active'), '[]'::jsonb)
      end
  );
end $$;

-- ---------------------------------------------------------------------------
-- 2) 결과 조회: 종료 당시의 phase·reclaimed를 반환해 서버 승리 판정과 순위 기준 일치
-- ---------------------------------------------------------------------------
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
        'team_id', case when g.game_mode = 'team' then s.team_id end, 'status', coalesce(s.final_status, p.status), 'is_bot', p.is_bot,
        'question', jsonb_build_object('kind', q.question_type, 'a', q.operand_a_ml, 'b', q.operand_b_ml, 'a_format', q.a_format, 'b_format', q.b_format,
                       'text', q.question_text, 'answer_ml', q.answer_ml, 'level', q.level),
        'attempts', coalesce((select jsonb_agg(jsonb_build_object('answer', a.submitted_answer, 'l', a.submitted_l, 'ml', a.submitted_ml,
                       'correct', a.is_correct, 'at', a.submitted_at) order by a.submitted_at) from public.question_attempts a where a.question_id = q.id), '[]'::jsonb),
        'supply_questions', coalesce((select jsonb_agg(jsonb_build_object('text', o.question_text, 'wrong_answers', o.wrong_answers, 'wrong_picks', o.wrong_picks, 'status', o.status))
                       from public.supply_offers o where o.round_id = g.id and o.player_id = p.id), '[]'::jsonb),
        'state', jsonb_build_object('question_completed', s.question_completed, 'question_completed_at', s.question_completed_at,
                       'mission_completed', s.mission_completed, 'completed_at', s.completed_at, 'completion_seq', s.completion_seq,
                       'phase', s.phase, 'reclaimed', s.reclaimed,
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

-- ---------------------------------------------------------------------------
-- 11) 교사 대시보드: 최근 기록(events)에 퇴장·강퇴 학생 이름도 함께 내려줌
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
        select jsonb_build_object('id', e.id, 'type', e.event_type, 'player_id', e.player_id, 'player_name', ep.name, 'data', e.event_data, 'at', e.created_at) as z
          from public.game_events e
          left join public.players ep on ep.id = e.player_id
         where e.room_id = r.id and e.round_id is not distinct from g.id
         order by e.id desc limit 30) y), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------------
-- 3) 게임 중 승리 규칙 변경 정합성 보정 (update_room + resume_round)
-- ---------------------------------------------------------------------------
create or replace function public.update_room(p_room_id uuid, p_name text, p_mode text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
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
    update public.game_rounds
       set settings = settings || jsonb_build_object('teamWinRule', v_new->'teamWinRule', 'endOnFirstWin', v_new->'endOnFirstWin'),
           -- 비율 규칙으로 바꾸면 이전 '모두 완료' 규칙의 우승 모둠 표시를 비운다
           winner_team_id = case when coalesce(v_new->>'teamWinRule', 'all') = 'ratio' then null else winner_team_id end
     where id = r.current_round_id;
    -- 게임 중 보호 기능을 끄면 이미 걸린 보호도 푼다
    if not coalesce((v_new->>'protectEnabled')::boolean, true) then
      select coalesce(array_agg(distinct owner_player_id), '{}') into v_ids
        from public.cards where round_id = r.current_round_id and is_protected and owner_player_id is not null;
      update public.cards set is_protected = false where round_id = r.current_round_id and is_protected;
      perform public._bump_players(p_room_id, v_ids);
    end if;
    -- 모두 완료 규칙으로 바꾼 순간 이미 모두 끝난 모둠이 있을 수 있다
    perform public._check_team_wins(r.current_round_id);
    -- endOnFirstWin을 켠 시점에 이미 1등(우승 모둠 / 첫 완료자)이 확정되어 있으면 즉시 종료
    select * into g from public.game_rounds where id = r.current_round_id;
    if g.status = 'playing' and coalesce((v_new->>'endOnFirstWin')::boolean, false) then
      if (coalesce(g.game_mode, r.game_mode) = 'team' and coalesce(v_new->>'teamWinRule', 'all') = 'all' and g.winner_team_id is not null)
         or (coalesce(g.game_mode, r.game_mode) = 'individual' and g.first_finisher_id is not null) then
        perform public._finish_round(r.current_round_id, 'first_win');
      end if;
    end if;
  end if;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true, 'settings', v_new);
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
  update public.players set last_seen_at = least(now(), last_seen_at + v_delta)
   where room_id = p_room_id and status = 'active' and last_seen_at < now();
  update public.rooms set status = 'playing' where id = p_room_id;
  select coalesce(array_agg(player_id), '{}') into v_ids from public.player_round_states where round_id = g.id;
  perform public._log(p_room_id, g.id, null, 'resumed', jsonb_build_object('paused_seconds', extract(epoch from v_delta)));
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, v_ids);
  perform public._check_team_wins(g.id);
  -- 멈춘 동안 endOnFirstWin을 켰고 이미 1등이 확정되어 있었으면 재개 즉시 종료
  select * into g from public.game_rounds where id = g.id;
  if g.status = 'playing' and coalesce((coalesce(g.settings, r.settings)->>'endOnFirstWin')::boolean, false) then
    if (coalesce(g.game_mode, r.game_mode) = 'team' and coalesce(coalesce(g.settings, r.settings)->>'teamWinRule', 'all') = 'all' and g.winner_team_id is not null)
       or (coalesce(g.game_mode, r.game_mode) = 'individual' and g.first_finisher_id is not null) then
      perform public._finish_round(g.id, 'first_win');
      return jsonb_build_object('ok', true);
    end if;
  end if;
  perform public._check_victory_all(g.id);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 4) 교사 RPC 잠금 순서 통일 및 데드락·TOCTOU 방어
-- ---------------------------------------------------------------------------
create or replace function public.pause_round(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  perform public._maintain(p_room_id, true);
  select * into r from public.rooms where id = p_room_id;
  if r.status <> 'playing' then perform public._err('NOT_PLAYING'); end if;
  update public.game_rounds set status = 'paused', paused_at = now() where id = r.current_round_id;
  update public.rooms set status = 'paused' where id = p_room_id;
  perform public._log(p_room_id, r.current_round_id, null, 'paused', '{}');
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_room(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  delete from public.rooms where id = r.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.cleanup_expired_rooms() returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_rid uuid;
  v_n int := 0;
begin
  for v_rid in select id from public.rooms where expires_at < now() order by id loop
    if pg_try_advisory_xact_lock(hashtextextended(v_rid::text, 7)) then
      delete from public.rooms where id = v_rid and expires_at < now();
      if found then v_n := v_n + 1; end if;
    end if;
  end loop;
  delete from public.rate_limits where window_start < now() - interval '1 day';
  return v_n;
end $$;

create or replace function public.claim_room(p_code text, p_admin_key text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_code text := trim(coalesce(p_code, ''));
begin
  -- 기기마다, 그리고 참여 코드마다 (익명 사용자를 새로 만들어 우회하는 것 방지)
  if not public._rate_ok('claim:' || public._uid(), 10, interval '10 minutes')
     or not public._rate_ok('claimcode:' || v_code, 20, interval '10 minutes') then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED');
  end if;
  select * into r from public.rooms where room_code = v_code and expires_at > now();
  if not found then
    return jsonb_build_object('ok', false, 'code', 'BAD_ADMIN_KEY');
  end if;
  perform public._lock_room(r.id);
  select * into r from public.rooms where id = r.id and expires_at > now();
  if not found or r.admin_key_hash <> encode(extensions.digest(trim(coalesce(p_admin_key, '')), 'sha256'), 'hex') then
    return jsonb_build_object('ok', false, 'code', 'BAD_ADMIN_KEY');
  end if;
  update public.rooms set teacher_id = auth.uid() where id = r.id;
  perform public._bump_room(r.id);
  perform public._bump_activity(r.id);
  return jsonb_build_object('ok', true, 'room_id', r.id);
end $$;

create or replace function public.dev_set_offline(p_room_id uuid, p_player_id uuid, p_offline boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  if p_offline is null then perform public._err('BAD_REQUEST'); end if;
  perform public._lock_room(p_room_id);
  r := public._dev_room(p_room_id);
  perform public._room_player(p_room_id, p_player_id);
  update public.players set dev_offline = p_offline, last_seen_at = case when p_offline then last_seen_at else now() end
   where id = p_player_id and room_id = p_room_id and is_bot;
  perform public._bump_activity(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 5) hintsEnabled = false에서 교사 힌트 지급 시 자동 힌트까지 해금되지 않도록 수정
-- ---------------------------------------------------------------------------
create or replace function public.use_hint(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  v_enabled boolean;
  v_auto int;
  v_unlocked int;
begin
  select * into c from public._playing(p_room_id);
  v_enabled := coalesce(((c.r).settings->>'hintsEnabled')::boolean, true);
  if not v_enabled and (c.st).hint_granted = 0 then perform public._err('HINTS_OFF'); end if;
  v_auto := case
    when not v_enabled then 0
    when (c.st).wrong_attempts >= 4 then 3
    when (c.st).wrong_attempts >= 3 then 2
    when (c.st).wrong_attempts >= 2 then 1
    else 0 end;
  v_unlocked := least(3, greatest(v_auto, (c.st).hint_granted));
  if (c.st).hints_used >= v_unlocked then perform public._err('HINT_LOCKED'); end if;
  update public.player_round_states set hints_used = hints_used + 1 where id = (c.st).id;
  perform public._bump_players(p_room_id, array[(c.p).id]);
  return jsonb_build_object('hints_used', (c.st).hints_used + 1);
end $$;

-- ---------------------------------------------------------------------------
-- 9) submit_answer 전체 NULL 입력 및 int4 오버플로 방어
-- ---------------------------------------------------------------------------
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
    if p_l is null and p_ml is null then perform public._err('BAD_ANSWER'); end if;
    if p_ml is not null and (p_ml < 0 or p_ml > 999) then perform public._err('ML_OVERFLOW'); end if;
    if p_l is not null and (p_l < 0 or p_l > 99) then perform public._err('BAD_ANSWER'); end if;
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

-- ---------------------------------------------------------------------------
-- 8) record_extra: _playing() 공통 잠금·진행 상태·시간 만료 검증 후 기록
-- ---------------------------------------------------------------------------
create or replace function public.record_extra(p_room_id uuid, p_correct boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
begin
  select * into c from public._playing(p_room_id);
  perform public._rate_limit('extra:' || (c.p).id, 30, interval '1 minute');
  update public.player_round_states
     set extra_tried = extra_tried + 1,
         extra_solved = extra_solved + case when coalesce(p_correct, false) then 1 else 0 end
   where id = (c.st).id and mission_completed;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 10) announce: 길이 제한을 UI(maxLength=80)·오류 안내와 동일하게 1~80글자로 통일
-- ---------------------------------------------------------------------------
create or replace function public.announce(p_room_id uuid, p_text text, p_player_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_msg jsonb;
begin
  r := public._teacher_room(p_room_id);
  if char_length(trim(coalesce(p_text, ''))) not between 1 and 80 then perform public._err('BAD_MESSAGE'); end if;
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

-- ---------------------------------------------------------------------------
-- 7) join_room · dev_add_bots: 진행 중 늦은 참여 시 우승·완료 모둠 회피 배정
-- ---------------------------------------------------------------------------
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
  select * into r from public.rooms where id = r.id and expires_at > now();
  if not found then return jsonb_build_object('ok', false, 'code', 'ROOM_NOT_FOUND'); end if;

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

  -- 같은 이름·번호의 학생이 연결이 끊긴 상태라면 이 기기로 이어받기 (재접속 유예 시간 이후)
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

  v_team := public._pick_team_for_join(r.id);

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

create or replace function public.dev_add_bots(p_room_id uuid, p_count integer)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  i int;
  v_active int;
  v_base int;
  v_no int;
  v_pid uuid;
  v_team uuid;
  v_names text[] := array['하늘', '바다', '구름', '별님', '달님', '해님', '눈송이', '솔방울', '도토리', '단풍', '이슬', '무지개', '보리', '콩이', '밤톨'];
  v_avatars text[] := array['fox', 'rabbit', 'redpanda', 'duck', 'bear', 'squirrel', 'hedgehog', 'penguin', 'wolf', 'owl', 'deer', 'cat'];
begin
  perform public._lock_room(p_room_id);
  r := public._dev_room(p_room_id);
  if p_count is null or p_count not between 1 and 30 then perform public._err('BAD_COUNT'); end if;
  select count(*) into v_active from public.players where room_id = p_room_id and status = 'active';
  select coalesce(max(student_number), 0) into v_base from public.players where room_id = p_room_id and status = 'active';
  for i in 1..least(p_count, 40 - v_active) loop
    v_no := v_base + i;
    exit when v_no > 99;
    v_team := public._pick_team_for_join(p_room_id);
    insert into public.players (room_id, name, student_number, avatar, is_bot, team_id)
    values (p_room_id, '가상' || v_names[1 + (v_no - 1) % array_length(v_names, 1)], v_no,
            v_avatars[1 + (v_no - 1) % 12], true, v_team)
    returning id into v_pid;
    insert into public.player_signals (player_id, room_id) values (v_pid, p_room_id);
    if r.status in ('playing', 'paused') then perform public._late_join(r.current_round_id, v_pid); end if;
  end loop;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------
-- 6) dev_bot_step: 행동 전 _maintain 실행 + 선택·교환 마감 시각 및 라운드 종료 시각 검사
-- ---------------------------------------------------------------------------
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
  -- 행동 전에 만료된 라운드·대결·연결 끊김을 먼저 정리한다
  perform public._maintain(p_room_id, true);
  select * into r from public.rooms where id = p_room_id;
  select * into g from public.game_rounds where id = r.current_round_id;
  if g.id is null or g.status <> 'playing' or now() >= g.ends_at then
    return jsonb_build_object('ok', true, 'actions', 0);
  end if;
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
      update public.cards set location = 'supply', holder_ref = null
       where round_id = g.id and location = 'offer'
         and holder_ref in (select id from public.supply_offers where round_id = g.id and player_id = b.id);
      update public.supply_offers set status = 'cancelled'
       where round_id = g.id and player_id = b.id and status in ('question', 'choosing');
      update public.game_rounds set completion_counter = completion_counter + 1 where id = g.id;
      update public.player_round_states
         set mission_completed = true, completed_at = clock_timestamp(), phase = 'done', searching_since = null,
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
    -- 3) 대결 중 (마감 시각이 지난 대결에서는 행동하지 않음)
    if b.phase = 'in_match' then
      select * into m from public.matches where id = b.current_match_id;
      if m.id is null then continue; end if;
      if m.status = 'choosing' and (m.selection_deadline is null or m.selection_deadline >= now()) then
        insert into public.match_choices (match_id, player_id, round_number, choice)
        values (m.id, b.id, m.rps_round, (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)])
        on conflict do nothing;
        perform public._resolve_rps(m.id);
        v_actions := v_actions + 1;
      elsif m.status = 'exchange' and m.winner_id = b.id
            and (m.exchange_deadline is null or m.exchange_deadline >= now())
            and not (m.exchange_unlocked or m.exchange_quiz is null) then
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
      elsif m.status = 'exchange' and m.winner_id = b.id
            and (m.exchange_deadline is null or m.exchange_deadline >= now()) then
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
-- 권한 정리: 새 내부 함수 비공개 유지, 공개 RPC는 authenticated만 실행
-- ---------------------------------------------------------------------------
revoke all on function public._pick_team_for_join(uuid) from public, anon, authenticated;
grant execute on function public._pick_team_for_join(uuid) to service_role;
revoke all on function public.cleanup_expired_rooms() from public, anon, authenticated;
grant execute on function public.cleanup_expired_rooms() to service_role;

revoke all on function public.get_student_view(uuid) from public, anon;
revoke all on function public.get_display_view(uuid) from public, anon;
revoke all on function public.get_results(uuid, uuid) from public, anon;
revoke all on function public.get_teacher_view(uuid) from public, anon;
revoke all on function public.update_room(uuid, text, text, jsonb) from public, anon;
revoke all on function public.resume_round(uuid) from public, anon;
revoke all on function public.pause_round(uuid) from public, anon;
revoke all on function public.delete_room(uuid) from public, anon;
revoke all on function public.claim_room(text, text) from public, anon;
revoke all on function public.dev_set_offline(uuid, uuid, boolean) from public, anon;
revoke all on function public.use_hint(uuid) from public, anon;
revoke all on function public.submit_answer(uuid, integer, integer, integer) from public, anon;
revoke all on function public.record_extra(uuid, boolean) from public, anon;
revoke all on function public.announce(uuid, text, uuid) from public, anon;
revoke all on function public.join_room(text, text, integer, text) from public, anon;
revoke all on function public.dev_add_bots(uuid, integer) from public, anon;
revoke all on function public.dev_bot_step(uuid, numeric) from public, anon;

grant execute on function public.get_student_view(uuid) to authenticated;
grant execute on function public.get_display_view(uuid) to authenticated;
grant execute on function public.get_results(uuid, uuid) to authenticated;
grant execute on function public.get_teacher_view(uuid) to authenticated;
grant execute on function public.update_room(uuid, text, text, jsonb) to authenticated;
grant execute on function public.resume_round(uuid) to authenticated;
grant execute on function public.pause_round(uuid) to authenticated;
grant execute on function public.delete_room(uuid) to authenticated;
grant execute on function public.claim_room(text, text) to authenticated;
grant execute on function public.dev_set_offline(uuid, uuid, boolean) to authenticated;
grant execute on function public.use_hint(uuid) to authenticated;
grant execute on function public.submit_answer(uuid, integer, integer, integer) to authenticated;
grant execute on function public.record_extra(uuid, boolean) to authenticated;
grant execute on function public.announce(uuid, text, uuid) to authenticated;
grant execute on function public.join_room(text, text, integer, text) to authenticated;
grant execute on function public.dev_add_bots(uuid, integer) to authenticated;
grant execute on function public.dev_bot_step(uuid, numeric) to authenticated;
