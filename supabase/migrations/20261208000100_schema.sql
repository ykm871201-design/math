-- 새 설치 전 충돌 검사. 기존 앱의 함수나 테이블을 덮어쓰지 않는다.
-- 기존 설치에는 최초 마이그레이션을 재실행하지 않는다.
do $$
declare conflict_name text;
begin
  select relname into conflict_name from pg_catalog.pg_class
  where relnamespace = 'public'::regnamespace and relname in (
    'rooms', 'teams', 'players', 'game_rounds', 'player_round_states', 'questions', 'question_attempts', 'cards', 'matches', 'match_choices', 'exchanges', 'supply_offers', 'game_events', 'rate_limits', 'room_signals', 'room_activity', 'player_signals', 'sync_delays'
  ) limit 1;
  if found then raise exception 'Installation stopped. Existing relation: %', conflict_name; end if;
  select proname into conflict_name from pg_catalog.pg_proc
  where pronamespace = 'public'::regnamespace and proname in (
    '_check_hand_size',
    'is_room_teacher',
    'is_room_member',
    'is_my_player',
    '_err',
    '_uid',
    '_rate_limit',
    '_rand_int',
    '_fmt',
    '_settings_defaults',
    '_clamp_int',
    '_sanitize_settings',
    '_bump_players',
    '_bump_room',
    '_bump_activity',
    '_log',
    '_lock_room',
    '_teacher_room',
    '_my_player',
    '_is_online',
    '_ml_part',
    '_gen_question',
    '_near_miss',
    '_new_card',
    '_close_match',
    '_reclaim_cards',
    '_restore_cards',
    '_finish_round',
    '_check_victory',
    '_try_pair',
    '_computer_match',
    '_resolve_rps',
    '_maintain',
    '_supply_status',
    'peek_room',
    '_late_join',
    'join_room',
    'get_student_view',
    'heartbeat',
    'tick',
    '_playing',
    'submit_answer',
    'use_hint',
    'request_match',
    'cancel_search',
    'submit_choice',
    'exchange_cards',
    'skip_exchange',
    'set_protect',
    'claim_mission',
    'open_supply',
    'answer_supply',
    'pick_supply',
    'close_supply',
    'send_cheer',
    'record_extra',
    'leave_room',
    '_check_victory_all',
    'create_room',
    'claim_room',
    'list_my_rooms',
    'update_room',
    'set_teams',
    'move_player',
    'start_round',
    'pause_round',
    'resume_round',
    'end_round',
    'add_time',
    'reset_to_lobby',
    'kick_player',
    'cancel_player_match',
    'grant_hint',
    'grant_supply',
    'announce',
    'clear_announcement',
    'dismiss_message',
    'delete_room',
    'cleanup_expired_rooms',
    'get_teacher_view',
    'get_display_view',
    'get_results',
    '_dev_room',
    'dev_add_bots',
    'dev_remove_bots',
    'dev_set_offline',
    'dev_bot_step',
    'check_card_integrity',
    '_unit_of',
    '_big_format',
    '_small_format',
    '_rand_format',
    '_pick_unit',
    '_hand_size',
    '_exchange_quiz',
    '_matches_exchange_quiz',
    'answer_exchange_quiz',
    '_room_player',
    '_signal',
    'can_listen',
    '_try_maintain',
    '_rate_ok',
    '_snapshot_round',
    '_snapshot_player_round',
    '_return_player',
    '_check_team_wins',
    '_pick_team_for_join',
    'report_sync_delay'
  ) limit 1;
  if found then raise exception 'Installation stopped. Existing routine: %', conflict_name; end if;
end $$;

-- =============================================================================
-- 눈보라 산장의 물약 대작전 : 스키마
--  * 모든 들이는 정수 mL(integer)로 저장한다.
--  * 게임 테이블은 RLS로 직접 접근을 막고, 보안 정의자(SECURITY DEFINER) RPC로만 읽고 쓴다.
--  * 실시간 동기화는 작은 "신호(signal)" 테이블의 version 값 변경을 Realtime으로 받아
--    필요한 화면 데이터만 RPC로 다시 읽는 방식(읽기·쓰기 최소화)이다.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- 게임방
-- ---------------------------------------------------------------------------
create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique check (room_code ~ '^[0-9]{6}$'),
  room_name text not null check (char_length(room_name) between 1 and 40),
  teacher_id uuid not null references auth.users (id) on delete cascade,
  admin_key_hash text not null,
  game_mode text not null check (game_mode in ('team', 'individual')),
  status text not null default 'lobby' check (status in ('lobby', 'playing', 'paused', 'finished')),
  settings jsonb not null,
  current_round_id uuid,
  announcement jsonb,
  dev_mode boolean not null default false,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '14 days',
  last_maintained_at timestamptz
);
create index rooms_teacher_idx on public.rooms (teacher_id);
create index rooms_expires_idx on public.rooms (expires_at);

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 20),
  avatar text not null,
  color text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  sort_order int not null default 0
);
create index teams_room_idx on public.teams (room_id);

