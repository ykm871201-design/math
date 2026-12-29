-- =============================================================================
-- 모을 카드 수 설정(handSize 2~5장, 기본 5장), 무게(kg·g) 카드, 교환 문제
--  * 가위바위보에서 이긴 학생은 단위 바꾸기 문제를 맞혀야 상대 카드를 가져올 수 있다 (exchangeQuiz, 기본 켬)
--  * 손패 수 = 모아야 하는 같은 카드 수. 라운드를 시작할 때의 설정을 따른다 (이전 라운드는 2장).
--  * 카드·문제의 표기: lml(1 L 800 mL) · ml(1800 mL) · kgg(1 kg 800 g) · g(1800 g)
--  * 같은 숫자라도 단위가 다르면(1800 mL ≠ 1800 g) 같은 카드가 아니다:
--    카드의 unit(표기에서 계산)과 학생의 target_unit 이 모두 같아야 한다.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 표 변경
-- ---------------------------------------------------------------------------
alter table public.cards drop constraint cards_display_format_check;
alter table public.cards add constraint cards_display_format_check check (display_format in ('lml', 'ml', 'kgg', 'g'));
alter table public.cards add column unit text generated always as
  (case when display_format in ('kgg', 'g') then 'weight' else 'volume' end) stored;

alter table public.questions drop constraint questions_a_format_check;
alter table public.questions drop constraint questions_b_format_check;
alter table public.questions drop constraint questions_question_type_check;
alter table public.questions add constraint questions_a_format_check check (a_format in ('lml', 'ml', 'kgg', 'g'));
alter table public.questions add constraint questions_b_format_check check (b_format in ('lml', 'ml', 'kgg', 'g'));
alter table public.questions add constraint questions_question_type_check
  check (question_type in ('add', 'sub', 'to_ml', 'to_lml', 'to_g', 'to_kgg'));

alter table public.supply_offers drop constraint supply_offers_question_type_check;
alter table public.supply_offers add constraint supply_offers_question_type_check
  check (question_type in ('to_ml', 'to_lml', 'to_g', 'to_kgg'));

alter table public.player_round_states add column target_unit text not null default 'volume'
  check (target_unit in ('volume', 'weight'));

-- 가위바위보에서 이긴 학생은 문제(단위 바꾸기)를 맞혀야 상대 카드를 가져올 수 있다
alter table public.matches add column exchange_quiz jsonb;
alter table public.matches add column exchange_quiz_wrong int not null default 0;
alter table public.matches add column exchange_unlocked boolean not null default false;

-- ---------------------------------------------------------------------------
-- 단위 도우미
-- ---------------------------------------------------------------------------
create or replace function public._unit_of(p_format text) returns text
language sql immutable set search_path = public, extensions as $$
  select case when p_format in ('kgg', 'g') then 'weight' else 'volume' end;
$$;

create or replace function public._big_format(p_unit text) returns text
language sql immutable set search_path = public, extensions as $$
  select case when p_unit = 'weight' then 'kgg' else 'lml' end;
$$;

create or replace function public._small_format(p_unit text) returns text
language sql immutable set search_path = public, extensions as $$
  select case when p_unit = 'weight' then 'g' else 'ml' end;
$$;

create or replace function public._rand_format(p_unit text) returns text
language sql volatile set search_path = public, extensions as $$
  select case when random() < 0.5 then public._big_format(p_unit) else public._small_format(p_unit) end;
$$;

-- 설정 measure(volume / weight / mixed)에 따라 학생 한 명의 단위를 고른다
create or replace function public._pick_unit(p_measure text) returns text
language sql volatile set search_path = public, extensions as $$
  select case
    when p_measure = 'weight' then 'weight'
    when p_measure = 'mixed' then (case when random() < 0.5 then 'volume' else 'weight' end)
    else 'volume'
  end;
$$;

create or replace function public._fmt(p_ml int, p_format text) returns text
language sql immutable set search_path = public, extensions as $$
  select case
    when p_format in ('ml', 'g') or p_ml < 1000
      then p_ml || case when p_format in ('kgg', 'g') then ' g' else ' mL' end
    when p_ml % 1000 = 0
      then (p_ml / 1000) || case when p_format = 'kgg' then ' kg' else ' L' end
    else (p_ml / 1000) || case when p_format = 'kgg' then ' kg ' else ' L ' end
         || (p_ml % 1000) || case when p_format = 'kgg' then ' g' else ' mL' end
  end;
