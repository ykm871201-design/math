import { describe, expect, it } from "vitest";
import { unlockedHintCount } from "@/lib/game/hints";
import { allCards, answerSupply, closeSupply, newPracticeGame, openSupply, submitPracticeAnswer } from "@/lib/game/practice";
import { mulberry32 } from "@/lib/game/random";
import { rankTeams } from "@/lib/game/ranking";
import { ERROR_TEXT } from "@/lib/supabase/errors";

describe("리뷰 5차", () => {
  it("힌트 기능이 꺼져 있으면 오답이 쌓여도 교사가 열어 준 개수만 해금된다", () => {
    expect(unlockedHintCount(4, 0, false)).toBe(0);
    expect(unlockedHintCount(4, 1, false)).toBe(1);
    expect(unlockedHintCount(4, 2, false)).toBe(2);
    expect(unlockedHintCount(4, 5, false)).toBe(3);
    // 힌트 켜짐(기본값)은 기존과 같이 오답 횟수에 따라 자동 해금
    expect(unlockedHintCount(2, 0)).toBe(1);
    expect(unlockedHintCount(4, 1, true)).toBe(3);
  });

  it("혼자 연습 모드에서 보급 상자(문제·선택 단계)를 닫으면 사용 횟수와 카드가 보존된다", () => {
    const rng = mulberry32(501);
    let s = newPracticeGame("normal", rng, { handSize: 3, measure: "volume" });
    s = submitPracticeAnswer(s, s.question.kind === "add" ? s.question.a + s.question.b : s.question.a - s.question.b);
    s = { ...s, loseStreak: 3 };
    const beforeTotal = allCards(s).length;

    // 1) 문제 단계에서 닫기
    const qState = openSupply(s, rng);
    expect(qState.phase).toBe("supply_question");
    const closedQ = closeSupply(qState);
    expect(closedQ.phase).toBe("ready");
    expect(closedQ.supplyQuestion).toBeNull();
    expect(closedQ.supplyUses).toBe(0);
    expect(allCards(closedQ)).toHaveLength(beforeTotal);

    // 2) 선택 단계에서 닫기
    const pickState = answerSupply(qState, qState.supplyQuestion!.value, rng);
    expect(pickState.phase).toBe("supply_pick");
    const closedPick = closeSupply(pickState);
    expect(closedPick.phase).toBe("ready");
    expect(closedPick.supplyOffer).toEqual([]);
    expect(closedPick.supplyUses).toBe(0);
  });

  it("모둠 순위 계산은 away(비활성) 학생을 제외한 참가자 기준으로 서버 승리 판정과 일치한다", () => {
    const teams = [
      { id: "a", name: "여우" },
      { id: "b", name: "토끼" },
    ];
    // A 모둠: 1명 완료 + 2명 away(비활성), B 모둠: 2명 완료 + 1명 미완료
    const players = [
      { id: "a1", teamId: "a", missionCompleted: true, completedAt: "2026-12-11T00:01:00Z", matchingCards: 2, active: true },
      { id: "a2", teamId: "a", missionCompleted: false, completedAt: null, matchingCards: 0, active: false },
      { id: "a3", teamId: "a", missionCompleted: false, completedAt: null, matchingCards: 0, active: false },
      { id: "b1", teamId: "b", missionCompleted: true, completedAt: "2026-12-11T00:01:10Z", matchingCards: 2, active: true },
      { id: "b2", teamId: "b", missionCompleted: true, completedAt: "2026-12-11T00:01:20Z", matchingCards: 2, active: true },
      { id: "b3", teamId: "b", missionCompleted: false, completedAt: null, matchingCards: 1, active: true },
    ];
    const ranked = rankTeams(teams, players, "all", 2);
    expect(ranked[0].teamId).toBe("a");
    expect(ranked[0].completed).toBe(1);
    expect(ranked[0].members).toBe(1);
    expect(ranked[1].teamId).toBe("b");
  });

  it("공지 길이 안내가 1~80글자 규칙과 일치한다", () => {
    expect(ERROR_TEXT.BAD_MESSAGE).toContain("80");
  });
});
