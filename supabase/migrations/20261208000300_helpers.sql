-- =============================================================================
-- 내부 헬퍼 함수 (클라이언트에서 직접 호출 불가: execute 권한 없음)
-- =============================================================================

-- 오류: 클라이언트는 message 코드를 쉬운 한국어로 바꾸어 보여 준다.
create or replace function public._err(p_code text) returns void
language plpgsql set search_path = public, extensions as $$
begin
  raise exception '%', p_code using errcode = 'P0001';
end $$;

create or replace function public._uid() returns uuid
language plpgsql stable set search_path = public, extensions as $$
declare v uuid := auth.uid();
begin
  if v is null then perform public._err('NOT_SIGNED_IN'); end if;
  return v;
end $$;

-- 요청 빈도 제한 (고정 창). 초과하면 RATE_LIMITED 오류.
create or replace function public._rate_limit(p_key text, p_max int, p_window interval) returns void
language plpgsql set search_path = public, extensions as $$
declare v_hits int;
begin
  insert into public.rate_limits as r (key, window_start, hits) values (p_key, now(), 1)
  on conflict (key) do update
    set hits = case when r.window_start < now() - p_window then 1 else r.hits + 1 end,
        window_start = case when r.window_start < now() - p_window then now() else r.window_start end
  returning hits into v_hits;
  if v_hits > p_max then perform public._err('RATE_LIMITED'); end if;
end $$;

create or replace function public._rand_int(p_lo int, p_hi int) returns int
language sql volatile set search_path = public, extensions as $$
  select p_lo + floor(random() * (p_hi - p_lo + 1))::int;
$$;

create or replace function public._fmt(p_ml int, p_format text) returns text
language sql immutable set search_path = public, extensions as $$
  select case
    when p_format = 'ml' then p_ml || ' mL'
    when p_ml < 1000 then p_ml || ' mL'
    when p_ml % 1000 = 0 then (p_ml / 1000) || ' L'
    else (p_ml / 1000) || ' L ' || (p_ml % 1000) || ' mL'
  end;
$$;

create or replace function public._settings_defaults() returns jsonb
language sql immutable set search_path = public, extensions as $$
  select jsonb_build_object(
    'maxPlayers', 30, 'teamSize', 4, 'timeLimitSec', 600, 'difficulty', 'mixed', 'step', 100,
    'answerFormat', 'lml', 'rpsSeconds', 10, 'exchangeSeconds', 15, 'hintsEnabled', true,
    'protectEnabled', true, 'supplyEnabled', true, 'supplyMaxUses', 2, 'supplyIdleSec', 90,
    'computerFill', true, 'endOnFirstWin', false, 'showRanking', 'all', 'teamWinRule', 'all',
    'showMatchHints', true, 'soundLocked', false, 'reconnectGraceSec', 90
  );
$$;

