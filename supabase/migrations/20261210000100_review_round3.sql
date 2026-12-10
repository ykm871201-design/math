-- 코드 리뷰(3차) 반영
--  1) 방 삭제·만료 정리 크래시: 손패 카드가 있는 방을 지우면 cards_check 위반 → 학생 FK를 CASCADE로
--  2) 실패한 요청도 횟수 제한에 남도록: 조회·인증 실패는 예외 대신 {ok:false, code} 로 돌려준다
--  3) 잠금 순서 통일: 방 잠금 → players 행 → player_signals (heartbeat·퇴장·강퇴)
--  4) 대결 마감 시각 서버 검증: tick 없이도 마감 뒤 선택·퀴즈·교환을 받지 않는다 (상태는 바꾸지 않고 거절)
--  5) 지난 라운드 결과 보존: 라운드별 게임 방식·모둠·학생 소속을 기록해 두고 결과는 그 기록으로 보여 준다
--  6) 일시정지 시간만큼 접속 기록도 옮겨 재개 직후 대량 회수를 막는다
--  7) 무음 기기 인계는 재접속 유예 시간이 지난 뒤에만
--  8) 연결 끊김 회수 때 열린 보급 상자 정리·승리 확인, 모둠 이동은 게임 중 금지, 가상 학생 번호 충돌 수정

------------------------------------------------------------------------------
-- 1) 방 삭제 크래시
------------------------------------------------------------------------------
-- players 가 game_rounds 보다 먼저 지워지면 손패 카드의 owner_player_id 가 NULL 이 되어
-- (location = 'hand') = (owner_player_id is not null) 검사에 걸린다.
-- 학생 행은 퇴장·강퇴 때도 지우지 않고 상태만 바꾸므로(소프트 삭제) CASCADE 가 안전하다.
alter table public.cards drop constraint cards_owner_player_id_fkey;
alter table public.cards
  add constraint cards_owner_player_id_fkey foreign key (owner_player_id) references public.players(id) on delete cascade;

create or replace function public.create_room(p_name text, p_mode text, p_settings jsonb, p_dev boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_uid uuid := public._uid();
  v_code text;
  v_key text;
  v_id uuid;
  i int;
begin
  perform public._rate_limit('create:' || v_uid, 20, interval '1 hour');
  if p_mode not in ('team', 'individual') then perform public._err('BAD_MODE'); end if;
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 40 then perform public._err('BAD_NAME'); end if;
  -- 오래된 방 정리 (기본 보관 기간 14일). 정리에 실패해도 새 방 만들기는 막지 않는다.
  begin
    set constraints all immediate;
    delete from public.rooms where id in (select id from public.rooms where expires_at < now() limit 20);
    set constraints all deferred;
  exception when others then
    raise warning 'expired room cleanup failed: %', sqlerrm;
  end;
  for i in 1..50 loop
    v_code := lpad(public._rand_int(0, 999999)::text, 6, '0');
    exit when not exists (select 1 from public.rooms where room_code = v_code);
  end loop;
  v_key := encode(extensions.gen_random_bytes(9), 'hex');
  insert into public.rooms (room_code, room_name, teacher_id, admin_key_hash, game_mode, settings, dev_mode)
  values (v_code, trim(p_name), v_uid, encode(extensions.digest(v_key, 'sha256'), 'hex'), p_mode,
          public._sanitize_settings(p_settings), coalesce(p_dev, false))
  returning id into v_id;
  insert into public.room_signals (room_id) values (v_id);
  insert into public.room_activity (room_id) values (v_id);
  return jsonb_build_object('room_id', v_id, 'room_code', v_code, 'admin_key', v_key);
end $$;

------------------------------------------------------------------------------
-- 2) 횟수 제한이 실패 요청에도 남도록
------------------------------------------------------------------------------
-- _rate_limit 은 넘치면 예외를 던지므로 같은 트랜잭션의 횟수 기록까지 롤백된다.
-- 실패가 잦은 조회·인증은 예외 없이 {ok:false} 로 끝내 기록이 커밋되게 한다.
create or replace function public._rate_ok(p_key text, p_max int, p_window interval)
returns boolean language plpgsql set search_path = public, extensions as $$
declare v_hits int;
begin
  insert into public.rate_limits as r (key, window_start, hits) values (p_key, now(), 1)
  on conflict (key) do update
    set hits = case when r.window_start < now() - p_window then 1 else r.hits + 1 end,
        window_start = case when r.window_start < now() - p_window then now() else r.window_start end
  returning hits into v_hits;
  return v_hits <= p_max;
