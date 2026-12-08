import { describe, expect, it } from "vitest";
import {
  allCards,
  answerSupply,
  canClaimMission,
  chooseRps,
  claimMission,
  continueAfterLoss,
  exchangeCards,
  findOpponent,
  newPracticeGame,
  openSupply,
  pickSupplyCard,
  skipExchange,
  submitPracticeAnswer,
  toggleProtect,
  type PracticeState,
} from "@/lib/game/practice";
import { mulberry32 } from "@/lib/game/random";
import { RPS_CHOICES } from "@/lib/game/rps";

function cardIds(s: PracticeState) {
  return allCards(s)
    .map((c) => c.id)
    .sort();
}

describe("개인 연습 모드", () => {
  it("정답 판정 후 대결을 시작할 수 있다", () => {
    let s = newPracticeGame("normal", mulberry32(1));
    expect(s.phase).toBe("question");
    s = submitPracticeAnswer(s, s.target + 100);
    expect(s.phase).toBe("question");
    expect(s.wrongAttempts).toBe(1);
    s = submitPracticeAnswer(s, s.target);
    expect(s.phase).toBe("ready");
  });

  it("끝까지 플레이해도 카드가 사라지거나 복제되지 않고 미션을 완료할 수 있다", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rng = mulberry32(seed);
      let s = newPracticeGame("mixed", rng);
      s = submitPracticeAnswer(s, s.target);
      const initialCount = allCards(s).length;
      for (let turn = 0; turn < 400 && s.phase !== "complete"; turn++) {
        if (canClaimMission(s)) {
          s = claimMission(s);
          break;
        }
        if (s.phase === "lost") {
          s = continueAfterLoss(s);
          continue;
        }
        const withSupply = openSupply(s, rng);
        if (withSupply.phase === "supply_question") {
          s = answerSupply(withSupply, withSupply.supplyQuestion!.value, rng);
          const good = s.supplyOffer.find((c) => c.value === s.target)!;
          const give = s.hand.find((c) => c.value !== s.target) ?? s.hand[0];
          s = pickSupplyCard(s, good.id, give.id);
          continue;
        }
        s = findOpponent(s, rng);
        expect(s.phase).toBe("rps");
        s = chooseRps(s, RPS_CHOICES[Math.floor(rng() * 3)], rng);
        if (s.phase === "won") {
          const opp = s.computers.find((c) => c.id === s.opponentId)!;
          const want = opp.hand.find((c) => c.value === s.target);
          const give = s.hand.find((c) => c.value !== s.target);
          s = want && give ? exchangeCards(s, want.id, give.id, rng) : skipExchange(s, rng);
        }
        // 보존 검사: 모든 카드 ID가 유일
        const ids = cardIds(s);
        expect(new Set(ids).size).toBe(ids.length);
        expect(s.hand).toHaveLength(2);
        for (const c of s.computers) expect(c.hand).toHaveLength(2);
      }
      expect(s.phase).toBe("complete");
      expect(allCards(s).length).toBeGreaterThanOrEqual(initialCount);
    }
  });

  it("보호한 카드는 컴퓨터에게 빼앗기지 않는다", () => {
    const rng = mulberry32(99);
    let s = newPracticeGame("easy", rng);
    s = submitPracticeAnswer(s, s.target);
    // 목표 카드 1장을 강제로 손에 넣고 보호
    const targetCard = allCards(s).find((c) => c.value === s.target && !s.hand.includes(c))!;
    const owner = s.computers.find((c) => c.hand.some((h) => h.id === targetCard.id));
    if (owner) {
      const mine = s.hand[0];
      s = {
        ...s,
        hand: [targetCard, s.hand[1]],
        computers: s.computers.map((c) => (c.id === owner.id ? { ...c, hand: c.hand.map((h) => (h.id === targetCard.id ? mine : h)) } : c)),
      };
    } else {
      s = { ...s, hand: [targetCard, s.hand[1]], supply: [...s.supply.filter((c) => c.id !== targetCard.id), s.hand[0]] };
    }
    s = toggleProtect(s, targetCard.id);
    expect(s.hand[0].protected).toBe(true);
    // 다른 카드는 보호 불가
    const other = s.hand[1];
    if (other.value !== s.target) expect(toggleProtect(s, other.id).hand[1].protected).toBeFalsy();
    for (let i = 0; i < 200; i++) {
      const before = s;
      s = findOpponent(s, rng);
      s = chooseRps(s, "rock", rng);
      if (s.phase === "lost") {
        expect(s.hand.some((c) => c.id === targetCard.id)).toBe(true);
        s = continueAfterLoss(s);
      } else if (s.phase === "won") s = skipExchange(s, rng);
      if (s === before) break;
    }
  });

  it("보급 상자는 목표와 다른 카드를 고르면 다시 고르게 한다", () => {
    const rng = mulberry32(5);
    let s = newPracticeGame("easy", rng);
    s = submitPracticeAnswer(s, s.target);
    s = { ...s, loseStreak: 3 };
    s = openSupply(s, rng);
    expect(s.phase).toBe("supply_question");
    s = answerSupply(s, s.supplyQuestion!.value + 1, rng);
    expect(s.phase).toBe("supply_question");
    s = answerSupply(s, s.supplyQuestion!.value, rng);
    expect(s.phase).toBe("supply_pick");
    expect(s.supplyOffer).toHaveLength(3);
    expect(s.supplyOffer.filter((c) => c.value === s.target).length).toBeGreaterThanOrEqual(1);
    const wrong = s.supplyOffer.find((c) => c.value !== s.target)!;
    const s2 = pickSupplyCard(s, wrong.id, s.hand[0].id);
    expect(s2.phase).toBe("supply_pick");
  });
});