create or replace function public._clamp_int(p_v jsonb, p_default int, p_min int, p_max int) returns int
language plpgsql immutable set search_path = public, extensions as $$
declare v int;
begin
  begin
    v := round((p_v #>> '{}')::numeric)::int;
  exception when others then
    v := p_default;
  end;
  if v is null then v := p_default; end if;
  return greatest(p_min, least(p_max, v));
end $$;

-- 설정 검증·보정 (TS clampSettings 와 같은 규칙)
create or replace function public._sanitize_settings(p_in jsonb) returns jsonb
language plpgsql immutable set search_path = public, extensions as $$
declare
  d jsonb := public._settings_defaults();
  s jsonb := d || coalesce(p_in, '{}'::jsonb);
  o jsonb;
begin
  o := jsonb_build_object(
    'maxPlayers', public._clamp_int(s->'maxPlayers', 30, 2, 40),
    'teamSize', public._clamp_int(s->'teamSize', 4, 2, 6),
    'timeLimitSec', public._clamp_int(s->'timeLimitSec', 600, 120, 1800),
    'difficulty', case when s->>'difficulty' in ('easy', 'normal', 'hard', 'mixed') then s->>'difficulty' else 'mixed' end,
    'step', case when s->>'step' = '10' then 10 else 100 end,
    'answerFormat', case when s->>'answerFormat' = 'ml' then 'ml' else 'lml' end,
    'rpsSeconds', public._clamp_int(s->'rpsSeconds', 10, 5, 30),
    'exchangeSeconds', public._clamp_int(s->'exchangeSeconds', 15, 8, 40),
    'hintsEnabled', coalesce((s->>'hintsEnabled')::boolean, true),
    'protectEnabled', coalesce((s->>'protectEnabled')::boolean, true),
    'supplyEnabled', coalesce((s->>'supplyEnabled')::boolean, true),
    'supplyMaxUses', public._clamp_int(s->'supplyMaxUses', 2, 0, 10),
    'supplyIdleSec', public._clamp_int(s->'supplyIdleSec', 90, 30, 300),
    'computerFill', coalesce((s->>'computerFill')::boolean, true),
    'endOnFirstWin', coalesce((s->>'endOnFirstWin')::boolean, false),
    'showRanking', case when s->>'showRanking' in ('all', 'top3', 'none') then s->>'showRanking' else 'all' end,
    'teamWinRule', case when s->>'teamWinRule' = 'ratio' then 'ratio' else 'all' end,
    'showMatchHints', coalesce((s->>'showMatchHints')::boolean, true),
    'soundLocked', coalesce((s->>'soundLocked')::boolean, false),
    'reconnectGraceSec', public._clamp_int(s->'reconnectGraceSec', 90, 30, 300)
  );
  return o;
end $$;

-- ---------------------------------------------------------------------------
-- 신호 (Realtime)
-- ---------------------------------------------------------------------------
create or replace function public._bump_players(p_room_id uuid, p_players uuid[]) returns void
language sql set search_path = public, extensions as $$
  insert into public.player_signals (player_id, room_id, version, updated_at)
  select x, p_room_id, 1, now() from unnest(p_players) as x where x is not null
  on conflict (player_id) do update set version = public.player_signals.version + 1, updated_at = now();
  update public.room_activity set version = version + 1, updated_at = now() where room_id = p_room_id;
$$;

-- 학생 화면 전체에 영향을 주는 변화 (상태, 일시정지, 공지, 진행률, 모둠)
create or replace function public._bump_room(p_room_id uuid) returns void
language sql set search_path = public, extensions as $$
  update public.room_signals set version = version + 1, updated_at = now() where room_id = p_room_id;
  update public.room_activity set version = version + 1, updated_at = now() where room_id = p_room_id;
$$;

create or replace function public._bump_activity(p_room_id uuid) returns void
language sql set search_path = public, extensions as $$
  update public.room_activity set version = version + 1, updated_at = now() where room_id = p_room_id;
$$;

create or replace function public._log(p_room_id uuid, p_round_id uuid, p_player_id uuid, p_type text, p_data jsonb default '{}') returns void
language sql set search_path = public, extensions as $$
  insert into public.game_events (room_id, round_id, player_id, event_type, event_data)
  values (p_room_id, p_round_id, p_player_id, p_type, coalesce(p_data, '{}'::jsonb));
$$;

-- 방 단위 직렬화: 같은 방의 상태 변경 RPC는 하나씩 처리된다 (카드 복제·중복 매칭 방지)
create or replace function public._lock_room(p_room_id uuid) returns void
language sql set search_path = public, extensions as $$
  select pg_advisory_xact_lock(hashtextextended(p_room_id::text, 7));
$$;

-- ---------------------------------------------------------------------------
-- 방/학생 조회
-- ---------------------------------------------------------------------------
create or replace function public._teacher_room(p_room_id uuid) returns public.rooms
language plpgsql set search_path = public, extensions as $$
declare r public.rooms;
begin
  select * into r from public.rooms where id = p_room_id;
  if not found then perform public._err('ROOM_NOT_FOUND'); end if;
  if r.teacher_id <> public._uid() then perform public._err('NOT_TEACHER'); end if;
  return r;
end $$;

create or replace function public._my_player(p_room_id uuid) returns public.players
language plpgsql set search_path = public, extensions as $$
declare p public.players;
begin
  select * into p from public.players
   where room_id = p_room_id and auth_user_id = public._uid() and status = 'active';
  if not found then
    if exists (select 1 from public.players where room_id = p_room_id and auth_user_id = auth.uid() and status = 'kicked') then
      perform public._err('KICKED');
    end if;
    perform public._err('NOT_IN_ROOM');
  end if;
  return p;
end $$;

create or replace function public._is_online(p public.players) returns boolean
language sql stable set search_path = public, extensions as $$
  select case when p.is_bot then not p.dev_offline else p.last_seen_at > now() - interval '20 seconds' end;
$$;

-- ---------------------------------------------------------------------------
-- 문제 생성 (늦게 들어온 학생용; 수업 시작 시에는 교사 화면의 TS 엔진이 만든 덱을 서버가 검증)
-- ---------------------------------------------------------------------------
create or replace function public._ml_part(p_step int, p_min int, p_max int) returns int
language sql volatile set search_path = public, extensions as $$
  select public._rand_int(ceil(p_min::numeric / p_step)::int, floor(p_max::numeric / p_step)::int) * p_step;
$$;

create or replace function public._gen_question(p_difficulty text, p_step int, p_avoid int[] default '{}')
returns table (kind text, a int, b int, a_format text, b_format text, level text, answer int)
language plpgsql volatile set search_path = public, extensions as $$
declare
  lv text; k text; la int; lb int; ma int; mb int; i int;
begin
  for i in 1..300 loop
    lv := case when p_difficulty = 'mixed' then (array['easy', 'normal', 'hard'])[public._rand_int(1, 3)] else p_difficulty end;
    k := case when random() < 0.5 then 'add' else 'sub' end;
    if k = 'add' then
      if lv = 'easy' then
        la := public._rand_int(1, 6); lb := public._rand_int(1, greatest(1, 8 - la));
        ma := public._ml_part(p_step, p_step, 800); mb := public._ml_part(p_step, p_step, 900 - ma);
      else
        la := public._rand_int(1, 6); lb := public._rand_int(1, greatest(1, 7 - la));
        ma := public._ml_part(p_step, 100, 900); mb := public._ml_part(p_step, greatest(1000 - ma, p_step), 900);
      end if;
      answer := la * 1000 + ma + lb * 1000 + mb;
    else
      if lv = 'easy' then
        la := public._rand_int(2, 9); lb := public._rand_int(1, la - 1);
        ma := public._ml_part(p_step, p_step, 900); mb := public._ml_part(p_step, p_step, ma);
      else
        la := public._rand_int(3, 9); lb := public._rand_int(1, la - 2);
        ma := public._ml_part(p_step, 0, 800); mb := public._ml_part(p_step, ma + p_step, 900);
      end if;
      answer := la * 1000 + ma - (lb * 1000 + mb);
    end if;
    kind := k; a := la * 1000 + ma; b := lb * 1000 + mb; level := lv;
    a_format := 'lml'; b_format := 'lml';
    if lv = 'hard' then
      if random() < 0.5 then a_format := 'ml'; else b_format := 'ml'; end if;
    end if;
    if answer between 1000 and 9900 and (i > 200 or not (answer = any (p_avoid))) then
      return next;
      return;
    end if;
  end loop;
  -- 안전한 기본 문제
  kind := 'sub'; a := 4500; b := 2700; a_format := 'lml'; b_format := 'lml'; level := 'normal'; answer := 1800;
  return next;
end $$;

-- 헷갈리기 쉬운 들이 (TS nearMissValues 와 같은 후보)
create or replace function public._near_miss(p_target int, p_step int) returns int[]
language sql immutable set search_path = public, extensions as $$
  select coalesce(array_agg(v order by v), '{}') from (
    select distinct v from unnest(array[
      case when p_target % 1000 >= 100 and p_target % 100 = 0 then (p_target / 1000) * 1000 + (p_target % 1000) / 10 end,
      p_target + 1000, p_target - 1000, p_target + p_step, p_target - p_step, p_target + 2 * p_step,
      case when p_target % 1000 > 0 then (p_target / 1000) * 1000 + (1000 - p_target % 1000) end
    ]) as v
    where v is not null and v <> p_target and v between 100 and 9900 and v % 10 = 0
  ) s;
$$;

create or replace function public._new_card(p_round_id uuid, p_value int, p_format text, p_location text, p_owner uuid default null, p_minted boolean default false)
returns uuid language plpgsql set search_path = public, extensions as $$
declare v_id uuid;
begin
  insert into public.cards (round_id, owner_player_id, value_ml, display_format, display_text, location, minted)
  values (p_round_id, p_owner, p_value, p_format, public._fmt(p_value, p_format), p_location, p_minted)
  returning id into v_id;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 대결 정리
-- ---------------------------------------------------------------------------
-- 대결을 끝내고(결과 기록) 참가자를 대기 상태로 돌려놓는다. 컴퓨터 카드는 보급 상자로 돌아간다.
create or replace function public._close_match(p_match public.matches, p_status text, p_result text) returns void
language plpgsql set search_path = public, extensions as $$
declare v_room uuid;
begin
  update public.matches set status = p_status, result = p_result, finished_at = now()
   where id = p_match.id and status in ('choosing', 'exchange');
  update public.cards set location = 'supply', holder_ref = null
   where holder_ref = p_match.id and location = 'computer';
  update public.player_round_states
     set phase = case when phase = 'in_match' then 'idle' else phase end,
         current_match_id = null
   where round_id = p_match.round_id and player_id in (p_match.player_a_id, p_match.player_b_id)
     and current_match_id = p_match.id;
  select room_id into v_room from public.game_rounds where id = p_match.round_id;
  perform public._bump_players(v_room, array[p_match.player_a_id, p_match.player_b_id]);
end $$;

-- 학생 카드 회수 → 보급 상자 (퇴장, 장시간 연결 끊김)
create or replace function public._reclaim_cards(p_round_id uuid, p_player_id uuid) returns int
language plpgsql set search_path = public, extensions as $$
declare v_n int;
begin
  update public.cards set location = 'supply', owner_player_id = null, is_protected = false
   where round_id = p_round_id and owner_player_id = p_player_id and location = 'hand';
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- 다시 돌아온 학생에게 보급 상자에서 카드 2장 지급 (처음부터 완성되지 않도록)
create or replace function public._restore_cards(p_round_id uuid, p_player_id uuid, p_target int, p_step int) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_ids uuid[];
  v_match uuid;
  v_other uuid;
begin
  if exists (select 1 from public.cards where round_id = p_round_id and owner_player_id = p_player_id and location = 'hand') then
    return;
  end if;
  -- 목표 카드 1장 + 다른 카드 1장
  select id into v_match from public.cards
   where round_id = p_round_id and location = 'supply' and value_ml = p_target
   order by random() limit 1 for update skip locked;
  if v_match is null then
    v_match := public._new_card(p_round_id, p_target, case when random() < 0.5 then 'lml' else 'ml' end, 'supply', null, true);
  end if;
  select id into v_other from public.cards
   where round_id = p_round_id and location = 'supply' and value_ml <> p_target
   order by random() limit 1 for update skip locked;
  if v_other is null then
    v_other := public._new_card(p_round_id, (public._near_miss(p_target, p_step))[1], 'lml', 'supply', null, true);
  end if;
  v_ids := array[v_match, v_other];
  update public.cards set location = 'hand', owner_player_id = p_player_id, is_protected = false where id = any (v_ids);
end $$;

-- ---------------------------------------------------------------------------
-- 라운드 종료
-- ---------------------------------------------------------------------------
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

-- 미션 완료 후 승리 조건 확인
create or replace function public._check_victory(p_round_id uuid, p_player_id uuid) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_round public.game_rounds;
  v_room public.rooms;
  v_team uuid;
  v_left int;
begin
  select * into v_round from public.game_rounds where id = p_round_id;
  select * into v_room from public.rooms where id = v_round.room_id;
  if v_room.game_mode = 'team' then
    select team_id into v_team from public.players where id = p_player_id;
    if v_team is not null and v_round.winner_team_id is null and coalesce(v_room.settings->>'teamWinRule', 'all') = 'all' then
      select count(*) into v_left
        from public.player_round_states s join public.players p on p.id = s.player_id
       where s.round_id = p_round_id and p.team_id = v_team and p.status = 'active'
         and not s.mission_completed and s.phase <> 'away';
      if v_left = 0 then
        update public.game_rounds set winner_team_id = v_team where id = p_round_id;
        perform public._log(v_room.id, p_round_id, p_player_id, 'team_win', jsonb_build_object('team_id', v_team));
        if (v_room.settings->>'endOnFirstWin')::boolean then
          perform public._finish_round(p_round_id, 'first_win');
          return;
        end if;
      end if;
    end if;
  else
    if v_round.first_finisher_id is null then
      update public.game_rounds set first_finisher_id = p_player_id where id = p_round_id;
      perform public._log(v_room.id, p_round_id, p_player_id, 'first_finisher', '{}');
      if (v_room.settings->>'endOnFirstWin')::boolean then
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

-- 이 파일에서 추가한 정확한 함수 시그니처만 대상으로 한다.
revoke execute on function
  public._err(text),
  public._uid(),
  public._rate_limit(text, int, interval),
  public._rand_int(int, int),
  public._fmt(int, text),
  public._settings_defaults(),
  public._clamp_int(jsonb, int, int, int),
  public._sanitize_settings(jsonb),
  public._bump_players(uuid, uuid[]),
  public._bump_room(uuid),
  public._bump_activity(uuid),
  public._log(uuid, uuid, uuid, text, jsonb),
  public._lock_room(uuid),
  public._teacher_room(uuid),
  public._my_player(uuid),
  public._is_online(public.players),
  public._ml_part(int, int, int),
  public._gen_question(text, int, int[]),
  public._near_miss(int, int),
  public._new_card(uuid, int, text, text, uuid, boolean),
  public._close_match(public.matches, text, text),
  public._reclaim_cards(uuid, uuid),
  public._restore_cards(uuid, uuid, int, int),
  public._finish_round(uuid, text),
  public._check_victory(uuid, uuid)
from public, anon, authenticated;