end $$;

create or replace function public.peek_room(p_code text)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  if not public._rate_ok('peek:' || public._uid(), 30, interval '1 minute') then
    return jsonb_build_object('ok', false, 'code', 'RATE_LIMITED');
  end if;
  select * into r from public.rooms where room_code = trim(p_code) and expires_at > now();
  if not found then return jsonb_build_object('ok', false, 'code', 'ROOM_NOT_FOUND'); end if;
  return jsonb_build_object(
    'ok', true,
    'room_id', r.id, 'room_name', r.room_name, 'game_mode', r.game_mode, 'status', r.status,
    'player_count', (select count(*) from public.players where room_id = r.id and status = 'active' and not is_bot),
    'max_players', (r.settings->>'maxPlayers')::int,
    'my_player', (select jsonb_build_object('id', p.id, 'name', p.name, 'student_number', p.student_number, 'avatar', p.avatar)
                    from public.players p where p.room_id = r.id and p.auth_user_id = auth.uid() and p.status = 'active')
  );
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
  select * into r from public.rooms where room_code = v_code;
  if not found or r.admin_key_hash <> encode(extensions.digest(trim(coalesce(p_admin_key, '')), 'sha256'), 'hex') then
    return jsonb_build_object('ok', false, 'code', 'BAD_ADMIN_KEY');
  end if;
  update public.rooms set teacher_id = auth.uid() where id = r.id;
  return jsonb_build_object('ok', true, 'room_id', r.id);
end $$;

------------------------------------------------------------------------------
-- 7) + 2) join_room: 없는 방은 {ok:false}, 무음 인계는 재접속 유예 시간 뒤에만
------------------------------------------------------------------------------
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
    return jsonb_build_object('ok', true, 'player_id', p.id, 'room_id', r.id, 'rejoined', true);
  end if;

  -- 같은 이름·번호의 학생이 연결이 끊긴 상태라면 이 기기로 이어받기 (다른 기기에서 재접속).
  -- 다른 친구가 이름만 적고 가로채지 못하도록, 재접속 유예 시간(기본 90초)이 지나야 허용한다.
  select * into p from public.players
   where room_id = r.id and status = 'active' and lower(name) = lower(v_name)
     and coalesce(student_number, 0) = coalesce(p_number, 0);
  if found then
    if p.is_bot then perform public._err('NAME_TAKEN'); end if;
    v_grace := greatest(30, coalesce((r.settings->>'reconnectGraceSec')::int, 90));
    if p.last_seen_at > now() - make_interval(secs => 20) then perform public._err('NAME_TAKEN'); end if;
    if p.last_seen_at > now() - make_interval(secs => v_grace) then perform public._err('TAKEOVER_WAIT'); end if;
    update public.players set auth_user_id = v_uid, last_seen_at = now(), avatar = p_avatar where id = p.id;
    perform public._log(r.id, r.current_round_id, p.id, 'device_takeover', '{}');
    perform public._bump_room(r.id);
    return jsonb_build_object('ok', true, 'player_id', p.id, 'room_id', r.id, 'rejoined', true);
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
  return jsonb_build_object('ok', true, 'player_id', p.id, 'room_id', r.id, 'rejoined', false);
exception when unique_violation then
  perform public._err('NAME_TAKEN');
  return null;
end $$;

------------------------------------------------------------------------------
-- 5) 라운드별 기록 보존
------------------------------------------------------------------------------
alter table public.game_rounds add column if not exists game_mode text check (game_mode in ('team', 'individual'));
alter table public.game_rounds add column if not exists teams jsonb;
alter table public.player_round_states add column if not exists team_id uuid;
-- 모둠을 다시 짜면(set_teams) 이전 모둠 행이 지워진다. 승리 모둠 기록은 라운드에 남긴 모둠 정보(teams)를 가리킨다.
alter table public.game_rounds drop constraint if exists game_rounds_winner_team_id_fkey;
-- 이 변경 전에 진행한 라운드는 game_mode 가 NULL: 당시 모둠 정보를 알 수 없으므로 추측해서 채우지 않는다.

