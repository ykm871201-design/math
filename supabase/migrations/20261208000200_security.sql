-- =============================================================================
-- 보안: RLS, 권한, Realtime 게시
-- =============================================================================

-- 모든 테이블에 RLS 적용. 게임 테이블에는 정책을 두지 않아 클라이언트 직접 접근을 차단한다.
alter table public.rooms enable row level security;
alter table public.teams enable row level security;
alter table public.players enable row level security;
alter table public.game_rounds enable row level security;
alter table public.player_round_states enable row level security;
alter table public.questions enable row level security;
alter table public.question_attempts enable row level security;
alter table public.cards enable row level security;
alter table public.matches enable row level security;
alter table public.match_choices enable row level security;
alter table public.exchanges enable row level security;
alter table public.supply_offers enable row level security;
alter table public.game_events enable row level security;
alter table public.rate_limits enable row level security;
alter table public.room_signals enable row level security;
alter table public.room_activity enable row level security;
alter table public.player_signals enable row level security;

-- 기본으로 부여되는 테이블 권한을 회수 (심층 방어)
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- 신호 테이블은 읽기만 허용 (Realtime postgres_changes 에 필요)
grant select on public.room_signals, public.room_activity, public.player_signals to authenticated;

-- RLS 정책에서 쓰는 보안 정의자 헬퍼 (players/rooms 테이블의 RLS 를 우회해 소속만 확인)
create or replace function public.is_room_teacher(p_room_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.rooms r where r.id = p_room_id and r.teacher_id = auth.uid());
$$;

create or replace function public.is_room_member(p_room_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.players p
     where p.room_id = p_room_id and p.auth_user_id = auth.uid() and p.status = 'active'
  ) or public.is_room_teacher(p_room_id);
$$;

create or replace function public.is_my_player(p_player_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.players p where p.id = p_player_id and p.auth_user_id = auth.uid() and p.status = 'active');
$$;

revoke execute on function public.is_room_teacher(uuid), public.is_room_member(uuid), public.is_my_player(uuid) from public, anon;
grant execute on function public.is_room_teacher(uuid), public.is_room_member(uuid), public.is_my_player(uuid) to authenticated;

create policy room_signals_read on public.room_signals for select to authenticated
  using (public.is_room_member(room_id));
create policy room_activity_read on public.room_activity for select to authenticated
  using (public.is_room_teacher(room_id));
create policy player_signals_read on public.player_signals for select to authenticated
  using (public.is_my_player(player_id));

-- Realtime 게시: 신호 테이블만
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.room_signals, public.room_activity, public.player_signals;
  end if;
end $$;
