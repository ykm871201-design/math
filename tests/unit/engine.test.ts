import { describe, expect, it } from "vitest";
import { formatVolume, fromParts, josa, measureOf, parseLmlAnswer, parseMlAnswer, toParts, type VolumeFormat } from "@/lib/game/volume";
import {
  computeAnswer,
  generateCalcQuestion,
  generateConvertQuestion,
  isValidMainQuestion,
  needsRegroup,
  questionSignature,
  questionText,
  type Difficulty,
} from "@/lib/game/questions";
import { cardMatches, clampHandSize, createRoundDeal, fallbackValue, isHandComplete, matchCount, targetOf, validateDeal } from "@/lib/game/deck";
import { mulberry32 } from "@/lib/game/random";
import { judgeRps, RPS_CHOICES, computerChoice } from "@/lib/game/rps";
import { assignTeams, balancedTeamSizes } from "@/lib/game/teams";
import { rankIndividuals, rankTeams } from "@/lib/game/ranking";
import { classifyAnswer } from "@/lib/game/errors";
import { hintsFor, unlockedHintCount } from "@/lib/game/hints";
import { clampSettings, DEFAULT_SETTINGS } from "@/lib/game/settings";

describe("들이 단위 변환", () => {
  it("L와 mL를 정규화한다", () => {
    expect(toParts(1800)).toEqual({ l: 1, ml: 800 });
    expect(toParts(3000)).toEqual({ l: 3, ml: 0 });
    expect(toParts(800)).toEqual({ l: 0, ml: 800 });
    expect(fromParts(4, 500)).toBe(4500);
  });
  it("표기 형식만 다르게 보여 준다", () => {
    expect(formatVolume(1800, "lml")).toBe("1 L 800 mL");
    expect(formatVolume(1800, "ml")).toBe("1800 mL");
    expect(formatVolume(2000, "lml")).toBe("2 L");
    expect(formatVolume(500, "lml")).toBe("500 mL");
  });
  it("정수가 아닌 값을 거부한다", () => {
    expect(() => toParts(1.5)).toThrow();
    expect(() => toParts(-100)).toThrow();
  });
  it("답 입력을 해석한다", () => {
    expect(parseLmlAnswer("1", "800")).toEqual({ ok: true, totalMl: 1800 });
    expect(parseLmlAnswer("", "800")).toEqual({ ok: true, totalMl: 800 });
    expect(parseLmlAnswer("1", "1800")).toEqual({ ok: false, reason: "ml_overflow" });
    expect(parseLmlAnswer("", "")).toEqual({ ok: false, reason: "empty" });
    expect(parseLmlAnswer("1.5", "0")).toEqual({ ok: false, reason: "not_number" });
    expect(parseMlAnswer("1800")).toEqual({ ok: true, totalMl: 1800 });
    expect(parseMlAnswer("-3")).toEqual({ ok: false, reason: "not_number" });
  });
});

describe("들이의 덧셈과 뺄셈", () => {
  it("교과서 예시를 계산한다", () => {
    expect(computeAnswer("sub", 4500, 2700)).toBe(1800);
    expect(computeAnswer("add", 2700, 1600)).toBe(4300);
    expect(computeAnswer("add", 4500, 2800)).toBe(7300);
    expect(computeAnswer("sub", 7100, 3650)).toBe(3450);
    expect(needsRegroup({ kind: "sub", a: 4500, b: 2700 })).toBe(true);
    expect(needsRegroup({ kind: "add", a: 2300, b: 1200 })).toBe(false);
  });
  it("문제 문장을 만든다", () => {
    expect(questionText({ kind: "sub", a: 4500, b: 2700, aFormat: "lml", bFormat: "lml" })).toBe("4 L 500 mL − 2 L 700 mL");
    expect(questionText({ kind: "add", a: 4500, b: 2800, aFormat: "ml", bFormat: "lml" })).toBe("4500 mL + 2 L 800 mL");
  });
});

