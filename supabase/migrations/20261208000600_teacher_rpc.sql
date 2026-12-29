-- =============================================================================
-- 교사용 RPC: 게임방 생성·관리, 라운드 시작(덱 검증), 제어, 대시보드, 결과
-- 교사 권한은 rooms.teacher_id = auth.uid() 로 확인한다. 참여 코드로는 교사 권한을 얻을 수 없다.
-- =============================================================================

create or replace function public.create_room(p_name text, p_mode text, p_settings jsonb, p_dev boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
  -- 오래된 방 정리 (기본 보관 기간 14일)
  delete from public.rooms where id in (select id from public.rooms where expires_at < now() limit 20);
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

-- 다른 기기(교사용 PC 교체 등)에서 관리 키로 게임방 관리 권한 가져오기
create or replace function public.claim_room(p_code text, p_admin_key text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  perform public._rate_limit('claim:' || public._uid(), 10, interval '10 minutes');
  select * into r from public.rooms where room_code = trim(p_code);
  if not found or r.admin_key_hash <> encode(extensions.digest(trim(coalesce(p_admin_key, '')), 'sha256'), 'hex') then
    perform public._err('BAD_ADMIN_KEY');
  end if;
  update public.rooms set teacher_id = auth.uid() where id = r.id;
  return jsonb_build_object('room_id', r.id);
end $$;

create or replace function public.list_my_rooms() returns jsonb
language sql security definer set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'code', r.room_code, 'name', r.room_name, 'mode', r.game_mode,
           'status', r.status, 'created_at', r.created_at, 'expires_at', r.expires_at,
           'players', (select count(*) from public.players p where p.room_id = r.id and p.status = 'active'))
         order by r.created_at desc), '[]'::jsonb)
    from public.rooms r where r.teacher_id = auth.uid();
$$;

