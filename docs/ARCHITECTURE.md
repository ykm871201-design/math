# 구조와 설계

## 큰 그림

```
 학생 태블릿 ─┐                         ┌─ Postgres (게임 상태 · 규칙 · 판정)
 교사 화면   ─┼─ Next.js (Vercel) ──────┤   SECURITY DEFINER RPC + RLS
 전자칠판    ─┘   정적·부분 사전 렌더링   └─ Realtime (비공개 Broadcast 신호)
                  클라이언트 → Supabase 직접 호출 (publishable 키 + 익명 로그인)
```

- **서버 권위(authoritative server)**: 정답 판정, 짝 찾기, 가위바위보 판정, 카드 교환, 보호, 보급 상자, 미션 완료, 순위는 모두 Postgres 함수 안에서 트랜잭션으로 처리합니다. 클라이언트는 "무엇을 하고 싶은지"만 보냅니다.
- **정보 숨김**: 학생 화면용 함수(`student_view`)는 자기 카드와, 대결 중 이긴 학생에게 필요한 상대 카드만 돌려줍니다. 다른 학생의 답·카드 값은 학생 기기로 내려가지 않습니다. 전자칠판에도 카드 값은 없습니다.
- **Next.js 서버 비밀 없음**: 앱은 공개 가능한 두 값(URL, publishable 키)만 씁니다. service_role 키는 필요 없습니다.

## 데이터베이스 (supabase/migrations)

