# 내 컴퓨터에서 실행하기

## 준비물

- Node.js 20 이상 (22 권장)
- Docker Desktop (로컬 Supabase를 띄울 때 필요)

## 1. 설치

```bash
npm install
```

## 2. 로컬 Supabase 켜기

```bash
npx supabase start
```

처음에는 이미지를 내려받느라 몇 분 걸립니다. 끝나면 `supabase/migrations/`가 자동으로 적용되고,
익명 로그인도 `supabase/config.jsonc`에서 이미 켜져 있습니다.

주소와 키 확인:

```bash
npx supabase status
```

## 3. 환경 변수

```bash
cp .env.example .env.local
```

`.env.local`을 열어 다음처럼 바꿉니다.

```
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=(supabase status의 Publishable key 또는 anon key)
```

## 4. 개발 서버

```bash
npm run dev
```

<http://localhost:3000> 을 엽니다. 같은 와이파이의 태블릿에서 시험하려면 컴퓨터의 내부 IP(예: `http://192.168.0.10:3000`)로 접속하세요.
이때 `.env.local`의 Supabase 주소도 `127.0.0.1` 대신 같은 내부 IP로 바꿔야 태블릿에서 서버에 닿습니다.

## 자주 쓰는 명령

| 명령 | 하는 일 |
| --- | --- |
| `npm run db:reset` | 로컬 DB를 지우고 마이그레이션을 다시 적용 |
| `npx supabase stop` | 로컬 Supabase 끄기 |
| `npm run build && npm start` | 배포와 같은 방식으로 실행 |
| `npm run lint` · `npm run typecheck` | 코드·타입 검사 |

로컬 Supabase Studio(<http://127.0.0.1:54323>)에서 표와 데이터를 직접 볼 수 있습니다.

## 폴더 구조

```
src/
  app/                  화면(라우트). 동적 화면은 서버 컴포넌트가 클라이언트 컴포넌트를 감쌉니다.
  components/
    art/                직접 그린 SVG (동물 12종, 물약, 가위바위보 손, 눈 풍경·산장)
    game/               물약 카드, 계산 카드·답 입력, 가위바위보, 교환 선택
    student/            학생 게임 화면
    teacher/            교사 대시보드, 모둠 짜기, 학생 보드, 개발 도구, 전자칠판, 결과
    ui/                 공통 버튼·모달·토스트·전체 화면 등
  lib/
    game/               게임 규칙(문제·덱 생성, 판정, 순위, 힌트, 오답 분류, 연습 엔진) — 서버와 같은 규칙
    supabase/           클라이언트, RPC 호출, 오류 문구
    live.ts             실시간 신호 구독 + 다시 불러오기 + 서버 시간 맞추기
    sound.ts            합성 효과음·배경 음악
supabase/migrations/    DB 스키마, RLS, RPC
tests/unit|db|e2e/      단위 / DB 통합 / 여러 브라우저 E2E 테스트
```