-- 설정 변경. 진행 중에는 시간·인원 관련 값 대신 켜고 끄는 항목만 바뀐다.
create or replace function public.update_room(p_room_id uuid, p_name text, p_mode text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_new jsonb;
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  v_new := public._sanitize_settings(r.settings || coalesce(p_settings, '{}'::jsonb));
  if r.status in ('playing', 'paused') then
    -- 진행 중 변경 불가 항목은 유지
    v_new := v_new || jsonb_build_object(
      'timeLimitSec', r.settings->'timeLimitSec', 'difficulty', r.settings->'difficulty', 'step', r.settings->'step',
      'answerFormat', r.settings->'answerFormat', 'teamSize', r.settings->'teamSize');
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

-- 모둠 편성 저장: [{ "name", "avatar", "color", "player_ids": [] }]
create or replace function public.set_teams(p_room_id uuid, p_teams jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  t jsonb;
  v_tid uuid;
  i int := 0;
  v_ids uuid[];
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._err('IN_PROGRESS'); end if;
  if jsonb_typeof(p_teams) <> 'array' or jsonb_array_length(p_teams) > 12 then perform public._err('BAD_TEAMS'); end if;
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

create or replace function public.move_player(p_room_id uuid, p_player_id uuid, p_team_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if p_team_id is not null and not exists (select 1 from public.teams where id = p_team_id and room_id = p_room_id) then
    perform public._err('BAD_TEAMS');
  end if;
  update public.players set team_id = p_team_id where id = p_player_id and room_id = p_room_id;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- 라운드 시작.
-- payload: { "players": [ { "player_id", "question": {kind,a,b,aFormat,bFormat,level}, "hand": [{value,format},{value,format}] } ],
--            "reserve": [ {value,format} ] }
-- 교사 화면의 카드 배부 엔진(TS)이 만든 덱을 서버가 규칙에 맞는지 모두 검증한 뒤 저장한다.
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
  v_targets int[] := '{}';
  v_hand_vals int[] := '{}';
  v_reserve_vals int[] := '{}';
  v_qid uuid;
  v_active uuid[];
  v_payload_ids uuid[];
  v_team_fill uuid;
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._err('IN_PROGRESS'); end if;
  v_step := (r.settings->>'step')::int;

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
    if v_kind not in ('add', 'sub') or v_a is null or v_b is null or v_a <= 0 or v_b <= 0
       or v_a % v_step <> 0 or v_b % v_step <> 0
       or coalesce(e->'question'->>'aFormat', 'lml') not in ('lml', 'ml')
       or coalesce(e->'question'->>'bFormat', 'lml') not in ('lml', 'ml') then
      perform public._err('BAD_DECK');
    end if;
    v_ans := case when v_kind = 'add' then v_a + v_b else v_a - v_b end;
    if v_ans < 1000 or v_ans > 9900 then perform public._err('BAD_DECK'); end if;
    v_targets := v_targets || array[v_ans, v_ans];
    if jsonb_array_length(e->'hand') <> 2 then perform public._err('BAD_DECK'); end if;
    if ((e->'hand'->0->>'value')::int = v_ans and (e->'hand'->1->>'value')::int = v_ans) and v_n > 1 then
      perform public._err('BAD_DECK'); -- 처음부터 완성된 학생
    end if;
    for c in select * from jsonb_array_elements(e->'hand') loop
      if (c->>'value')::int is null or (c->>'value')::int <= 0 or (c->>'value')::int > 9990 or c->>'format' not in ('lml', 'ml') then
        perform public._err('BAD_DECK');
      end if;
      v_hand_vals := v_hand_vals || (c->>'value')::int;
    end loop;
  end loop;
  for c in select * from jsonb_array_elements(coalesce(p_payload->'reserve', '[]'::jsonb)) loop
    if (c->>'value')::int is null or (c->>'value')::int <= 0 or (c->>'value')::int > 9990 or c->>'format' not in ('lml', 'ml') then
      perform public._err('BAD_DECK');
    end if;
    v_reserve_vals := v_reserve_vals || (c->>'value')::int;
  end loop;
  if jsonb_array_length(coalesce(p_payload->'reserve', '[]'::jsonb)) > v_n * 3 + 40 then perform public._err('BAD_DECK'); end if;

  -- 검증 2: 손패 전체 = 목표 들이 × 2 (덱 전체가 누군가에게 필요한 카드) / 1명일 때는 예비 카드에 목표 2장
  if v_n > 1 then
    if (select array_agg(x order by x) from unnest(v_hand_vals) x) <> (select array_agg(x order by x) from unnest(v_targets) x) then
      perform public._err('BAD_DECK');
    end if;
    -- 예비 카드: 목표마다 인원 수 이상
    if exists (
      select 1 from (select t, count(*) / 2 as n from unnest(v_targets) t group by t) need
       where (select count(*) from unnest(v_reserve_vals) rv where rv = need.t) < need.n) then
      perform public._err('BAD_DECK');
    end if;
  else
    if (select count(*) from unnest(v_reserve_vals) rv where rv = v_targets[1]) < 2 then perform public._err('BAD_DECK'); end if;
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
    insert into public.player_round_states (round_id, player_id, target_ml) values (v_round, v_pid, v_ans);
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

create or replace function public.pause_round(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  perform public._maintain(p_room_id, true);
  select * into r from public.rooms where id = p_room_id;
  if r.status <> 'playing' then perform public._err('NOT_PLAYING'); end if;
  update public.game_rounds set status = 'paused', paused_at = now() where id = r.current_round_id;
  update public.rooms set status = 'paused' where id = p_room_id;
  perform public._log(p_room_id, r.current_round_id, null, 'paused', '{}');
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- 재개: 일시정지된 시간만큼 게임 종료 시각과 가위바위보·교환 제한 시간을 모두 늦춘다.
create or replace function public.resume_round(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
  v_delta interval;
  v_ids uuid[];
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if r.status <> 'paused' then perform public._err('NOT_PAUSED'); end if;
  select * into g from public.game_rounds where id = r.current_round_id for update;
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
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if r.current_round_id is null or r.status not in ('playing', 'paused') then perform public._err('NOT_PLAYING'); end if;
  perform public._finish_round(r.current_round_id, 'teacher');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.add_time(p_room_id uuid, p_seconds int) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if r.status not in ('playing', 'paused') then perform public._err('NOT_PLAYING'); end if;
  if p_seconds not between 10 and 900 then perform public._err('BAD_TIME'); end if;
  update public.game_rounds set ends_at = greatest(ends_at, now()) + make_interval(secs => p_seconds) where id = r.current_round_id;
  perform public._log(p_room_id, r.current_round_id, null, 'time_added', jsonb_build_object('seconds', p_seconds));
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- 대기실로 돌아가기 (같은 학생 유지, 새 라운드 준비)
create or replace function public.reset_to_lobby(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._finish_round(r.current_round_id, 'teacher'); end if;
  update public.rooms set status = 'lobby', announcement = null where id = p_room_id;
  update public.players set teacher_message = null where room_id = p_room_id;
  perform public._bump_room(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.kick_player(p_room_id uuid, p_player_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  m public.matches;
begin
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if not exists (select 1 from public.players where id = p_player_id and room_id = p_room_id) then perform public._err('PLAYER_NOT_FOUND'); end if;
  if r.current_round_id is not null then
    for m in select * from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
               and (player_a_id = p_player_id or player_b_id = p_player_id) loop
      perform public._close_match(m, 'cancelled', 'kicked');
    end loop;
    if not coalesce((select mission_completed from public.player_round_states where round_id = r.current_round_id and player_id = p_player_id), true) then
      perform public._reclaim_cards(r.current_round_id, p_player_id);
    end if;
    update public.supply_offers set status = 'cancelled' where player_id = p_player_id and status in ('question', 'choosing');
    update public.cards set location = 'supply', holder_ref = null
     where location = 'offer' and holder_ref in (select id from public.supply_offers where player_id = p_player_id);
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
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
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
  r := public._teacher_room(p_room_id);
  update public.player_round_states set hint_granted = least(3, greatest(hint_granted, hints_used) + 1)
   where round_id = r.current_round_id and player_id = p_player_id;
  perform public._bump_players(p_room_id, array[p_player_id]);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.grant_supply(p_room_id uuid, p_player_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  update public.player_round_states set supply_tokens = least(5, supply_tokens + 1)
   where round_id = r.current_round_id and player_id = p_player_id;
  perform public._log(p_room_id, r.current_round_id, p_player_id, 'supply_granted', '{}');
  perform public._bump_players(p_room_id, array[p_player_id]);
  return jsonb_build_object('ok', true);
end $$;

-- 공지: 학생 전체 또는 특정 학생 화면에 표시
create or replace function public.announce(p_room_id uuid, p_text text, p_player_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_msg jsonb;
begin
  r := public._teacher_room(p_room_id);
  if char_length(trim(coalesce(p_text, ''))) not between 1 and 120 then perform public._err('BAD_MESSAGE'); end if;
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
    update public.players set teacher_message = null where id = p_player_id and room_id = p_room_id;
    perform public._bump_players(p_room_id, array[p_player_id]);
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- 학생도 받은 개인 메시지를 닫을 수 있다
create or replace function public.dismiss_message(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare p public.players;
begin
  p := public._my_player(p_room_id);
  update public.players set teacher_message = null where id = p.id;
  perform public._bump_players(p_room_id, array[p.id]);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_room(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  delete from public.rooms where id = r.id;
  return jsonb_build_object('ok', true);
end $$;

-- 보관 기간이 지난 게임 기록 정리 (pg_cron 등으로 주기 실행 가능, 서비스 역할 전용)
create or replace function public.cleanup_expired_rooms() returns int
language plpgsql security definer set search_path = public, extensions as $$
declare v_n int;
begin
  delete from public.rooms where expires_at < now();
  get diagnostics v_n = row_count;
  delete from public.rate_limits where window_start < now() - interval '1 day';
  return v_n;
end $$;

-- ---------------------------------------------------------------------------
-- 교사 대시보드 (모든 상세 정보)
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
          'question', q.question_text, 'answer_ml', q.answer_ml, 'target_ml', s.target_ml,
          'question_completed', s.question_completed, 'question_completed_at', s.question_completed_at,
          'wrong_attempts', s.wrong_attempts, 'hints_used', s.hints_used, 'hint_granted', s.hint_granted,
          'mission_completed', s.mission_completed, 'completed_at', s.completed_at, 'completion_seq', s.completion_seq,
          'phase', s.phase, 'wins', s.wins, 'losses', s.losses, 'draws', s.draws, 'lose_streak', s.lose_streak,
          'exchange_count', s.exchange_count, 'supply_used', s.supply_used, 'supply_tokens', s.supply_tokens,
          'extra_solved', s.extra_solved, 'reclaimed', s.reclaimed,
          'current_match_id', s.current_match_id,
          'hand', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'value_ml', c.value_ml, 'text', c.display_text, 'protected', c.is_protected) order by c.created_at, c.id)
                             from public.cards c where c.owner_player_id = p.id and c.location = 'hand'), '[]'::jsonb)) end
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

-- 전자칠판 화면: 교사 전용 정보·오답 횟수 등 민감한 학습 정보 제외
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
              'announcement', r.announcement->>'text', 'showRanking', v_rank, 'teamWinRule', r.settings->'teamWinRule'),
    'round', case when g.id is null then null else jsonb_build_object('id', g.id, 'no', g.round_no, 'status', g.status, 'started_at', g.started_at,
              'ends_at', g.ends_at, 'paused_at', g.paused_at, 'finished_at', g.finished_at, 'winner_team_id', g.winner_team_id) end,
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color,
               'members', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar,
                              'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
                              'matching', case when s.question_completed then (select count(*) from public.cards c where c.owner_player_id = p.id and c.location = 'hand' and c.value_ml = s.target_ml) else 0 end)
                            order by p.join_seq)
                            from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
                           where p.team_id = t.id and p.status = 'active'), '[]'::jsonb)) order by t.sort_order)
               from public.teams t where t.room_id = r.id), '[]'::jsonb),
    'players', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar, 'team_id', p.team_id,
               'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
               'matching', case when s.question_completed then (select count(*) from public.cards c where c.owner_player_id = p.id and c.location = 'hand' and c.value_ml = s.target_ml) else 0 end)
               order by p.join_seq)
               from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
              where p.room_id = r.id and p.status = 'active'), '[]'::jsonb)
  );
