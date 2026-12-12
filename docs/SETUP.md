# 배포하기: Supabase + Vercel

처음 한 번만 하면 됩니다. 약 20분 걸립니다. 필요한 것: GitHub 계정, Supabase 계정, Vercel 계정(모두 무료 요금제로 가능).

---

## 1단계. Supabase 프로젝트 만들기

1. <https://supabase.com/dashboard> 에서 **New project**를 누릅니다.
2. 이름(예: `potion-game`), 데이터베이스 비밀번호, 지역(**Northeast Asia (Seoul)** 권장)을 정하고 만듭니다.
3. 만들어지면 **Project Settings → API Keys** 에서 두 값을 적어 둡니다.
   - **Project URL** (`https://xxxx.supabase.co`) — Project Settings → Data API 또는 Connect 버튼에서도 볼 수 있어요.
   - **Publishable key** (`sb_publishable_...`). 예전 프로젝트라면 `anon` `public` 키를 써도 됩니다.
   - `service_role` / `secret` 키는 **필요 없습니다.** 어디에도 넣지 마세요.

## 2단계. 데이터베이스 만들기 (마이그레이션 적용)

`supabase/migrations/` 폴더의 SQL 파일들이 표, 보안 규칙(RLS), 게임 함수(RPC)를 모두 만듭니다. 두 방법 중 하나를 고르세요.

기존 설치에서 `20261212000100_review_round5.sql`까지 적용했다면 `20261212000200_classroom_sync.sql`만 추가로 적용하고 웹앱을 배포하세요. 수업 중에는 배포를 피하고, 배포 후 교사와 학생 화면을 새로 열어 주세요. 대시보드에 **학생 연결 기록**이 보이면 새 조회 함수와 웹앱이 연결된 것입니다.

### 방법 A — Supabase CLI (권장)

```bash
npx supabase login
```

```bash
npx supabase link --project-ref 프로젝트ref
```

```bash
npx supabase db push
```

`프로젝트ref`는 프로젝트 주소 `https://프로젝트ref.supabase.co`의 앞부분입니다.

### 방법 B — 대시보드의 SQL Editor

1. 대시보드 왼쪽 **SQL Editor**를 엽니다.
2. `supabase/migrations/` 파일을 **이름 순서대로** 하나씩 열어 내용을 붙여 넣고 **Run** 합니다.
   `..._schema.sql`부터 `..._dev_and_grants.sql` 이후의 모든 파일까지 적용합니다.
3. 마지막 파일까지 오류 없이 끝나면 완료입니다.

## 3단계. 익명 로그인 켜기 (꼭 필요)

학생과 교사는 이메일 없이 **익명 로그인**으로 들어옵니다.

1. **Authentication → Sign In / Providers** (또는 Authentication → Settings)에서
   **Allow anonymous sign-ins** 를 켜고 저장합니다.
2. **Authentication → Rate Limits** 에서 **anonymous sign-ins per hour** 값을 올립니다.
   학교는 보통 모든 태블릿이 **같은 인터넷 주소(IP)** 로 나가기 때문에, 기본값(시간당 30회)이면 한 반이 동시에 들어올 때 막힐 수 있어요.
   **300 이상**을 권장합니다. (한 번 로그인한 기기는 다시 로그인하지 않으므로 하루 수업 수 × 학생 수 정도면 충분합니다.)

## 4단계. 실시간(Realtime) 확인

실시간 알림은 **비공개 Broadcast** 채널을 씁니다. 마이그레이션이 신호를 보내는 함수와 구독 권한 정책(`realtime.messages`의 `potion_listen`)을 자동으로 만듭니다. 따로 켤 표는 없습니다.
**Realtime → Settings** 에서 "Allow public access"를 꺼도(비공개 채널만 허용) 앱은 그대로 동작합니다.
(실시간 연결이 잠시 끊겨도 앱은 몇 초마다 스스로 새로 고치므로 게임은 계속됩니다.)

## 5단계. (선택) 오래된 기록 매일 정리

게임방은 만든 지 14일이 지나면 열리지 않고, 새 방이 만들어질 때 조금씩 지워집니다. 매일 깨끗이 지우려면:

1. **Database → Extensions**(또는 Integrations → Cron)에서 `pg_cron`을 켭니다.
2. SQL Editor에서 한 번 실행합니다.

```sql
select cron.schedule('cleanup-potion-rooms', '17 3 * * *', $$select public.cleanup_expired_rooms()$$);
```

## 6단계. GitHub에 코드 올리기

이 저장소를 본인 GitHub 계정에 올려 둡니다(이미 올라가 있으면 건너뜁니다).

## 7단계. Vercel 배포

1. <https://vercel.com/new> 에서 GitHub 저장소를 **Import** 합니다. Framework Preset은 자동으로 **Next.js**가 잡힙니다.
2. **Environment Variables** 에 두 개를 넣습니다.

   | Name | Value |
   | --- | --- |
   | `NEXT_PUBLIC_SUPABASE_URL` | 1단계의 Project URL |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | 1단계의 Publishable key |

3. **Deploy** 를 누릅니다. 2~3분 뒤 `https://프로젝트이름.vercel.app` 주소가 생깁니다.
4. 환경 변수를 나중에 바꿨다면 **Deployments → Redeploy** 를 해야 적용됩니다(`NEXT_PUBLIC_` 값은 빌드할 때 들어가기 때문).

## 8단계. 확인

1. 배포 주소에서 **선생님 → 게임방 만들기**. 「개발·테스트 도구 켜기」를 켜고 만들어 보세요.
2. 대시보드의 **가상 학생 추가 → 게임 시작! → 가상 학생 자동 진행 시작** 으로 혼자서도 한 판을 돌려 볼 수 있어요.
3. 휴대폰으로 QR 코드를 찍어 학생으로 들어가 보세요.
4. 화면에 「서버 연결 설정이 필요해요」가 보이면 7단계 환경 변수를 확인하고 Redeploy 하세요.

문제가 생기면 [TROUBLESHOOTING.md](TROUBLESHOOTING.md)를 보세요.
