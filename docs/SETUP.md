# 배포하기: Supabase + Vercel

처음 한 번만 하면 됩니다. 약 20분 걸립니다. 필요한 것: GitHub 계정, Supabase 계정, Vercel 계정(모두 무료 요금제로 가능).

---

## 먼저 기존 설치와 새 설치를 구분하세요

- **이미 수학 게임을 운영 중인 경우** 기존 프로젝트 설정과 `public`을 유지합니다. 이번 변경으로 이미 적용한 SQL을 다시 실행할 필요는 없습니다. 배포만으로 기존 게임 데이터나 권한을 변경하지 않습니다. 프로젝트에 기록된 버전이 저장소의 파일명과 다르면 일괄 db push를 하지 마세요.
- **다른 앱과 프로젝트를 공유하는 신규 설치**는 아래 전용 스키마 방법을 사용합니다. 같은 프로젝트에서 수학 게임의 두 버전을 동시에 운영하거나 이 절차로 기존 데이터를 이동하지 마세요.
- **새 전용 프로젝트**는 1단계부터 진행합니다. 기존 테이블이나 함수 이름과 충돌하면 설치가 중단됩니다. 다른 앱의 객체를 삭제해 해결하지 마세요.

### 공유 프로젝트에 처음 설치할 때

1. 저장소 루트에서 `node scripts/shared-install.mjs > math-install.sql`을 실행합니다. Windows PowerShell 5에서는 `node scripts/shared-install.mjs | Set-Content -Encoding UTF8 math-install.sql`을 사용하세요.
2. Supabase SQL Editor에서 생성된 파일 전체를 한 번 실행합니다. `math_game` 스키마가 이미 있으면 중단됩니다. 다른 앱의 테이블, 함수 실행 권한과 기본 권한은 그대로 유지됩니다.
3. Data API 설정의 Exposed schemas에 기존 항목을 유지하며 `math_game`을 **추가**합니다. 수학 앱 Vercel 환경변수에 `NEXT_PUBLIC_MATH_SCHEMA=math_game`을 설정하고 프로젝트 URL과 공개 키를 지정합니다. 재배포 후 방 생성과 입장을 확인하세요. 앱의 실시간 채널도 이 설정에 맞춰 전용 접두사를 사용합니다.
4. 아래 1~2단계는 건너뛰고 3단계부터 진행합니다. 익명 로그인 한도는 프로젝트 내 앱이 공유합니다. 운영 중인 프로젝트에서 데이터베이스 초기화나 인증 사용자 일괄 삭제를 하지 마세요.

추후 전용 스키마를 업데이트할 때는 변경분만 검토해 `math_game` 대상으로 적용하세요. 기존 `public` 대상 파일을 그대로 실행하거나 최초 설치 SQL을 재실행하지 마세요. 격리 검증용 `tests/isolation/run.sh`는 일회용 GitHub 호스팅 러너에서만 사용합니다.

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