end $$;

-- 결과 리포트 (교사 전용)
create or replace function public.get_results(p_room_id uuid, p_round_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  g public.game_rounds;
begin
  r := public._teacher_room(p_room_id);
  select * into g from public.game_rounds where id = coalesce(p_round_id, r.current_round_id) and room_id = r.id;
  if g.id is null then perform public._err('NO_ROUND'); end if;
  return jsonb_build_object(
    'room', jsonb_build_object('id', r.id, 'name', r.room_name, 'mode', r.game_mode, 'code', r.room_code, 'settings', g.settings),
    'round', to_jsonb(g),
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color) order by t.sort_order)
                         from public.teams t where t.room_id = r.id), '[]'::jsonb),
    'players', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'name', p.name, 'student_number', p.student_number, 'avatar', p.avatar, 'team_id', p.team_id, 'status', p.status, 'is_bot', p.is_bot,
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
                       'target_ml', s.target_ml),
        'final_cards', coalesce((select jsonb_agg(c.display_text order by c.created_at) from public.cards c where c.owner_player_id = p.id and c.round_id = g.id and c.location = 'hand'), '[]'::jsonb)
      ) order by p.student_number nulls last, p.join_seq)
      from public.player_round_states s
      join public.players p on p.id = s.player_id
      left join public.questions q on q.player_id = p.id and q.round_id = g.id and q.purpose = 'main'
      where s.round_id = g.id), '[]'::jsonb)
  );