| 파일 | 내용 |
| --- | --- |
| `…000100_schema.sql` | 표 |
| `…000200_security.sql` | RLS 켜기, 기본 권한 회수, 신호 표 읽기 정책, Realtime 발행 |
| `…000300_helpers.sql` | 공통 함수(오류, 설정 정리, 난수, 신호 올리기, 접속 판단) |
| `…000400_game_core.sql` | 덱·문제 생성 검증, 짝 찾기, 가위바위보 판정, 교환, 시간 초과 처리(`tick`), 순위 |
| `…000500_student_rpc.sql` | 학생 함수 (`peek_room`, `join_room`, `student_view`, `submit_answer`, `request_match`, `submit_choice`, `exchange_cards`, `set_protect`, `claim_mission`, 보급 상자, 응원, 추가 미션, `heartbeat` …) |
| `…000600_teacher_rpc.sql` | 교사 함수 (`create_room`, `claim_room`, `teacher_view`, 모둠 짜기, `start_round`, 멈춤/재개/시간 추가/끝내기, 공지, 학생별 도움, 내보내기, `display_view`, `results_view`, 정리) |
| `…000700_dev_and_grants.sql` | 개발·테스트 도구(가상 학생, 자동 진행, 무결성 검사)와 함수 실행 권한 정리 |
| `…000800_search_path.sql` | 모든 함수의 search_path 고정 (Supabase 보안 점검 대응) |
| `…000900_fk_indexes.sql` | 외래 키 인덱스 (방 삭제·정리 속도) |
| `…001000_hand_size_weight_quiz.sql` | 모을 카드 수 설정(`handSize` 2~5, 기본 5), 무게(kg·g) 카드(`cards.unit`, `player_round_states.target_unit`, 같은 카드 = 값과 단위가 모두 같음), 교환 문제(`matches.exchange_quiz`, `answer_exchange_quiz`, 맞히기 전에는 상대 카드 비공개·교환 거절) |
| `…20261209000100_review_fixes.sql` | 코드 리뷰 반영: 모든 카드 조회에 `round_id` 조건(2판째부터 지난 판 카드가 섞이던 문제), 보호 카드 유일 인덱스를 `(round_id, owner_player_id)`로, 교환 문제가 없는 옛 대결 잠김 해소, NULL 답 거절, 게임 중 모을 카드 수·문제 종류 잠금, 늦게 들어온 학생은 그 판의 설정을 따름, 방 잠금(`_lock_room`)을 읽기보다 먼저, 교사 도움 함수의 학생 소속 확인, 멈춤 중 시간 추가, 보급 상자 답·선택 횟수 제한, 자주 쓰는 조회 인덱스 |
| `…20261209000200_perf_realtime.sql` | 반응 속도: 하트비트는 방 잠금 없이 접속 시각만 갱신하고 정비는 잠금을 바로 얻을 때만(`_try_maintain`), `tick`은 기다리지 않고 `busy`로 답함, 학생 행동은 매번 전체 정비 대신 시간 종료만 확인. 실시간 알림을 `realtime.send` 비공개 Broadcast로 바꾸고 `realtime.messages` RLS(`can_listen`)로 구독 권한 확인, 신호 표는 Realtime 발행 목록에서 뺌 |
| `…20261209000300_search_path_perf.sql` | 위에서 다시 만든 내부 함수의 `search_path` 고정 |
| `…20261210000100_review_round3.sql` | 리뷰 3차: 카드 외래 키 `ON DELETE CASCADE`(방 삭제·만료 정리 오류), 방 만들기 중 정리 실패가 방 만들기를 막지 않음, `peek_room`·`join_room`·`claim_room`은 거절을 `{ok:false, code}`로 돌려 횟수 제한 기록이 되돌려지지 않게(`_rate_ok`, `claim_room`은 참여 코드별로도 제한), 회차별 기록 보존(`game_rounds.game_mode`·`teams`, `player_round_states.team_id`를 시작 때 저장 — 옛 회차는 `legacy`로 표시, 추측 복원 안 함), 잠금 순서 통일(방 잠금 → 학생 행; 하트비트·`leave_room`·`kick_player`, 회수된 학생은 행동 때 자동 복귀 `_return_player`), 마감 시각 검사(`submit_choice`·`answer_exchange_quiz`·`exchange_cards`는 마감 뒤 상태를 바꾸지 않고 `STALE`/`EXCHANGE_CLOSED`), 재개 때 접속 기록도 정지 시간만큼 이동, 같은 이름 이어받기는 재접속 유예 시간 이후(`TAKEOVER_WAIT`), 회수 때 열린 보급 상자 정리·모둠 승리 확인(`_check_team_wins`), `move_player` 잠금·게임 중 거절, 가상 학생 번호 충돌 방지·모둠 배정, `exchange_cards` 중복 요청 범위 한정 |
| `…20261211000100_review_round4.sql` | 리뷰 4차(Gemini Neon·GPT Astra 6 교차 리뷰): 모둠 수 상한 12 → 40(25명 이상 2인 모둠), 퇴장·강퇴 때 「친구 찾는 중」 해제와 매칭 요청자도 참여 중인지 확인(`_try_pair`·`_maintain`), 복귀 하트비트는 방 잠금 뒤 학생 자격 재확인·`_return_player`는 참여 중인 학생만, 끝난 라운드에서 퇴장·강퇴해도 손패 회수 안 함, 라운드 종료 때 참여 상태 기록(`player_round_states.final_status`, 결과의 `status`), 재개 때 승리 재판정, 게임 중 바꾼 승리 규칙을 진행 중 라운드 설정에도 반영하고 `_check_victory`도 라운드 설정·라운드 모둠을 봄, `join_room` 거절을 모두 `{ok:false, code}`로(횟수 제한 기록 유지), 보급 상자를 연 채 미션 완료 시 상자 정리, 게임 중 보호 기능을 끄면 보호 해제·해제 요청은 항상 허용 |
| `…20261212000100_review_round5.sql` | 리뷰 5차(Antigravity·GPT-6-Astra 교차 리뷰): 종료된 라운드의 학생·전자칠판 화면(`get_student_view`·`get_display_view`)도 라운드 스냅샷·`final_status` 사용, `get_results`에 `phase`·`reclaimed` 포함해 `away` 학생 제외 기준을 서버 승리 판정·결과·전자칠판이 일치, 게임 중 `teamWinRule` `'ratio'` 전환 시 `winner_team_id` 정리 및 `endOnFirstWin` 켤 때 기존 1등 즉시 종료(`update_room`·`resume_round`), `delete_room`·`cleanup_expired_rooms`·`pause_round`·`claim_room`·`dev_set_offline` 잠금·만료·알림 보강, `hintsEnabled = false`에서 교사 지급 힌트만 해금(`use_hint`), `dev_bot_step` 행동 전 `_maintain` 및 마감 시각 검사, 진행 중 늦은 참여 모둠 배정 시 우승·완료·빈 모둠 회피(`_pick_team_for_join`), `record_extra` 진행 중 제한, `submit_answer` NULL·오버플로 방어, `announce` 80글자 통일, `get_teacher_view` 최근 기록에 학생 이름(`player_name`) 포함 |
| `20261212000200_classroom_sync.sql` | 교사 조회에서 방 잠금과 정비 분리, 매칭·선택 신호 중복 제거, 지연 요약 기록과 교사 조회 |