create table public.players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  auth_user_id uuid references auth.users (id) on delete set null,
  name text not null check (char_length(name) between 1 and 12),
  student_number int check (student_number between 1 and 99),
  avatar text not null,
  team_id uuid references public.teams (id) on delete set null,
  is_bot boolean not null default false,
  dev_offline boolean not null default false,
  status text not null default 'active' check (status in ('active', 'kicked', 'left')),
  teacher_message jsonb,
  last_seen_at timestamptz not null default now(),
  joined_at timestamptz not null default now(),
  join_seq bigserial
);
create index players_room_idx on public.players (room_id, status);
create unique index players_room_user_uq on public.players (room_id, auth_user_id)
  where status = 'active' and auth_user_id is not null;
create unique index players_room_name_uq on public.players (room_id, lower(name), coalesce(student_number, 0))
  where status = 'active';

-- ---------------------------------------------------------------------------
-- 라운드(게임 판). 같은 학생이 여러 판을 해도 판마다 데이터가 분리된다.
-- ---------------------------------------------------------------------------
create table public.game_rounds (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms (id) on delete cascade,
  round_no int not null,
  status text not null default 'playing' check (status in ('playing', 'paused', 'finished')),
  settings jsonb not null,
  started_at timestamptz not null default now(),
  ends_at timestamptz not null,
  paused_at timestamptz,
  finished_at timestamptz,
  finish_reason text,
  winner_team_id uuid references public.teams (id) on delete set null,
  first_finisher_id uuid references public.players (id) on delete set null,
  completion_counter int not null default 0,
  unique (room_id, round_no)
);
alter table public.rooms
  add constraint rooms_current_round_fk foreign key (current_round_id) references public.game_rounds (id) on delete set null;

