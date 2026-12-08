import { defineConfig, devices } from "@playwright/test";

// 여러 브라우저(교사·학생·전자칠판)를 동시에 띄우는 실제 흐름 테스트.
// 먼저 로컬 Supabase(npx supabase start)가 켜져 있어야 해요.
// E2E_BASE_URL을 주면 이미 떠 있는 서버(예: 배포 주소)를 그대로 사용해요.
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 240_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: { baseURL, trace: "off", ...devices["Desktop Chrome"] },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : { command: "npm run dev", url: baseURL, reuseExistingServer: true, timeout: 120_000 },
});