### 주요 표

| 표 | 설명 |
| --- | --- |
| `rooms` | 게임방: 6자리 코드, 교사(익명 사용자 id), 관리 키 해시(SHA-256), 방식, 설정(JSON), 상태, 공지, 보관 기한(14일) |
| `teams` | 모둠 |
| `players` | 학생(익명 사용자 id와 연결), 이름·번호·동물, 모둠, 마지막 접속 시각, 개인 메시지 |
| `game_rounds` | 한 판: 시작·끝 시각, 멈춘 시각, 끝난 이유 |
| `player_round_states` | 학생별 판 상태: 목표 들이, 단계(idle/searching/in_match/done/away), 승패, 교환 수, 보급 상자 |
| `questions` / `question_attempts` | 계산 카드와 제출 기록(오답 유형 분류 포함) |
| `cards` | 물약 카드: 값(mL), 표기, 위치(hand/computer/supply/…), 주인, 보호 여부 |
| `matches` / `match_choices` / `exchanges` | 대결, 가위바위보 선택, 교환 기록 (요청 id로 중복 방지) |
| `supply_offers` | 보급 상자 |
| `game_events` | 기록(응원, 교환, 도착 등) |
| `rate_limits` | 함수 호출 횟수 제한 |
| `room_signals` / `player_signals` | 하트비트가 놓친 알림을 찾을 때 비교하는 버전 번호 (`room_activity`는 더 이상 쓰지 않음) |

### 보안

- 모든 표에 RLS를 켜고 `anon`/`authenticated`의 표 권한을 **모두 회수**했습니다. 표를 직접 읽거나 쓸 수 없습니다.
- 예외는 세 신호 표의 `select`뿐이며, 정책으로 "그 방의 학생/교사" 또는 "나 자신"만 읽을 수 있습니다. 신호 표에는 버전 번호만 있습니다.
- 모든 동작은 `SECURITY DEFINER` 함수를 거치며, 함수 안에서 `auth.uid()`로 학생/교사 자격을 확인합니다(`_my_player`, `_teacher_room`).
- 이름 길이·중복, 설정 범위, 덱 규칙, 참여 코드 조회·입장·하트비트 횟수 제한을 서버에서 검사합니다.
- 관리 키는 해시로만 저장되고, 다른 기기에서 방을 가져올 때(`claim_room`) 비교합니다.
- 개발 도구 함수는 `dev_mode`로 만든 방의 교사만 쓸 수 있습니다. `cleanup_expired_rooms`는 앱 사용자에게 실행 권한이 없습니다.

## 실시간 동기화 (`src/lib/live.ts`)