describe("문제 생성", () => {
  const diffs: Difficulty[] = ["easy", "normal", "hard", "mixed"];
  for (const d of diffs) {
    it(`${d}: 범위·정수·난이도 규칙을 지킨다 (2000문제)`, () => {
      const rng = mulberry32(42);
      for (let i = 0; i < 2000; i++) {
        const q = generateCalcQuestion(rng, { difficulty: d });
        expect(isValidMainQuestion(q)).toBe(true);
        expect(q.answer).toBeGreaterThanOrEqual(1000);
        expect(q.answer).toBeLessThanOrEqual(9900);
        expect(q.a % 100).toBe(0);
        expect(q.b % 100).toBe(0);
        if (q.level === "easy") expect(needsRegroup(q)).toBe(false);
        else expect(needsRegroup(q)).toBe(true);
        if (q.level !== "hard") expect([q.aFormat, q.bFormat]).toEqual(["lml", "lml"]);
        else expect(q.aFormat === "ml" || q.bFormat === "ml").toBe(true);
      }
    });
  }
  it("10 mL 단위 문제도 만들 수 있다", () => {
    const rng = mulberry32(7);
    let seenNon100 = false;
    for (let i = 0; i < 500; i++) {
      const q = generateCalcQuestion(rng, { difficulty: "mixed", step: 10 });
      expect(isValidMainQuestion(q, 10)).toBe(true);
      if (q.a % 100 !== 0 || q.b % 100 !== 0) seenNon100 = true;
    }
    expect(seenNon100).toBe(true);
  });
  it("같은 문제가 지나치게 반복되지 않는다", () => {
    const rng = mulberry32(3);
    const sigs = new Set<string>();
    for (let i = 0; i < 30; i++) {
      const q = generateCalcQuestion(rng, { difficulty: "normal", avoidSignatures: sigs });
      expect(sigs.has(questionSignature(q))).toBe(false);
      sigs.add(questionSignature(q));
    }
  });
  it("단위 변환 문제", () => {
    const rng = mulberry32(5);
    for (let i = 0; i < 200; i++) {
      const q = generateConvertQuestion(rng);
      expect(q.value).toBeGreaterThanOrEqual(1100);
      expect(q.value).toBeLessThanOrEqual(9900);
    }
  });
});