$$;

-- 라운드의 손패 수 (이 기능 전에 시작한 라운드는 2장)
create or replace function public._hand_size(p_round_id uuid) returns int
language sql stable set search_path = public, extensions as $$
  select coalesce((select (settings->>'handSize')::int from public.game_rounds where id = p_round_id), 2);
$$;

-- 손패는 항상 0장 또는 라운드의 손패 수만큼 (트랜잭션 끝에서 검사)
create or replace function public._check_hand_size() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid;
  v_count int;
  v_round uuid;
begin
  v_round := coalesce(new.round_id, old.round_id);
  foreach v_owner in array array[
    case when tg_op <> 'INSERT' then old.owner_player_id end,
    case when tg_op <> 'DELETE' then new.owner_player_id end
  ] loop
    if v_owner is not null then
      select count(*) into v_count from public.cards c
       where c.owner_player_id = v_owner and c.location = 'hand' and c.round_id = v_round;
      if v_count not in (0, public._hand_size(v_round)) then
        raise exception 'HAND_SIZE_VIOLATION' using detail = format('player %s has %s cards', v_owner, v_count);
      end if;
    end if;
  end loop;
  return null;
end $$;

-- 교환 문제: 이긴 학생의 단위(들이/무게)로 단위 바꾸기 문제를 만든다. 답(value)은 학생 화면에 보내지 않는다.
create or replace function public._exchange_quiz(p_unit text, p_step int) returns jsonb
language plpgsql volatile set search_path = public, extensions as $$
declare
  v_kind text;
  v_value int;
begin
  v_kind := case when p_unit = 'weight' then (case when random() < 0.5 then 'to_g' else 'to_kgg' end)
                 else (case when random() < 0.5 then 'to_ml' else 'to_lml' end) end;
  v_value := public._rand_int(1, 9) * 1000 + public._ml_part(p_step, p_step, 900);
  return jsonb_build_object('kind', v_kind, 'value', v_value, 'text',
    case v_kind
      when 'to_ml' then public._fmt(v_value, 'lml') || '는 몇 mL일까요?'
      when 'to_lml' then public._fmt(v_value, 'ml') || '는 몇 L 몇 mL일까요?'
      when 'to_g' then public._fmt(v_value, 'kgg') || '은 몇 g일까요?'
      else public._fmt(v_value, 'g') || '은 몇 kg 몇 g일까요?' end);
end $$;

-- 대결이 '교환' 단계로 넘어갈 때(가위바위보에서 학생이 이김) 교환 문제를 붙인다.
-- 문제 푸는 시간 = 교환 시간 + 20초, 맞히면 카드 고르는 시간(교환 시간)이 새로 주어진다.
create or replace function public._matches_exchange_quiz() returns trigger
language plpgsql set search_path = public, extensions as $$
declare
  v_settings jsonb;
  v_unit text;
begin
  if new.status = 'exchange' and old.status is distinct from 'exchange' then
    select r.settings into v_settings
      from public.game_rounds g join public.rooms r on r.id = g.room_id where g.id = new.round_id;
    if new.winner_id is not null and coalesce((v_settings->>'exchangeQuiz')::boolean, true) then
      select target_unit into v_unit from public.player_round_states
       where round_id = new.round_id and player_id = new.winner_id;
      new.exchange_quiz := public._exchange_quiz(coalesce(v_unit, 'volume'), coalesce((v_settings->>'step')::int, 100));
      new.exchange_unlocked := false;
      new.exchange_quiz_wrong := 0;
      new.exchange_deadline := now() + make_interval(secs => coalesce((v_settings->>'exchangeSeconds')::int, 15) + 20);
    else
      new.exchange_unlocked := true;
    end if;
  end if;
  return new;
end $$;

create trigger matches_exchange_quiz
  before update of status on public.matches
  for each row execute function public._matches_exchange_quiz();


create or replace function public._settings_defaults() returns jsonb
language sql immutable set search_path = public, extensions as $$
  select jsonb_build_object(
    'maxPlayers', 30, 'teamSize', 4, 'timeLimitSec', 600, 'handSize', 5, 'measure', 'mixed', 'exchangeQuiz', true, 'difficulty', 'mixed', 'step', 100,
    'answerFormat', 'lml', 'rpsSeconds', 10, 'exchangeSeconds', 15, 'hintsEnabled', true,
    'protectEnabled', true, 'supplyEnabled', true, 'supplyMaxUses', 2, 'supplyIdleSec', 90,
    'computerFill', true, 'endOnFirstWin', false, 'showRanking', 'all', 'teamWinRule', 'all',
    'showMatchHints', true, 'soundLocked', false, 'reconnectGraceSec', 90
  );
