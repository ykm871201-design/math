-- 실시간 동기화 지연 진단. 기존 게임 상태, 신호 버전, 카드 거래는 건드리지 않는다.
-- 기록은 방이 삭제될 때 함께 삭제한다. 입력값, 응답 본문, 이름, 인증 정보는 저장하지 않는다.
create table if not exists public.sync_delays (
  room_id uuid not null references public.rooms(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  operation text not null,
  issue text not null,
  ms integer not null,
  at timestamptz not null
);
create index if not exists sync_delays_room_time_idx on public.sync_delays(room_id, at desc);
create index if not exists sync_delays_player_idx on public.sync_delays(player_id);
alter table public.sync_delays enable row level security;
revoke all on public.sync_delays from public, anon, authenticated;

create or replace function public.report_sync_delay(
  p_room_id uuid, p_operation text, p_issue text, p_ms integer, p_age_ms integer
) returns boolean language plpgsql security definer set search_path = public, extensions as $$
declare p public.players;
begin
  p := public._my_player(p_room_id);
  if p_ms is null or p_ms not between 0 and 120000 or p_age_ms is null or p_age_ms not between 0 and 300000
     or p_issue is null or p_issue not in ('NETWORK','REQUEST_TIMEOUT','SERVER_TIMEOUT','SLOW')
     or p_operation is null or p_operation not in (
       'get_student_view','heartbeat','submit_answer','use_hint','request_match','cancel_search','submit_choice',
       'answer_exchange_quiz','skip_exchange','exchange_cards','set_protect','claim_mission','open_supply',
       'answer_supply','pick_supply','close_supply','dismiss_message','send_cheer','record_extra'
     ) then return false; end if;
  if not public._rate_ok('sync:' || p.id, 1, interval '30 seconds') then return false; end if;
  insert into public.sync_delays(room_id, player_id, operation, issue, ms, at)
    values (p_room_id, p.id, p_operation, p_issue, p_ms, now() - p_age_ms * interval '1 millisecond');
  return true;
end $$;
revoke all on function public.report_sync_delay(uuid,text,text,integer,integer) from public, anon;
grant execute on function public.report_sync_delay(uuid,text,text,integer,integer) to authenticated;

-- 학생 하트비트와 별도 tick이 정비를 담당한다. 조회는 방 잠금 없이 한 스냅샷만 읽는다.
create or replace function public.get_teacher_view(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
begin
  r := public._teacher_room(p_room_id);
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
    'sync_delays', coalesce((select jsonb_agg(d order by d.at desc) from (
      select player_id, operation, issue, ms, at from public.sync_delays
       where room_id = r.id order by at desc limit 60) d), '[]'::jsonb),
    'events', coalesce((select jsonb_agg(z order by (z->>'id')::bigint desc) from (
        select jsonb_build_object('id', e.id, 'type', e.event_type, 'player_id', e.player_id, 'player_name', ep.name, 'data', e.event_data, 'at', e.created_at) as z
          from public.game_events e
          left join public.players ep on ep.id = e.player_id
         where e.room_id = r.id and e.round_id is not distinct from g.id
         order by e.id desc limit 30) y), '[]'::jsonb)
  );
end $$;

-- _try_pair 성공 시 두 학생에게 이미 신호가 전송된다.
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
  if v_match is null then
    perform public._bump_players(p_room_id, array[(c.p).id]);
    return jsonb_build_object('status', 'searching');
  end if;
  return jsonb_build_object('status', 'matched', 'match_id', v_match);
end $$;

-- 아직 상대를 기다리는 첫 선택만 직접 알린다. 무승부/승패는 _resolve_rps에서 알린다.
create or replace function public.submit_choice(p_room_id uuid, p_match_id uuid, p_rps_round integer, p_choice text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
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
  if m.selection_deadline is not null and now() > m.selection_deadline then
    return jsonb_build_object('ok', false, 'code', 'STALE', 'expired', true);
  end if;
  insert into public.match_choices (match_id, player_id, round_number, choice)
  values (m.id, (c.p).id, m.rps_round, p_choice)
  on conflict (match_id, player_id, round_number) do nothing;
  if found then
    perform public._resolve_rps(m.id);
    if exists (select 1 from public.matches x where x.id = m.id and x.status = 'choosing' and x.rps_round = m.rps_round) then
      perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
    end if;
  end if;
  return jsonb_build_object('ok', true);
end $$;