describe("카드 생성 및 배부", () => {
  const key = (c: { value: number; format: VolumeFormat }) => `${measureOf(c.format)}:${c.value}`;
  for (const [handSize, measure] of [[2, "volume"], [5, "volume"], [5, "mixed"], [3, "weight"], [4, "mixed"]] as const) {
    for (const n of [2, 3, 5, 12, 20, 30]) {
      it(`${n}명 · ${handSize}장 · ${measure}: 덱 규칙을 지킨다 (여러 시드)`, () => {
        for (let seed = 1; seed <= 15; seed++) {
          const players = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, teamId: `t${i % 4}` }));
          const deal = createRoundDeal(players, mulberry32(seed * 101 + n), { difficulty: "mixed", handSize, measure });
          expect(deal.handSize).toBe(handSize);
          const v = validateDeal(players, deal);
          expect(v.errors).toEqual([]);
          // 배부 카드 = handSize × N장
          const hands = Object.values(deal.hands).flat();
          expect(hands.length).toBe(handSize * n);
          for (const p of players) {
            expect(deal.hands[p.id]).toHaveLength(handSize);
            // 처음부터 완료된 학생 없음
            expect(isHandComplete(deal.hands[p.id], targetOf(deal.questions[p.id]), handSize)).toBe(false);
            // 문제와 카드의 단위가 맞음
            if (measure !== "mixed") expect(deal.questions[p.id].measure).toBe(measure);
          }
          // 손패의 (단위, 값) multiset = 목표 × handSize
          const handKeys = hands.map(key).sort();
          const targetKeys = players.flatMap((p) => Array.from({ length: handSize }, () => `${deal.questions[p.id].measure}:${deal.questions[p.id].answer}`)).sort();
          expect(handKeys).toEqual(targetKeys);
          // 목표마다 큰 단위/작은 단위 두 표기가 모두 존재
          for (const p of players) {
            const t = targetOf(deal.questions[p.id]);
            const formats = new Set(hands.filter((c) => cardMatches(c, t)).map((c) => c.format));
            expect(formats.size).toBe(2);
          }
          // 예비 카드: 학생 수 이상 + 헷갈리는 카드
          expect(deal.reserve.length).toBeGreaterThanOrEqual(n + 4);
        }
      });
    }
  }
  it("숫자가 같아도 단위가 다르면 같은 카드가 아니다", () => {
    const t = { value: 1800, measure: "weight" } as const;
    expect(cardMatches({ value: 1800, format: "g" }, t)).toBe(true);
    expect(cardMatches({ value: 1800, format: "kgg" }, t)).toBe(true);
    expect(cardMatches({ value: 1800, format: "ml" }, t)).toBe(false);
    expect(matchCount([{ value: 1800, format: "g" }, { value: 1800, format: "lml" }], t)).toBe(1);
  });
  it("1명(연습)도 배부할 수 있다", () => {
    for (const handSize of [2, 5]) {
      const deal = createRoundDeal([{ id: "me" }], mulberry32(handSize), { difficulty: "easy", handSize, measure: "mixed" });
      expect(validateDeal([{ id: "me" }], deal).ok).toBe(true);
      expect(isHandComplete(deal.hands.me, targetOf(deal.questions.me), handSize)).toBe(false);
    }
  });
  it("손패 수는 2~5장으로 제한된다", () => {
    expect(clampHandSize(1)).toBe(2);
    expect(clampHandSize(9)).toBe(5);
    expect(clampHandSize(Number.NaN)).toBe(5);
  });
});

describe("가위바위보", () => {
  it("모든 조합을 판정한다", () => {
    expect(judgeRps("rock", "scissors")).toBe("a");
    expect(judgeRps("scissors", "paper")).toBe("a");
    expect(judgeRps("paper", "rock")).toBe("a");
    expect(judgeRps("scissors", "rock")).toBe("b");
    for (const c of RPS_CHOICES) expect(judgeRps(c, c)).toBe("draw");
  });
  it("컴퓨터 선택은 고르게 분포한다", () => {
    const counts: Record<string, number> = { rock: 0, paper: 0, scissors: 0 };
    for (let i = 0; i < 3000; i++) counts[computerChoice()]++;
    for (const v of Object.values(counts)) expect(v).toBeGreaterThan(800);
  });
});

describe("모둠 편성", () => {
  it("인원 차이를 최소화한다", () => {
    expect(balancedTeamSizes(19, 4)).toEqual([4, 4, 4, 4, 3]);
    expect(balancedTeamSizes(10, 4)).toEqual([4, 3, 3]);
    expect(balancedTeamSizes(30, 4)).toEqual([4, 4, 4, 4, 4, 4, 3, 3]);
    expect(balancedTeamSizes(5, 6)).toEqual([5]);
    expect(balancedTeamSizes(0, 4)).toEqual([]);
    for (let n = 1; n <= 40; n++) {
      for (let s = 2; s <= 6; s++) {
        const sizes = balancedTeamSizes(n, s);
        expect(sizes.reduce((a, b) => a + b, 0)).toBe(n);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        expect(Math.max(...sizes)).toBeLessThanOrEqual(s);
      }
    }
  });
  it("모든 학생을 정확히 한 번씩 배정한다", () => {
    const ids = Array.from({ length: 19 }, (_, i) => i);
    const teams = assignTeams(ids, 4, "random", mulberry32(9));
    expect(teams.flat().sort((a, b) => a - b)).toEqual(ids);
    expect(assignTeams(ids, 4, "join_order", mulberry32(9))[0]).toEqual([0, 1, 2, 3]);
  });
});