$$;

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
    'handSize', public._clamp_int(s->'handSize', 5, 2, 5),
    'measure', case when s->>'measure' in ('volume', 'weight') then s->>'measure' else 'mixed' end,
    'exchangeQuiz', coalesce((s->>'exchangeQuiz')::boolean, true),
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

update public.rooms set settings = public._sanitize_settings(settings);


drop function public._gen_question(text, int, int[]);


create or replace function public._gen_question(p_difficulty text, p_step int, p_avoid int[] default '{}', p_unit text default 'volume')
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
    a_format := public._big_format(p_unit); b_format := public._big_format(p_unit);
    if lv = 'hard' then
      if random() < 0.5 then a_format := public._small_format(p_unit); else b_format := public._small_format(p_unit); end if;
    end if;
    if answer between 1000 and 9900 and (i > 200 or not (answer = any (p_avoid))) then
      return next;
      return;
    end if;
  end loop;
  -- 안전한 기본 문제
  kind := 'sub'; a := 4500; b := 2700; a_format := public._big_format(p_unit); b_format := public._big_format(p_unit); level := 'normal'; answer := 1800;
  return next;
end $$;

-- 다시 돌아온 학생에게 보급 상자에서 카드 지급: 목표 카드 1장 + 다른 카드 (손패 수 - 1)장 (처음부터 완성되지 않도록)
create or replace function public._restore_cards(p_round_id uuid, p_player_id uuid, p_target int, p_step int) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_unit text;
  v_size int := public._hand_size(p_round_id);
  v_match uuid;
  v_others uuid[];
  v_near int[] := public._near_miss(p_target, p_step);
begin
  if exists (select 1 from public.cards where round_id = p_round_id and owner_player_id = p_player_id and location = 'hand') then
    return;
  end if;
  select coalesce(target_unit, 'volume') into v_unit from public.player_round_states where round_id = p_round_id and player_id = p_player_id;
  v_unit := coalesce(v_unit, 'volume');
  select id into v_match from public.cards
   where round_id = p_round_id and location = 'supply' and value_ml = p_target and unit = v_unit
   order by random() limit 1 for update skip locked;
  if v_match is null then
    v_match := public._new_card(p_round_id, p_target, public._rand_format(v_unit), 'supply', null, true);
  end if;
  select coalesce(array_agg(id), '{}') into v_others from (
    select id from public.cards
     where round_id = p_round_id and location = 'supply' and not (value_ml = p_target and unit = v_unit)
     order by (unit = v_unit) desc, random() limit v_size - 1 for update skip locked) z;
  while cardinality(v_others) < v_size - 1 loop
    v_others := v_others || public._new_card(p_round_id,
      coalesce(v_near[1 + cardinality(v_others) % greatest(1, cardinality(v_near))], p_target + 1000),
      public._rand_format(v_unit), 'supply', null, true);
  end loop;
  update public.cards set location = 'hand', owner_player_id = p_player_id, is_protected = false
   where id = any (v_others || v_match);