end $$;

-- 이 파일에서 추가한 정확한 함수 시그니처만 대상으로 한다.
revoke execute on function
  public.create_room(text, text, jsonb, boolean),
  public.claim_room(text, text),
  public.list_my_rooms(),
  public.update_room(uuid, text, text, jsonb),
  public.set_teams(uuid, jsonb),
  public.move_player(uuid, uuid, uuid),
  public.start_round(uuid, jsonb),
  public.pause_round(uuid),
  public.resume_round(uuid),
  public.end_round(uuid),
  public.add_time(uuid, int),
  public.reset_to_lobby(uuid),
  public.kick_player(uuid, uuid),
  public.cancel_player_match(uuid, uuid),
  public.grant_hint(uuid, uuid),
  public.grant_supply(uuid, uuid),
  public.announce(uuid, text, uuid),
  public.clear_announcement(uuid, uuid),
  public.dismiss_message(uuid),
  public.delete_room(uuid),
  public.cleanup_expired_rooms(),
  public.get_teacher_view(uuid),
  public.get_display_view(uuid),
  public.get_results(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.create_room(text, text, jsonb, boolean),
  public.claim_room(text, text),
  public.list_my_rooms(),
  public.update_room(uuid, text, text, jsonb),
  public.set_teams(uuid, jsonb),
  public.move_player(uuid, uuid, uuid),
  public.start_round(uuid, jsonb),
  public.pause_round(uuid),
  public.resume_round(uuid),
  public.end_round(uuid),
  public.add_time(uuid, int),
  public.reset_to_lobby(uuid),
  public.kick_player(uuid, uuid),
  public.cancel_player_match(uuid, uuid),
  public.grant_hint(uuid, uuid),
  public.grant_supply(uuid, uuid),
  public.announce(uuid, text, uuid),
  public.clear_announcement(uuid, uuid),
  public.dismiss_message(uuid),
  public.delete_room(uuid),
  public.get_teacher_view(uuid),
  public.get_display_view(uuid),
  public.get_results(uuid, uuid)
to authenticated;