describe("순위", () => {
  it("개인전: 완료 여부 → 완료 시간 → 목표 카드 수, 공동 순위", () => {
    const r = rankIndividuals([
      { id: "a", missionCompleted: false, matchingCards: 1 },
      { id: "b", missionCompleted: true, completedAt: 2000, matchingCards: 2 },
      { id: "c", missionCompleted: true, completedAt: 1000, matchingCards: 2 },
      { id: "d", missionCompleted: false, matchingCards: 1 },
      { id: "e", missionCompleted: false, matchingCards: 0 },
    ]);
    expect(r.map((x) => [x.id, x.rank])).toEqual([
      ["c", 1],
      ["b", 2],
      ["a", 3],
      ["d", 3],
      ["e", 5],
    ]);
  });
  it("모둠전: 모두 완료한 모둠 우선, 그다음 완료 비율·카드 비율", () => {
    const teams = [
      { id: "t1", name: "여우" },
      { id: "t2", name: "토끼" },
      { id: "t3", name: "곰" },
    ];
    const players = [
      { id: "1", teamId: "t1", missionCompleted: true, completedAt: 50, matchingCards: 2 },
      { id: "2", teamId: "t1", missionCompleted: false, matchingCards: 1 },
      { id: "3", teamId: "t2", missionCompleted: true, completedAt: 100, matchingCards: 2 },
      { id: "4", teamId: "t2", missionCompleted: true, completedAt: 300, matchingCards: 2 },
      { id: "5", teamId: "t3", missionCompleted: true, completedAt: 10, matchingCards: 2 },
      { id: "6", teamId: "t3", missionCompleted: false, matchingCards: 1 },
    ];
    const r = rankTeams(teams, players, "all");
    expect(r.map((x) => [x.teamId, x.rank])).toEqual([
      ["t2", 1],
      ["t1", 2],
      ["t3", 2],
    ]);
    const ratio = rankTeams(teams, [...players, { id: "7", teamId: "t1", missionCompleted: true, completedAt: 70, matchingCards: 2 }], "ratio");
    expect(ratio[0].teamId).toBe("t2");
    expect(ratio[1].teamId).toBe("t1"); // 2/3 > 1/2
  });
});

describe("오답 분류와 힌트", () => {
  it("오답 유형을 분류한다", () => {
    const q = { kind: "sub" as const, a: 4500, b: 2700 };
    expect(classifyAnswer(q, 1800)).toBe("correct");
    expect(classifyAnswer(q, 2800)).toBe("regroup");
    expect(classifyAnswer(q, 7200)).toBe("operation");
    expect(classifyAnswer(q, 1080)).toBe("unit");
    expect(classifyAnswer(q, 1500)).toBe("calc");
  });
  it("힌트는 정답 숫자를 직접 알려 주지 않는다", () => {
    const rng = mulberry32(11);
    for (let i = 0; i < 300; i++) {
      const q = generateCalcQuestion(rng, { difficulty: "mixed" });
      const hints = hintsFor(q);
      expect(hints).toHaveLength(3);
      if (q.answer % 1000 === 0) continue; // "1 L" 처럼 짧은 값은 일반 문장과 겹칠 수 있음
      const ans = formatVolume(q.answer, "lml");
      for (const h of hints) expect(h.includes(ans)).toBe(false);
    }
    expect(unlockedHintCount(0, 0)).toBe(0);
    expect(unlockedHintCount(2, 0)).toBe(1);
    expect(unlockedHintCount(5, 0)).toBe(3);
    expect(unlockedHintCount(0, 2)).toBe(2);
  });
});

describe("설정", () => {
  it("범위를 벗어난 설정을 보정한다", () => {
    const s = clampSettings({ maxPlayers: 999, teamSize: 1, rpsSeconds: Number.NaN });
    expect(s.maxPlayers).toBe(40);
    expect(s.teamSize).toBe(2);
    expect(s.rpsSeconds).toBe(DEFAULT_SETTINGS.rpsSeconds);
  });
});