end $$;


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
       + (case when exists (select 1 from public.cards c where c.owner_player_id = s.player_id and c.location = 'hand' and c.value_ml = me.target_ml and c.unit = me.target_unit and not c.is_protected)
                 or exists (select 1 from public.cards c where c.owner_player_id = me.player_id and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit and not c.is_protected)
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

create or replace function public._computer_match(p_round_id uuid, p_player_id uuid) returns uuid
language plpgsql set search_path = public, extensions as $$
declare
  v_round public.game_rounds;
  v_room public.rooms;
  v_target int;
  v_unit text;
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
  select target_ml, target_unit into v_target, v_unit from public.player_round_states where round_id = p_round_id and player_id = p_player_id;

  insert into public.matches (round_id, player_a_id, opponent_kind, computer_avatar, computer_name, computer_choice, selection_deadline)
  values (p_round_id, p_player_id, 'computer', v_avatars[v_i], v_names[v_i],
          (array['scissors', 'rock', 'paper'])[public._rand_int(1, 3)],
          now() + make_interval(secs => (v_room.settings->>'rpsSeconds')::int))
  returning id into v_match;

  -- 컴퓨터가 들 카드 2장: 학생에게 필요한 카드 1장 + 다른 카드 1장 (보급 상자에서, 같은 단위 우선)
  select id into v_c1 from public.cards
   where round_id = p_round_id and location = 'supply' and value_ml = v_target and unit = v_unit
   order by random() limit 1 for update skip locked;
  if v_c1 is null then
    v_c1 := public._new_card(p_round_id, v_target, public._rand_format(v_unit), 'supply', null, true);
  end if;
  select id into v_c2 from public.cards
   where round_id = p_round_id and location = 'supply' and id <> v_c1
   order by (value_ml = v_target and unit = v_unit), (unit <> v_unit), random() limit 1 for update skip locked;
  if v_c2 is null then
    v_c2 := public._new_card(p_round_id, (public._near_miss(v_target, v_step))[1], public._big_format(v_unit), 'supply', null, true);
  end if;
  update public.cards set location = 'computer', holder_ref = v_match where id in (v_c1, v_c2);

  update public.player_round_states
     set phase = 'in_match', current_match_id = v_match, searching_since = null
   where round_id = p_round_id and player_id = p_player_id;
  perform public._log(v_room.id, p_round_id, p_player_id, 'computer_match', jsonb_build_object('match_id', v_match));
  perform public._bump_players(v_room.id, array[p_player_id]);
  return v_match;
end $$;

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

-- 늦게 들어온 학생: 문제와 카드 준비
create or replace function public._late_join(p_round_id uuid, p_player_id uuid) returns void
language plpgsql set search_path = public, extensions as $$
declare
  v_room public.rooms;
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
  select r.* into v_room from public.rooms r join public.game_rounds g on g.room_id = r.id where g.id = p_round_id;
  v_step := (v_room.settings->>'step')::int;
  v_unit := public._pick_unit(v_room.settings->>'measure');
  select coalesce(array_agg(target_ml), '{}') into v_avoid from public.player_round_states where round_id = p_round_id;
  select * into q from public._gen_question(v_room.settings->>'difficulty', v_step, v_avoid, v_unit);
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
                           then (select count(*) from public.cards c where c.owner_player_id = x.id and c.location = 'hand' and c.value_ml = xs.target_ml and c.unit = xs.target_unit)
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
      v_show_opp_cards := m.status = 'exchange' and m.winner_id = p.id and m.exchange_unlocked;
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
        'quiz_pending', m.status = 'exchange' and not m.exchange_unlocked,
        'quiz', case when m.status = 'exchange' and m.winner_id = p.id and not m.exchange_unlocked then
                  jsonb_build_object('kind', m.exchange_quiz->>'kind', 'text', m.exchange_quiz->>'text', 'wrong', m.exchange_quiz_wrong) end,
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
  if not m.exchange_unlocked then perform public._err('QUIZ_FIRST'); end if;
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
  select * into c from public._playing(p_room_id);
  if not ((c.r).settings->>'protectEnabled')::boolean then perform public._err('PROTECT_OFF'); end if;
  if (c.st).phase = 'in_match' then perform public._err('IN_MATCH'); end if;
  select * into cd from public.cards where id = p_card_id for update;
  if cd.owner_player_id is distinct from (c.p).id or cd.location <> 'hand' then perform public._err('NOT_YOUR_CARD'); end if;
  if p_protect then
    if not (c.st).question_completed then perform public._err('SOLVE_FIRST'); end if;
    if cd.value_ml <> (c.st).target_ml or cd.unit <> (c.st).target_unit then perform public._err('PROTECT_NOT_MATCH'); end if;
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
  v_size int;
begin
  select * into c from public._playing(p_room_id);
  if (c.st).mission_completed then return jsonb_build_object('ok', true, 'already', true); end if;
  if not (c.st).question_completed then perform public._err('SOLVE_FIRST'); end if;
  if (c.st).phase = 'in_match' then perform public._err('IN_MATCH'); end if;
  v_size := public._hand_size((c.g).id);
  select count(*), count(*) filter (where value_ml = (c.st).target_ml and unit = (c.st).target_unit) into v_total, v_match
    from public.cards where owner_player_id = (c.p).id and location = 'hand';
  if v_total <> v_size or v_match <> v_size then
    return jsonb_build_object('ok', false, 'code', 'NOT_YET', 'matching', v_match, 'need', v_size);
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
  v_kind := case when (c.st).target_unit = 'weight' then (case when random() < 0.5 then 'to_g' else 'to_kgg' end)
                 else (case when random() < 0.5 then 'to_ml' else 'to_lml' end) end;
  v_value := public._rand_int(1, 9) * 1000 + public._ml_part(v_step, v_step, 900);
  insert into public.supply_offers (round_id, player_id, question_type, question_value, question_text, reason)
  values ((c.g).id, (c.p).id, v_kind, v_value,
          case v_kind
            when 'to_ml' then public._fmt(v_value, 'lml') || '는 몇 mL일까요?'
            when 'to_lml' then public._fmt(v_value, 'ml') || '는 몇 L 몇 mL일까요?'
            when 'to_g' then public._fmt(v_value, 'kgg') || '은 몇 g일까요?'
            else public._fmt(v_value, 'g') || '은 몇 kg 몇 g일까요?' end,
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
  if pick.value_ml <> (c.st).target_ml or pick.unit <> (c.st).target_unit then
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

-- 라운드 시작. payload 의 손패는 학생마다 손패 수(handSize)장, 카드 표기는 lml/ml/kgg/g.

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
  r := public._teacher_room(p_room_id);
  perform public._lock_room(p_room_id);
  if r.status in ('playing', 'paused') then perform public._err('IN_PROGRESS'); end if;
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
    if v_kind not in ('add', 'sub') or v_a is null or v_b is null or v_a <= 0 or v_b <= 0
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
    if jsonb_array_length(e->'hand') <> v_size then perform public._err('BAD_DECK'); end if;
    v_matching := 0;
    for c in select * from jsonb_array_elements(e->'hand') loop
      if (c->>'value')::int is null or (c->>'value')::int <= 0 or (c->>'value')::int > 9990 or c->>'format' not in ('lml', 'ml', 'kgg', 'g') then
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
    if (c->>'value')::int is null or (c->>'value')::int <= 0 or (c->>'value')::int > 9990 or c->>'format' not in ('lml', 'ml', 'kgg', 'g') then
      perform public._err('BAD_DECK');
    end if;
    v_reserve_vals := v_reserve_vals || (public._unit_of(c->>'format') || ':' || ((c->>'value')::int));
  end loop;
  if jsonb_array_length(coalesce(p_payload->'reserve', '[]'::jsonb)) > v_n * 3 + 40 then perform public._err('BAD_DECK'); end if;

  -- 검증 2: 손패 전체 = 목표(단위:양) × 손패 수 (덱 전체가 누군가에게 필요한 카드) / 1명일 때는 예비 카드에 목표 카드가 손패 수만큼
  if v_n > 1 then
    if (select array_agg(x order by x) from unnest(v_hand_vals) x) <> (select array_agg(x order by x) from unnest(v_targets) x) then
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
              'announcement', r.announcement->>'text', 'handSize', coalesce(g.settings->'handSize', r.settings->'handSize', '2'::jsonb), 'showRanking', v_rank, 'teamWinRule', r.settings->'teamWinRule'),
    'round', case when g.id is null then null else jsonb_build_object('id', g.id, 'no', g.round_no, 'status', g.status, 'started_at', g.started_at,
              'ends_at', g.ends_at, 'paused_at', g.paused_at, 'finished_at', g.finished_at, 'winner_team_id', g.winner_team_id) end,
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'avatar', t.avatar, 'color', t.color,
               'members', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar,
                              'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
                              'matching', case when s.question_completed then (select count(*) from public.cards c where c.owner_player_id = p.id and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
                            order by p.join_seq)
                            from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
                           where p.team_id = t.id and p.status = 'active'), '[]'::jsonb)) order by t.sort_order)
               from public.teams t where t.room_id = r.id), '[]'::jsonb),
    'players', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'avatar', p.avatar, 'team_id', p.team_id,
               'completed', coalesce(s.mission_completed, false), 'completed_at', s.completed_at,
               'matching', case when s.question_completed then (select count(*) from public.cards c where c.owner_player_id = p.id and c.location = 'hand' and c.value_ml = s.target_ml and c.unit = s.target_unit) else 0 end)
               order by p.join_seq)
               from public.players p left join public.player_round_states s on s.player_id = p.id and s.round_id = g.id
              where p.room_id = r.id and p.status = 'active'), '[]'::jsonb)
  );