1. 상태를 바꾸는 함수는 마지막에 `realtime.send`로 작은 **비공개 Broadcast 신호**를 보냅니다. 주제는 `room:<방>`(방 전체), `act:<방>`(교사용 활동), `player:<학생>`(내 손패·대결) 세 가지이고, 방·학생 신호는 버전 번호도 함께 올립니다.
2. 학생은 `room`·`player`, 교사는 `act`, 전자칠판은 `room` 채널만 구독합니다. 구독 권한은 `realtime.messages` RLS 정책(`can_listen`: 방 참가자 / 교사 / 학생 본인)이 확인하므로 다른 학생의 신호는 받을 수 없습니다. 알림이 오면 **화면 함수(`student_view` 등)를 다시 불러옵니다**(60ms 묶음, 동시 요청 합치기). Broadcast는 테이블 변경 감시(postgres_changes)와 달리 알림마다 DB 권한 검사를 반복하지 않아 서버 부담이 작습니다.
3. 알림을 놓쳐도 되도록: 학생은 `heartbeat`가 버전을 돌려줘 비교하고, 화면 함수는 몇 초마다 다시 불러오며, 탭이 다시 보이거나 인터넷이 돌아오면 즉시 새로 고칩니다.
4. 모든 화면 함수는 `server_now`를 돌려주고, 클라이언트는 기기 시계와의 차이를 보정해 남은 시간을 그립니다.
5. 마감 시각(가위바위보, 교환, 게임 끝)이 지나면 클라이언트가 `tick`을 부르고, 서버가 자동 선택·건너뛰기·판 종료를 처리합니다. 다른 처리가 방 잠금을 쥐고 있으면 `tick`은 기다리지 않고 `busy`로 답하고, 클라이언트가 잠시 뒤 다시 부릅니다. 학생들의 하트비트도 잠금이 비어 있을 때 1초에 한 번쯤 정비(시간 초과, 연결 끊김, 대기 학생 짝 찾기)를 하므로 한 기기가 꺼져도 게임이 멈추지 않습니다.
6. **방 잠금을 짧게**: 같은 방의 상태 변경은 방 잠금으로 하나씩 처리합니다. 하트비트(학생마다 6초에 한 번)는 잠금 없이 접속 시각만 갱신하고, 학생 행동은 매번 전체 정비를 하지 않고 "게임 시간 종료"만 확인하므로 친구 찾기·가위바위보가 줄을 서지 않습니다.
7. **즉시 반응 화면**: "친구 만나기"를 누르면 바로 찾는 화면으로, 가위바위보는 고른 손을 바로 보여 주고 서버 응답이 오면 서버 상태를 따릅니다(실패하면 되돌림).

### 긴 지연에서 복구하기

- 학생·교사·칠판 조회, 하트비트, tick은 시도당 5초가 지나면 취소합니다. 네트워크 오류나 클라이언트 시간 초과 때 300~700ms 후 한 번 더 시도합니다. DB 시간 초과는 별도로 분류합니다. 행동 요청은 15초 뒤 대기를 끝내며 자동으로 재전송하지 않습니다.
- 교사 대시보드는 첫 신호부터 600ms 동안 알림을 모읍니다. 정비는 게임 중 별도 5초 주기 tick으로 처리합니다. 학생은 60ms 단위로 신호를 모으고 조회 중 받은 신호는 완료 뒤 한 번 더 반영합니다.
- 학생 화면은 지연 시각, 요청 종류, 소요 시간, 오류 분류만 다음 하트비트 성공 뒤 보냅니다. 서버는 인증한 학생과 방을 확인하고 학생당 30초에 한 번까지 저장합니다. `sync_delays`에는 RLS를 적용하고 직접 접근을 차단합니다. 교사 조회에 방별 최근 60건만 포함하며 방 삭제 시 함께 삭제합니다.

## 게임 시작 흐름

교사 화면이 `buildStartPayload`(src/lib/game/startPayload.ts)로 학생별 문제와 카드 덱을 만들고, `start_round`가 서버에서 **모든 규칙을 다시 검증**한 뒤 저장합니다
(문제 형식과 단위 칸, 답의 범위, 학생마다 카드 handSize장, 처음부터 미션이 완성된 학생이 없음, 카드 값 범위 등). 그사이 학생이 들어오거나 나가면 `PLAYERS_CHANGED`로 거절되고 화면이 한 번 다시 시도합니다.

## 프런트엔드

- Next.js 16 App Router, `cacheComponents` 사용. 동적 화면은 서버 컴포넌트가 `<Suspense>` 안에 클라이언트 컴포넌트를 둡니다.
- 디자인 토큰은 `src/app/globals.css`의 Tailwind `@theme` (나무색 #805438·#493226, 양피지 #FFF3DC, 금색 #E5B65A, 얼음 #B8D9ED, 밤하늘 #233D5B, 잎 #5AA876).
- 움직임 줄이기: 기기 설정 또는 앱 설정에 따라 CSS 애니메이션과 Motion 애니메이션을 모두 줄입니다.
- 소리: Web Audio로 합성, 기본 꺼짐, 첫 터치 후에만 재생, 교사가 잠글 수 있음.
