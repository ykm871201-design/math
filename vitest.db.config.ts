import { defineConfig } from "vitest/config";
import path from "node:path";

/** 로컬 Supabase(또는 테스트용 프로젝트)에 연결해 서버 RPC를 검증하는 통합 테스트 */
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/db/**/*.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