end $$;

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
                       'target_ml', s.target_ml, 'target_unit', s.target_unit),
        'final_cards', coalesce((select jsonb_agg(c.display_text order by c.created_at) from public.cards c where c.owner_player_id = p.id and c.round_id = g.id and c.location = 'hand'), '[]'::jsonb)
      ) order by p.student_number nulls last, p.join_seq)
      from public.player_round_states s
      join public.players p on p.id = s.player_id
      left join public.questions q on q.player_id = p.id and q.round_id = g.id and q.purpose = 'main'
      where s.round_id = g.id), '[]'::jsonb)
  );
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
  v_target int;
begin
  r := public._dev_room(p_room_id);
  perform public._lock_room(p_room_id);
  select * into g from public.game_rounds where id = r.current_round_id;
  if g.id is null or g.status <> 'playing' then return jsonb_build_object('ok', true, 'actions', 0); end if;

  for b in
    select p.id, p.dev_offline, s.question_completed, s.mission_completed, s.phase, s.current_match_id, s.target_ml, s.target_unit, s.reclaimed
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
    if (select count(*) from public.cards where owner_player_id = b.id and location = 'hand' and value_ml = b.target_ml and unit = b.target_unit) = public._hand_size(g.id)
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
      elsif m.status = 'exchange' and m.winner_id = b.id and not m.exchange_unlocked then
        -- 교환 문제: 정답률만큼 맞힘
        if random() < p_accuracy then
          update public.matches set exchange_unlocked = true,
                 exchange_deadline = now() + make_interval(secs => (r.settings->>'exchangeSeconds')::int) where id = m.id;
        else
          update public.matches set exchange_quiz_wrong = exchange_quiz_wrong + 1 where id = m.id;
        end if;
        v_actions := v_actions + 1;
      elsif m.status = 'exchange' and m.winner_id = b.id then
        v_loser := case when m.player_a_id = b.id then m.player_b_id else m.player_a_id end;
        if m.opponent_kind = 'computer' then
          select id into v_take from public.cards where holder_ref = m.id and location = 'computer' order by (value_ml = b.target_ml and unit = b.target_unit) desc, random() limit 1;
        else
          select id into v_take from public.cards where owner_player_id = v_loser and location = 'hand' and not is_protected
           order by (value_ml = b.target_ml and unit = b.target_unit) desc, random() limit 1;
        end if;
        select id into v_give from public.cards where owner_player_id = b.id and location = 'hand' and not is_protected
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
    from (select owner_player_id, count(*) n from public.cards where round_id = r.current_round_id and location = 'hand' group by owner_player_id having count(*) <> public._hand_size(r.current_round_id)) x;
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