describe("무게(kg·g) 표기와 조사", () => {
  it("kg·g를 L·mL와 같은 규칙으로 표기한다", () => {
    expect(formatVolume(1800, "kgg")).toBe("1 kg 800 g");
    expect(formatVolume(1800, "g")).toBe("1800 g");
    expect(formatVolume(2000, "kgg")).toBe("2 kg");
    expect(formatVolume(1800, "lml")).toBe("1 L 800 mL");
  });
  it("단위에 맞는 조사를 붙인다", () => {
    expect(josa("volume", "and")).toBe("와");
    expect(josa("weight", "and")).toBe("과");
    expect(josa("weight", "topic")).toBe("은");
  });
  it("무게 문제는 kg·g 표기만 쓴다", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const q = generateCalcQuestion(mulberry32(seed), { difficulty: "mixed", measure: "weight" });
      expect(q.measure).toBe("weight");
      expect(["kgg", "g"]).toContain(q.aFormat);
      expect(["kgg", "g"]).toContain(q.bFormat);
      expect(questionText(q)).not.toMatch(/L|mL/);
      expect(isValidMainQuestion(q)).toBe(true);
    }
    const c = generateConvertQuestion(mulberry32(3), 100, "weight");
    expect(["to_g", "to_kgg"]).toContain(c.kind);
  });
});

describe("문제 중복 방지·안전한 값 (리뷰 반영)", () => {
  it("questionSignature 는 들이와 무게를 구분하고, 배부 엔진과 같은 키를 쓴다", () => {
    const base = { kind: "add" as const, a: 1200, b: 3400 };
    expect(questionSignature({ ...base, measure: "volume" })).not.toBe(questionSignature({ ...base, measure: "weight" }));
    expect(questionSignature(base)).toBe(questionSignature({ ...base, measure: "volume" }));
    // 생성기는 피해야 할 키를 실제로 피한다
    const rng = mulberry32(3);
    const first = generateCalcQuestion(rng, { difficulty: "normal", step: 100, measure: "weight" });
    const avoid = new Set([questionSignature(first)]);
    for (let i = 0; i < 50; i++) {
      const q = generateCalcQuestion(rng, { difficulty: "normal", step: 100, measure: "weight", avoidSignatures: avoid });
      expect(questionSignature(q)).not.toBe(questionSignature(first));
    }
  });

  it("배부 엔진은 같은 문제(같은 단위·식)를 두 학생에게 내지 않는다", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const players = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}` }));
      const deal = createRoundDeal(players, mulberry32(seed), { difficulty: "mixed", step: 100, handSize: 5, measure: "mixed" });
      const sigs = players.map((p) => questionSignature(deal.questions[p.id]));
      expect(new Set(sigs).size).toBe(sigs.length);
    }
  });

  it("혼자 플레이 대체 카드 값은 범위 [100, 9900] 안이고 목표·서로와 다르다", () => {
    for (const t of [1000, 1800, 5500, 8900, 9800, 9900]) {
      const vals = [0, 1, 2, 3, 4].map((i) => fallbackValue(t, i));
      for (const v of vals) {
        expect(v).toBeGreaterThanOrEqual(100);
        expect(v).toBeLessThanOrEqual(9900);
        expect(v).not.toBe(t);
        expect(v % 100).toBe(t % 100);
      }
      expect(new Set(vals).size).toBe(5);
    }
    // 10 mL 단위도 유지
    expect(fallbackValue(9870, 0) % 10).toBe(0);
  });

  it("1명 배부: 손패 값은 모두 서버 허용 범위(≤ 9990) 안이다", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const deal = createRoundDeal([{ id: "solo" }], mulberry32(seed), { difficulty: "hard", step: 10, handSize: 5, measure: "mixed" });
      expect(deal.hands.solo).toHaveLength(5);
      expect(deal.hands.solo.every((c) => c.value >= 100 && c.value <= 9900)).toBe(true);
    }
  });
});