-- 라운드를 만들 때 그 순간의 게임 방식과 모둠 목록을 기록한다
create or replace function public._snapshot_round()
returns trigger language plpgsql set search_path = public, extensions as $$
begin
  if new.game_mode is null then
    select game_mode into new.game_mode from public.rooms where id = new.room_id;
  end if;
  if new.teams is null then
    new.teams := case when new.game_mode = 'team' then
      coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color, 'sort_order', t.sort_order)
                                 order by t.sort_order)
                  from public.teams t where t.room_id = new.room_id), '[]'::jsonb)
      else '[]'::jsonb end;
  end if;
  return new;
end $$;

-- 학생이 라운드에 들어갈 때(시작·늦은 참여) 소속 모둠을 기록한다
create or replace function public._snapshot_player_round()
returns trigger language plpgsql set search_path = public, extensions as $$
declare v_mode text;
begin
  if new.team_id is null then
    select game_mode into v_mode from public.game_rounds where id = new.round_id;
    if v_mode = 'team' then
      select team_id into new.team_id from public.players where id = new.player_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists game_rounds_snapshot on public.game_rounds;
create trigger game_rounds_snapshot before insert on public.game_rounds
  for each row execute function public._snapshot_round();
drop trigger if exists player_round_states_snapshot on public.player_round_states;
create trigger player_round_states_snapshot before insert on public.player_round_states
  for each row execute function public._snapshot_player_round();

-- 결과는 라운드에 기록한 방식·모둠·소속으로만 보여 준다 (현재 방·모둠·학생 값으로 다시 계산하지 않는다)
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
        'team_id', case when g.game_mode = 'team' then s.team_id end, 'status', p.status, 'is_bot', p.is_bot,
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

-- 모둠 이동은 게임 중에는 막는다 (라운드에 기록한 소속과 승리 판정이 어긋나지 않게)
create or replace function public.move_player(p_room_id uuid, p_player_id uuid, p_team_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._err('IN_PROGRESS'); end if;
  perform public._room_player(p_room_id, p_player_id);
  if p_team_id is not null and not exists (select 1 from public.teams where id = p_team_id and room_id = p_room_id) then
    perform public._err('BAD_TEAMS');
  end if;
  update public.players set team_id = p_team_id where id = p_player_id and room_id = p_room_id;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

------------------------------------------------------------------------------
-- 3) 잠금 순서: 방 잠금 → players 행
------------------------------------------------------------------------------
-- 회수당한 학생 복귀 처리. 호출하는 쪽이 방 잠금을 쥐고 있어야 한다.
create or replace function public._return_player(p_room_id uuid, p_player_id uuid)
returns boolean language plpgsql set search_path = public, extensions as $$
declare
  r public.rooms;
  st public.player_round_states;
begin
  select * into r from public.rooms where id = p_room_id;
  if r.current_round_id is null or r.status <> 'playing' then return false; end if;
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

-- 하트비트: 평소에는 방 잠금 없이 접속 시각만 갱신(정비는 try-lock)한다.
-- 카드를 회수당한 학생은 players 행을 건드리기 전에 방 잠금부터 잡는다.
-- (예전 순서: players 행 → 방 잠금. 학생 행동 RPC 는 방 잠금 → players 행 이라 서로 기다리며 교착될 수 있었다)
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

-- 학생 행동 공통 진입: 회수당했다가 돌아온 학생이 하트비트보다 먼저 행동하면 그 자리에서 복귀시킨다.
create or replace function public._playing(p_room_id uuid, out p public.players, out g public.game_rounds, out st public.player_round_states, out r public.rooms)
language plpgsql set search_path = public, extensions as $$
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
  if st.reclaimed then
    perform public._return_player(p_room_id, p.id);
    select * into st from public.player_round_states where id = st.id;
  end if;
  if st.phase = 'away' then perform public._err('RECONNECTING'); end if;
end $$;

-- 모둠 승리(모두 완료 규칙) 확인: 마지막 미완료 모둠원이 나가거나 회수되어도 판정되도록
create or replace function public._check_team_wins(p_round_id uuid)
returns void language plpgsql set search_path = public, extensions as $$
declare
  g public.game_rounds;
  v_team uuid;
begin
  select * into g from public.game_rounds where id = p_round_id;
  if g.status <> 'playing' or g.winner_team_id is not null or g.game_mode is distinct from 'team'
     or coalesce(g.settings->>'teamWinRule', 'all') <> 'all' then
    return;
  end if;
  select s.team_id into v_team
    from public.player_round_states s join public.players p on p.id = s.player_id
   where s.round_id = p_round_id and s.team_id is not null and p.status = 'active' and s.phase <> 'away'
   group by s.team_id
  having bool_and(s.mission_completed)
   order by max(s.completed_at)
   limit 1;
  if v_team is null then return; end if;
  update public.game_rounds set winner_team_id = v_team where id = p_round_id;
  perform public._log(g.room_id, p_round_id, null, 'team_win', jsonb_build_object('team_id', v_team));
  if (g.settings->>'endOnFirstWin')::boolean then
    perform public._finish_round(p_round_id, 'first_win');
  end if;