-- 교환 문제 답하기: 맞히면 상대 카드가 공개되고 1장을 가져올 수 있다
create or replace function public.answer_exchange_quiz(p_room_id uuid, p_match_id uuid, p_answer int) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  c record;
  m public.matches;
begin
  select * into c from public._playing(p_room_id);
  perform public._rate_limit('quiz:' || (c.p).id, 30, interval '1 minute');
  select * into m from public.matches where id = p_match_id and round_id = (c.g).id for update;
  if not found then perform public._err('NOT_YOUR_MATCH'); end if;
  if m.status <> 'exchange' then perform public._err('EXCHANGE_CLOSED'); end if;
  if m.winner_id is distinct from (c.p).id then perform public._err('NOT_WINNER'); end if;
  if m.exchange_unlocked then return jsonb_build_object('correct', true, 'already', true); end if;
  if p_answer is distinct from (m.exchange_quiz->>'value')::int then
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

-- 이 파일에서 추가한 정확한 함수 시그니처만 대상으로 한다.
revoke execute on function
  public._unit_of(text),
  public._big_format(text),
  public._small_format(text),
  public._rand_format(text),
  public._pick_unit(text),
  public._hand_size(uuid),
  public._exchange_quiz(text, int),
  public._matches_exchange_quiz(),
  public._gen_question(text, int, int[], text),
  public.answer_exchange_quiz(uuid, uuid, int)
from public, anon, authenticated;
grant execute on function
  public.answer_exchange_quiz(uuid, uuid, int)
to authenticated;