create table public.player_round_states (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.game_rounds (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  target_ml int not null check (target_ml > 0),
  question_completed boolean not null default false,
  question_completed_at timestamptz,
  mission_completed boolean not null default false,
  completed_at timestamptz,
  completion_seq int,
  phase text not null default 'idle' check (phase in ('idle', 'searching', 'in_match', 'done', 'away')),
  searching_since timestamptz,
  current_match_id uuid,
  recent_opponents uuid[] not null default '{}',
  wins int not null default 0,
  losses int not null default 0,
  draws int not null default 0,
  lose_streak int not null default 0,
  exchange_count int not null default 0,
  wrong_attempts int not null default 0,
  hints_used int not null default 0,
  hint_granted int not null default 0,
  supply_used int not null default 0,
  supply_tokens int not null default 0,
  last_progress_at timestamptz,
  last_cheer_at timestamptz,
  extra_tried int not null default 0,
  extra_solved int not null default 0,
  reclaimed boolean not null default false,
  unique (round_id, player_id)
);
create index prs_round_phase_idx on public.player_round_states (round_id, phase);

create table public.questions (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.game_rounds (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  purpose text not null default 'main' check (purpose in ('main', 'supply')),
  question_type text not null check (question_type in ('add', 'sub', 'to_ml', 'to_lml')),
  operand_a_ml int not null check (operand_a_ml > 0),
  operand_b_ml int check (operand_b_ml > 0),
  a_format text not null default 'lml' check (a_format in ('lml', 'ml')),
  b_format text not null default 'lml' check (b_format in ('lml', 'ml')),
  level text,
  question_text text not null,
  answer_ml int not null check (answer_ml > 0),
  created_at timestamptz not null default now()
);
create unique index questions_main_uq on public.questions (round_id, player_id) where purpose = 'main';

create table public.question_attempts (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.questions (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  submitted_answer int not null,
  submitted_l int,
  submitted_ml int,
  is_correct boolean not null,
  submitted_at timestamptz not null default now()
);
create index qa_question_idx on public.question_attempts (question_id);

-- ---------------------------------------------------------------------------
-- 카드: 소유권은 서버가 추적한다. location
--   hand     : 학생 손패 (owner_player_id 필수)
--   supply   : 보급 상자/예비 카드
--   offer    : 보급 상자에서 학생에게 보여 주는 중
--   computer : 컴퓨터 캐릭터가 대결 중 들고 있는 카드
-- ---------------------------------------------------------------------------
create table public.cards (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.game_rounds (id) on delete cascade,
  owner_player_id uuid references public.players (id) on delete set null,
  value_ml int not null check (value_ml > 0 and value_ml <= 99999),
  display_format text not null check (display_format in ('lml', 'ml')),
  display_text text not null,
  is_protected boolean not null default false,
  location text not null check (location in ('hand', 'supply', 'offer', 'computer')),
  holder_ref uuid,
  minted boolean not null default false,
  created_at timestamptz not null default now(),
  check ((location = 'hand') = (owner_player_id is not null)),
  check (not is_protected or location = 'hand')
);
create index cards_owner_idx on public.cards (owner_player_id) where location = 'hand';
create index cards_round_loc_idx on public.cards (round_id, location);
create unique index cards_one_protected_uq on public.cards (owner_player_id) where is_protected;

-- 손패는 항상 0장 또는 2장 (트랜잭션 끝에서 검사)
create or replace function public._check_hand_size() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid;
  v_count int;
begin
  foreach v_owner in array array[
    case when tg_op <> 'INSERT' then old.owner_player_id end,
    case when tg_op <> 'DELETE' then new.owner_player_id end
  ] loop
    if v_owner is not null then
      select count(*) into v_count from public.cards c
       where c.owner_player_id = v_owner and c.location = 'hand'
         and c.round_id = coalesce(new.round_id, old.round_id);
      if v_count not in (0, 2) then
        raise exception 'HAND_SIZE_VIOLATION' using detail = format('player %s has %s cards', v_owner, v_count);
      end if;
    end if;
  end loop;
  return null;
end $$;

create constraint trigger cards_hand_size
  after insert or update or delete on public.cards
  deferrable initially deferred
  for each row execute function public._check_hand_size();

-- ---------------------------------------------------------------------------
-- 대결
-- ---------------------------------------------------------------------------
create table public.matches (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.game_rounds (id) on delete cascade,
  player_a_id uuid not null references public.players (id) on delete cascade,
  player_b_id uuid references public.players (id) on delete cascade,
  opponent_kind text not null default 'player' check (opponent_kind in ('player', 'computer')),
  computer_avatar text,
  computer_name text,
  computer_choice text check (computer_choice in ('scissors', 'rock', 'paper')),
  status text not null default 'choosing' check (status in ('choosing', 'exchange', 'finished', 'cancelled')),
  rps_round int not null default 1,
  winner_id uuid,
  winner_is_computer boolean not null default false,
  selection_deadline timestamptz,
  exchange_deadline timestamptz,
  last_reveal jsonb,
  result text,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((opponent_kind = 'player') = (player_b_id is not null)),
  check (player_a_id is distinct from player_b_id)
);
create index matches_round_status_idx on public.matches (round_id, status);
create unique index matches_active_a_uq on public.matches (player_a_id) where status in ('choosing', 'exchange');
create unique index matches_active_b_uq on public.matches (player_b_id) where status in ('choosing', 'exchange');

create table public.match_choices (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  round_number int not null,
  choice text not null check (choice in ('scissors', 'rock', 'paper')),
  auto_selected boolean not null default false,
  submitted_at timestamptz not null default now(),
  unique (match_id, player_id, round_number)
);

create table public.exchanges (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.game_rounds (id) on delete cascade,
  match_id uuid references public.matches (id) on delete set null,
  kind text not null check (kind in ('match', 'computer', 'supply')),
  player_a_id uuid not null references public.players (id) on delete cascade,
  player_b_id uuid references public.players (id) on delete cascade,
  card_a_id uuid not null references public.cards (id) on delete cascade, -- a가 준 카드
  card_b_id uuid not null references public.cards (id) on delete cascade, -- a가 받은 카드
  request_id uuid unique,
  created_at timestamptz not null default now()
);
create index exchanges_round_idx on public.exchanges (round_id, created_at desc);

create table public.supply_offers (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.game_rounds (id) on delete cascade,
  player_id uuid not null references public.players (id) on delete cascade,
  question_type text not null check (question_type in ('to_ml', 'to_lml')),
  question_value int not null,
  question_text text not null,
  reason text not null,
  status text not null default 'question' check (status in ('question', 'choosing', 'done', 'cancelled')),
  card_ids uuid[] not null default '{}',
  wrong_answers int not null default 0,
  wrong_picks int not null default 0,
  created_at timestamptz not null default now()
);
create unique index supply_open_uq on public.supply_offers (player_id) where status in ('question', 'choosing');

create table public.game_events (
  id bigint generated always as identity primary key,
  room_id uuid not null references public.rooms (id) on delete cascade,
  round_id uuid references public.game_rounds (id) on delete cascade,
  player_id uuid references public.players (id) on delete cascade,
  event_type text not null,
  event_data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index game_events_room_idx on public.game_events (room_id, created_at desc);

create table public.rate_limits (
  key text primary key,
  window_start timestamptz not null,
  hits int not null
);

-- ---------------------------------------------------------------------------
-- 실시간 신호 테이블 (Realtime 구독 대상: version만 바뀐다)
-- ---------------------------------------------------------------------------
create table public.room_signals (
  room_id uuid primary key references public.rooms (id) on delete cascade,
  version bigint not null default 0,
  updated_at timestamptz not null default now()
);
create table public.room_activity (
  room_id uuid primary key references public.rooms (id) on delete cascade,
  version bigint not null default 0,
  updated_at timestamptz not null default now()
);
create table public.player_signals (
  player_id uuid primary key references public.players (id) on delete cascade,
  room_id uuid not null references public.rooms (id) on delete cascade,
  version bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- 이 파일에서 추가한 정확한 함수 시그니처만 대상으로 한다.
revoke execute on function
  public._check_hand_size()
from public, anon, authenticated;