end $$;

-- 퇴장: 방 잠금 → players 행 → (대결 정리, player_signals)
create or replace function public.leave_room(p_room_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  p public.players;
  r public.rooms;
  m public.matches;
begin
  perform public._lock_room(p_room_id);
  p := public._my_player(p_room_id);
  update public.players set status = 'left' where id = p.id;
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
begin
  perform public._lock_room(p_room_id);
  r := public._teacher_room(p_room_id);
  perform public._room_player(p_room_id, p_player_id);
  update public.players set status = 'kicked' where id = p_player_id;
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
  perform public._log(p_room_id, r.current_round_id, p_player_id, 'kicked', '{}');
  perform public._bump_room(p_room_id);
  perform public._bump_players(p_room_id, array[p_player_id]);
  if r.current_round_id is not null then
    perform public._check_team_wins(r.current_round_id);
    perform public._check_victory_all(r.current_round_id);
  end if;
  return jsonb_build_object('ok', true);
end $$;

------------------------------------------------------------------------------
-- 4) 대결 마감 시각 서버 검증
------------------------------------------------------------------------------
-- 마감이 지난 입력은 상태를 바꾸지 않고 {ok:false} 로 거절한다. (예외로 롤백시키지 않고,
-- 시간 초과 처리 자체는 tick/하트비트의 정비가 규칙대로 한다)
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
  perform public._resolve_rps(m.id);
  perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.answer_exchange_quiz(p_room_id uuid, p_match_id uuid, p_answer integer)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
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
  -- 마감 뒤에 정답을 내서 교환 시간을 다시 늘리는 우회를 막는다
  if m.exchange_deadline is not null and now() > m.exchange_deadline then
    return jsonb_build_object('ok', false, 'correct', false, 'code', 'EXCHANGE_CLOSED');
  end if;
  if m.exchange_unlocked then return jsonb_build_object('ok', true, 'correct', true, 'already', true); end if;
  if m.exchange_quiz is null or (m.exchange_quiz->>'value') is null then
    -- 문제가 붙지 않은 대결(이전 버전에서 시작 등): 막히지 않도록 바로 연다
    update public.matches set exchange_unlocked = true where id = m.id;
    perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
    return jsonb_build_object('ok', true, 'correct', true, 'already', true);
  end if;
  if p_answer <> (m.exchange_quiz->>'value')::int then
    update public.matches set exchange_quiz_wrong = exchange_quiz_wrong + 1 where id = m.id;
    perform public._log(p_room_id, (c.g).id, (c.p).id, 'exchange_quiz_wrong', jsonb_build_object('match_id', m.id, 'answer', p_answer));
    perform public._bump_players(p_room_id, array[(c.p).id]);
    return jsonb_build_object('ok', true, 'correct', false);
  end if;
  update public.matches
     set exchange_unlocked = true,
         exchange_deadline = now() + make_interval(secs => ((c.r).settings->>'exchangeSeconds')::int)
   where id = m.id;
  perform public._log(p_room_id, (c.g).id, (c.p).id, 'exchange_quiz_solved', jsonb_build_object('match_id', m.id, 'wrong', m.exchange_quiz_wrong));
  perform public._bump_players(p_room_id, array[m.player_a_id, m.player_b_id]);
  return jsonb_build_object('ok', true, 'correct', true);
end $$;

create or replace function public.exchange_cards(p_room_id uuid, p_match_id uuid, p_take_card uuid, p_give_card uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  m public.matches;
  ct public.cards;
  cg public.cards;
  v_loser uuid;
begin
  select * into c from public._playing(p_room_id);
  -- 같은 요청을 다시 보낸 경우만 성공으로 본다 (다른 대결·다른 학생의 요청 번호는 해당 없음)
  if p_request_id is not null and exists (select 1 from public.exchanges
                                          where request_id = p_request_id and match_id = p_match_id and player_a_id = (c.p).id) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;
  select * into m from public.matches where id = p_match_id and round_id = (c.g).id for update;
  if not found then perform public._err('NOT_YOUR_MATCH'); end if;
  if m.status <> 'exchange' then perform public._err('EXCHANGE_CLOSED'); end if;
  if m.winner_id is distinct from (c.p).id then perform public._err('NOT_WINNER'); end if;
  if m.exchange_deadline is not null and now() > m.exchange_deadline then
    return jsonb_build_object('ok', false, 'code', 'EXCHANGE_CLOSED');
  end if;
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

------------------------------------------------------------------------------
-- 6) 재개할 때 접속 기록도 정지 시간만큼 옮긴다
------------------------------------------------------------------------------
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
  return jsonb_build_object('ok', true);
