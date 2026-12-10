import { describe, expect, it } from "vitest";
import { MAX_TEAMS, balancedTeamSizes } from "@/lib/game/teams";
import { SETTING_LIMITS } from "@/lib/game/settings";
import { ERROR_TEXT } from "@/lib/supabase/errors";

describe("리뷰 4차", () => {
  it("최대 인원·가장 작은 모둠 크기로 나눠도 모둠 수가 서버 상한(MAX_TEAMS) 안에 든다", () => {
    const [, maxPlayers] = SETTING_LIMITS.maxPlayers;
    const [minSize] = SETTING_LIMITS.teamSize;
    for (let n = 1; n <= maxPlayers; n++) {
      expect(balancedTeamSizes(n, minSize).length).toBeLessThanOrEqual(MAX_TEAMS);
    }
    // 예전 상한(12)으로는 25명 2인 모둠부터 거절되었다
    expect(balancedTeamSizes(25, 2).length).toBe(13);
  });

  it("안내 문구가 서버 규칙과 맞다", () => {
    // 재접속 유예 기본 90초 (30초가 아님)
    expect(ERROR_TEXT.TAKEOVER_WAIT).not.toContain("30초");
    // add_time 은 10~900초
    expect(ERROR_TEXT.BAD_TIME).toContain("10초");
    expect(ERROR_TEXT.BAD_TIME).toContain("15분");
  });
});
