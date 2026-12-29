# 눈보라 산장의 물약 대작전 – 양이 같은 카드, 모아! 모아!

초등학교 3학년 2학기 수학 **5단원 들이와 무게**(교과서 132~133쪽) 수업에서 쓰는 실시간 교실 웹게임입니다.
학생은 태블릿으로 **들이(L·mL)와 무게(kg·g)의 덧셈·뺄셈 계산 카드**를 풀고, 친구들과 만나 **가위바위보**로 물약 카드를 1:1로 바꾸면서
**내 답과 같은 양의 카드**(선생님이 2~5장 중에서 정함, 기본 5장)를 모아 눈보라 속 산장으로 돌아갑니다.
가위바위보에서 이겨도 **단위 바꾸기 문제**(예: `3 kg 200 g = □ g`)를 맞혀야 상대 카드를 가져올 수 있습니다(설정에서 끌 수 있음).

- 모둠 대결 · 개인 대결 · 혼자 연습하기(컴퓨터 숲속 친구들과, 게임 서버 없이 브라우저 안에서)
- 교사 대시보드(시작/멈춤/시간 추가/끝내기/공지/학생별 도움/모둠 짜기), 전자칠판 화면, 결과 리포트와 CSV
- 정답 판정·가위바위보·카드 교환·미션 완료는 모두 **서버(Supabase)에서 검증**합니다. 학생 기기는 다른 학생의 카드 값을 받지 않습니다.
- 그림(동물 12종, 물약, 산장, 눈 풍경)은 모두 이 프로젝트에서 새로 그린 SVG이며, 효과음과 배경 음악은 브라우저에서 직접 합성합니다(기본은 소리 꺼짐).

## Supabase 프로젝트 공유

다른 앱이 있는 프로젝트에는 [전용 스키마 설치 안내](docs/SETUP.md)를 먼저 확인하세요. 기존 배포는 별도 환경변수 없이 종전 데이터를 계속 사용합니다. 다른 앱을 포함한 전체 스키마의 권한을 변경하거나 인증 사용자를 일괄 정리하지 마세요.

## 바로 가기

| 문서 | 내용 |
| --- | --- |
| [docs/SETUP.md](docs/SETUP.md) | **배포 순서**: Supabase 프로젝트 만들기 → 마이그레이션 → Vercel 배포 (처음이라면 여기부터) |
| [docs/LOCAL_DEV.md](docs/LOCAL_DEV.md) | 내 컴퓨터에서 실행하기 (Docker로 로컬 Supabase) |
| [docs/TEACHER_GUIDE.md](docs/TEACHER_GUIDE.md) | 교사용 사용 설명서 (수업 흐름, 설정, 대시보드, 결과) |
| [docs/STUDENT_GUIDE.md](docs/STUDENT_GUIDE.md) | 학생용 안내 (칠판에 띄우거나 인쇄용) |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 구조, DB 설계, 보안(RLS·RPC), 실시간 동기화 |
| [docs/TESTING.md](docs/TESTING.md) | 자동 테스트와 개발·테스트 도구 |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | 문제 해결 |

## 화면 주소

| 주소 | 화면 |
| --- | --- |
| `/` | 첫 화면 (학생 참여 / 혼자 연습 / 선생님 / 게임 방법 / 설정) |
| `/join` | 6자리 참여 코드 입력 |
| `/play/[코드]` | 학생 게임 화면 (QR 코드가 여기로 연결) |
| `/practice` | 혼자 연습하기 (서버 없이 동작) |
| `/guide` | 게임 방법 |
| `/settings` | 소리·음악·움직임 줄이기·큰 글씨, 이 기기 기록 지우기 |
| `/teacher` | 선생님 공간 (내 게임방 목록, 다른 기기에서 가져오기) |
| `/teacher/create` | 게임방 만들기 |
| `/teacher/room/[id]` | 교사 대시보드 |
| `/teacher/room/[id]/display` | 전자칠판 화면 |
| `/teacher/room/[id]/results` | 결과 리포트 · CSV |

## 빠른 시작 (로컬)

```bash
npm install
```

```bash
npx supabase start
```

```bash
cp .env.example .env.local
```

`.env.local`에 `npx supabase status`가 보여 주는 API URL과 publishable(anon) 키를 넣은 뒤:

```bash
npm run dev
```

자세한 내용은 [docs/LOCAL_DEV.md](docs/LOCAL_DEV.md)를 보세요.

## 환경 변수

| 이름 | 설명 |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase 프로젝트 주소 (`https://xxxx.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase **publishable** 키 (`sb_publishable_...`) 또는 예전 anon 키 |

앱은 이 두 값만 사용합니다. **service_role / secret 키는 앱에 넣지 마세요.** 모든 권한 검사는 데이터베이스 함수와 RLS가 합니다.

## 명령어

| 명령 | 하는 일 |
| --- | --- |
| `npm run dev` | 개발 서버 |
| `npm run build` / `npm start` | 배포용 빌드 / 실행 |
| `npm run lint` / `npm run typecheck` | 코드 검사 / 타입 검사 |
| `npm test` | 게임 규칙 단위 테스트 (서버 필요 없음) |
| `npm run test:db` | DB 통합 테스트 (로컬 Supabase 필요) |
| `npm run test:e2e` | 여러 브라우저 동시 E2E 테스트 (로컬 Supabase 필요) |
| `npm run db:start` / `npm run db:reset` | 로컬 Supabase 켜기 / 마이그레이션 다시 적용 |

## 기술

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind CSS 4 · Motion · Lucide · qrcode.react ·
Supabase (Postgres, Realtime, 익명 로그인, RPC, RLS) · Vitest · Playwright · Vercel

## 개인정보와 기록 보관

- 학생은 이름(또는 별명)과 선택 번호만 입력합니다. 이메일·비밀번호는 받지 않습니다(익명 로그인).
- 게임방과 모든 기록의 보관 기간은 만든 날로부터 **14일**입니다. 기간이 지난 방은 더 이상 열리지 않고, 새 게임방이 만들어질 때 함께 정리됩니다(매일 정리하도록 예약하는 방법은 [docs/SETUP.md](docs/SETUP.md) 참고). 교사는 언제든 「선생님 공간」에서 바로 지울 수 있습니다.
- 학생 기기에는 마지막으로 들어간 방 정보와 화면 설정만 저장되며, 「설정 → 이 기기의 게임 기록 지우기」로 지울 수 있습니다.