end $$;

------------------------------------------------------------------------------
-- 8) 정비: 회수 때 열린 보급 상자 정리, 회수 뒤 승리·종료 확인
------------------------------------------------------------------------------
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

------------------------------------------------------------------------------
-- 가상 학생: 퇴장 뒤 다시 추가해도 번호·이름이 겹치지 않게, 모둠전이면 모둠에 넣는다
------------------------------------------------------------------------------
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
    v_team := null;
    if r.game_mode = 'team' then
      select t.id into v_team from public.teams t where t.room_id = p_room_id
       order by (select count(*) from public.players x where x.team_id = t.id and x.status = 'active'), t.sort_order limit 1;
    end if;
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

-- 만료된 횟수 제한 기록 정리용
create index if not exists rate_limits_window_idx on public.rate_limits (window_start);

------------------------------------------------------------------------------
-- 권한: 내부 함수(_)는 클라이언트가 부를 수 없다. 공개 RPC 는 로그인한 사용자만.
------------------------------------------------------------------------------
revoke all on function public._rate_ok(text, int, interval) from public, anon, authenticated;
revoke all on function public._snapshot_round() from public, anon, authenticated;
revoke all on function public._snapshot_player_round() from public, anon, authenticated;
revoke all on function public._return_player(uuid, uuid) from public, anon, authenticated;
revoke all on function public._check_team_wins(uuid) from public, anon, authenticated;
revoke all on function public._playing(uuid) from public, anon, authenticated;
revoke all on function public._maintain(uuid, boolean) from public, anon, authenticated;
grant execute on function public._rate_ok(text, int, interval) to service_role;
grant execute on function public._snapshot_round() to service_role;
grant execute on function public._snapshot_player_round() to service_role;
grant execute on function public._return_player(uuid, uuid) to service_role;
grant execute on function public._check_team_wins(uuid) to service_role;

revoke all on function public.create_room(text, text, jsonb, boolean) from public, anon;
revoke all on function public.peek_room(text) from public, anon;
revoke all on function public.claim_room(text, text) from public, anon;
revoke all on function public.join_room(text, text, integer, text) from public, anon;
revoke all on function public.get_results(uuid, uuid) from public, anon;
revoke all on function public.move_player(uuid, uuid, uuid) from public, anon;
revoke all on function public.heartbeat(uuid) from public, anon;
revoke all on function public.leave_room(uuid) from public, anon;
revoke all on function public.kick_player(uuid, uuid) from public, anon;
revoke all on function public.submit_choice(uuid, uuid, integer, text) from public, anon;
revoke all on function public.answer_exchange_quiz(uuid, uuid, integer) from public, anon;
revoke all on function public.exchange_cards(uuid, uuid, uuid, uuid, uuid) from public, anon;
revoke all on function public.resume_round(uuid) from public, anon;
revoke all on function public.dev_add_bots(uuid, integer) from public, anon;
grant execute on function public.create_room(text, text, jsonb, boolean) to authenticated;
grant execute on function public.peek_room(text) to authenticated;
grant execute on function public.claim_room(text, text) to authenticated;
grant execute on function public.join_room(text, text, integer, text) to authenticated;
grant execute on function public.get_results(uuid, uuid) to authenticated;
grant execute on function public.move_player(uuid, uuid, uuid) to authenticated;
grant execute on function public.heartbeat(uuid) to authenticated;
grant execute on function public.leave_room(uuid) to authenticated;
grant execute on function public.kick_player(uuid, uuid) to authenticated;
grant execute on function public.submit_choice(uuid, uuid, integer, text) to authenticated;
grant execute on function public.answer_exchange_quiz(uuid, uuid, integer) to authenticated;
grant execute on function public.exchange_cards(uuid, uuid, uuid, uuid, uuid) to authenticated;
grant execute on function public.resume_round(uuid) to authenticated;
grant execute on function public.dev_add_bots(uuid, integer) to authenticated;
