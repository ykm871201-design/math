-- =============================================================================
-- 개발·테스트용 가상 학생 (교사가 "개발 모드"로 만든 방에서만, 교사만 사용 가능)
-- 가상 학생은 서버에서 실제 학생과 같은 규칙으로 움직이며, 실제 학생과도 대결한다.
-- =============================================================================

create or replace function public._dev_room(p_room_id uuid) returns public.rooms
language plpgsql set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._teacher_room(p_room_id);
  if not r.dev_mode then perform public._err('DEV_DISABLED'); end if;
  return r;
end $$;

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
  r := public._dev_room(p_room_id);
  perform public._lock_room(p_room_id);
  if p_count not between 1 and 30 then perform public._err('BAD_COUNT'); end if;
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

create or replace function public.dev_remove_bots(p_room_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  b uuid;
begin
  r := public._dev_room(p_room_id);
  for b in select id from public.players where room_id = p_room_id and is_bot and status = 'active' loop
    perform public.kick_player(p_room_id, b);
  end loop;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.dev_set_offline(p_room_id uuid, p_player_id uuid, p_offline boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r public.rooms;
begin
  r := public._dev_room(p_room_id);
  perform public._lock_room(p_room_id);
  update public.players set dev_offline = p_offline, last_seen_at = case when p_offline then last_seen_at else now() end
   where id = p_player_id and room_id = p_room_id and is_bot;
  perform public._bump_activity(p_room_id);
  return jsonb_build_object('ok', true);
end $$;

-- 가상 학생 한 걸음: 계산 → 친구 만나기 → 가위바위보 → 교환 → 미션 완료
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
  v_target int;
begin
  r := public._dev_room(p_room_id);
  perform public._lock_room(p_room_id);
  select * into g from public.game_rounds where id = r.current_round_id;
  if g.id is null or g.status <> 'playing' then return jsonb_build_object('ok', true, 'actions', 0); end if;

  for b in
    select p.id, p.dev_offline, s.question_completed, s.mission_completed, s.phase, s.current_match_id, s.target_ml, s.reclaimed
      from public.players p join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
     where p.room_id = p_room_id and p.is_bot and p.status = 'active'
     order by random()
  loop
    if b.dev_offline then continue; end if;
    update public.players set last_seen_at = now() where id = b.id;
    if b.reclaimed then
      perform public._restore_cards(g.id, b.id, b.target_ml, (r.settings->>'step')::int);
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
    if (select count(*) from public.cards where owner_player_id = b.id and location = 'hand' and value_ml = b.target_ml) = 2
       and b.phase <> 'in_match' then
      update public.game_rounds set completion_counter = completion_counter + 1 where id = g.id;
      update public.player_round_states
         set mission_completed = true, completed_at = clock_timestamp(), phase = 'done',
             completion_seq = (select completion_counter from public.game_rounds where id = g.id)
       where round_id = g.id and player_id = b.id;
      update public.cards set is_protected = false where owner_player_id = b.id;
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
      elsif m.status = 'exchange' and m.winner_id = b.id then
        v_loser := case when m.player_a_id = b.id then m.player_b_id else m.player_a_id end;
        if m.opponent_kind = 'computer' then
          select id into v_take from public.cards where holder_ref = m.id and location = 'computer' order by (value_ml = b.target_ml) desc, random() limit 1;
        else
          select id into v_take from public.cards where owner_player_id = v_loser and location = 'hand' and not is_protected
           order by (value_ml = b.target_ml) desc, random() limit 1;
        end if;
        select id into v_give from public.cards where owner_player_id = b.id and location = 'hand' and not is_protected
         order by (value_ml = b.target_ml), random() limit 1;
        if v_take is not null and v_give is not null and (select value_ml from public.cards where id = v_take) = b.target_ml then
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

-- 카드 소유권·수량 오류 검사 (개발 도구 / 테스트)
create or replace function public.check_card_integrity(p_room_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  r public.rooms;
  v_bad_hands jsonb;
  v_orphans int;
  v_multi_protect int;
  v_dup_match int;
begin
  r := public._teacher_room(p_room_id);
  select coalesce(jsonb_agg(jsonb_build_object('player_id', x.owner_player_id, 'count', x.n)), '[]'::jsonb) into v_bad_hands
    from (select owner_player_id, count(*) n from public.cards where round_id = r.current_round_id and location = 'hand' group by owner_player_id having count(*) <> 2) x;
  select count(*) into v_orphans from public.cards c
   where c.round_id = r.current_round_id and c.location = 'computer'
     and not exists (select 1 from public.matches m where m.id = c.holder_ref and m.status in ('choosing', 'exchange'));
  select count(*) into v_multi_protect from (select owner_player_id from public.cards where round_id = r.current_round_id and is_protected group by owner_player_id having count(*) > 1) z;
  select count(*) into v_dup_match from (
    select pid from (select player_a_id pid from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange')
                     union all select player_b_id from public.matches where round_id = r.current_round_id and status in ('choosing', 'exchange') and player_b_id is not null) u
     group by pid having count(*) > 1) d;
  return jsonb_build_object(
    'ok', jsonb_array_length(v_bad_hands) = 0 and v_orphans = 0 and v_multi_protect = 0 and v_dup_match = 0,
    'bad_hands', v_bad_hands, 'orphan_computer_cards', v_orphans, 'multi_protect', v_multi_protect, 'duplicate_matches', v_dup_match,
    'total_cards', (select count(*) from public.cards where round_id = r.current_round_id)
  );
end $$;

-- =============================================================================
-- 실행 권한: 내부 함수(_로 시작)는 아무도 직접 호출할 수 없고, API 함수만 로그인 사용자에게 허용
-- =============================================================================

-- 이 파일에서 추가한 정확한 함수 시그니처만 대상으로 한다.
revoke execute on function
  public._dev_room(uuid),
  public.dev_add_bots(uuid, int),
  public.dev_remove_bots(uuid),
  public.dev_set_offline(uuid, uuid, boolean),
  public.dev_bot_step(uuid, numeric),
  public.check_card_integrity(uuid)
from public, anon, authenticated;
grant execute on function
  public.dev_add_bots(uuid, int),
  public.dev_remove_bots(uuid),
  public.dev_set_offline(uuid, uuid, boolean),
  public.dev_bot_step(uuid, numeric),
  public.check_card_integrity(uuid)
to authenticated;
