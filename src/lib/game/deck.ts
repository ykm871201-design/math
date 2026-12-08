/**
 * 카드 생성 및 배부 알고리즘.
 *
 * 원칙
 *  1. 학생들의 목표 들이(계산 결과)를 먼저 정한다.
 *  2. 학생 1명당 목표와 같은 카드 2장(서로 다른 표기: "1 L 800 mL", "1800 mL")을 덱에 넣는다.
 *     → 덱 전체가 "누군가에게 꼭 필요한 카드"로만 이루어지므로, 카드가 보존되는 한 모든 학생이 완성할 수 있다.
 *  3. 덱을 섞어 2장씩 배부하되, 처음부터 미션이 완성된 학생이 없도록 한다.
 *  4. 덱과 별도로 보급 상자용 예비 카드(학생마다 목표 카드 1장 + 헷갈리기 쉬운 카드)를 만든다.
 */
import { generateCalcQuestion, nearMissValues, type CalcQuestion, type Difficulty, type Step } from "./questions";
import { pick, shuffle, type Rng } from "./random";
import type { VolumeFormat } from "./volume";

export interface DealPlayer {
  id: string;
  teamId?: string | null;
}

export interface DealCard {
  value: number;
  format: VolumeFormat;
}

export interface RoundDeal {
  questions: Record<string, CalcQuestion>;
  hands: Record<string, [DealCard, DealCard]>;
  reserve: DealCard[];
}

export interface DealOptions {
  difficulty: Difficulty;
  step?: Step;
  /** 예비 카드 중 헷갈리기 쉬운(목표와 다른) 카드 수. 기본: max(4, ceil(N/2)) */
  decoyCount?: number;
}

export function matchCount(hand: readonly { value: number }[], target: number): number {
  return hand.filter((c) => c.value === target).length;
}

export function isHandComplete(hand: readonly { value: number }[], target: number): boolean {
  return hand.length === 2 && matchCount(hand, target) === 2;
}

function anyComplete(players: DealPlayer[], hands: Record<string, DealCard[]>, targets: Record<string, number>): string[] {
  return players.filter((p) => isHandComplete(hands[p.id], targets[p.id])).map((p) => p.id);
}

export function createRoundDeal(players: DealPlayer[], rng: Rng, opts: DealOptions): RoundDeal {
  if (players.length < 1) throw new Error("참가자가 없습니다.");
  const ids = new Set(players.map((p) => p.id));
  if (ids.size !== players.length) throw new Error("참가자 ID가 중복되었습니다.");
  const step = opts.step ?? 100;

  // 1) 목표 들이 결정 (가능하면 서로 다른 목표, 다른 문제)
  const questions: Record<string, CalcQuestion> = {};
  const usedSig = new Set<string>();
  const usedAnswers = new Set<number>();
  for (const p of players) {
    const q = generateCalcQuestion(rng, { difficulty: opts.difficulty, step, avoidSignatures: usedSig, avoidAnswers: usedAnswers });
    questions[p.id] = q;
    usedSig.add(`${q.kind}:${q.a}:${q.b}`);
    usedAnswers.add(q.answer);
  }
  // 모두 같은 목표가 되는 극단적인 경우(시작부터 완성 불가피)를 막는다.
  if (players.length >= 2 && new Set(players.map((p) => questions[p.id].answer)).size === 1) {
    const last = players[players.length - 1];
    const sameAnswer = new Set([questions[players[0].id].answer]);
    questions[last.id] = generateCalcQuestion(rng, { difficulty: opts.difficulty, step, avoidAnswers: sameAnswer });
    if (questions[last.id].answer === questions[players[0].id].answer) {
      throw new Error("서로 다른 목표 들이를 만들지 못했습니다.");
    }
  }
  const targets: Record<string, number> = {};
  for (const p of players) targets[p.id] = questions[p.id].answer;

  // 2) 필요한 카드 수량 계산 (목표마다 인원 × 2장, 표기는 L/mL와 mL를 섞음)
  const needed: DealCard[] = [];
  for (const p of players) {
    needed.push({ value: targets[p.id], format: "lml" }, { value: targets[p.id], format: "ml" });
  }

  // 3) 섞어서 배부. 처음부터 완성된 학생이 없도록 반복 시도 + 교환 보정
  let hands: Record<string, DealCard[]> = {};
  const dealOnce = () => {
    const deck = shuffle(rng, needed);
    const h: Record<string, DealCard[]> = {};
    players.forEach((p, i) => (h[p.id] = [deck[2 * i], deck[2 * i + 1]]));
    return h;
  };
  let ok = false;
  for (let attempt = 0; attempt < 300 && players.length > 1; attempt++) {
    hands = dealOnce();
    if (anyComplete(players, hands, targets).length === 0) {
      ok = true;
      break;
    }
  }
  if (!ok) {
    hands = players.length > 1 ? dealOnce() : { [players[0].id]: [] };
    if (players.length > 1) repairDeal(players, hands, targets, rng);
  }

  // 4) 보급 상자용 예비 카드
  const reserve: DealCard[] = [];
  for (const p of players) {
    reserve.push({ value: targets[p.id], format: rng() < 0.5 ? "lml" : "ml" });
  }
  const targetValues = new Set(Object.values(targets));
  const decoyCount = opts.decoyCount ?? Math.max(4, Math.ceil(players.length / 2));
  const decoyValues: number[] = [];
  let guard = 0;
  while (decoyValues.length < decoyCount && guard++ < 1000) {
    const base = pick(rng, [...targetValues]);
    for (const v of nearMissValues(base, step, rng)) {
      if (!targetValues.has(v) && !decoyValues.includes(v)) {
        decoyValues.push(v);
        break;
      }
    }
  }
  for (const v of decoyValues) reserve.push({ value: v, format: rng() < 0.5 ? "lml" : "ml" });

  // 혼자인 경우(연습 등): 목표와 다른 카드 2장으로 시작
  if (players.length === 1) {
    const only = players[0].id;
    const extra = decoyValues.length >= 2 ? decoyValues.slice(0, 2) : [targets[only] + 1000, targets[only] - 100];
    hands[only] = extra.map((v) => ({ value: v, format: "lml" as VolumeFormat }));
    // 필요한 카드 2장은 예비 카드로
    reserve.push(...needed);
  }

  const finalHands: Record<string, [DealCard, DealCard]> = {};
  for (const p of players) finalHands[p.id] = [hands[p.id][0], hands[p.id][1]];
  return { questions, hands: finalHands, reserve };
}

/** 처음부터 완성된 학생이 생기면 다른 학생과 카드 1장을 바꿔 완성 상태를 없앤다. */
function repairDeal(players: DealPlayer[], hands: Record<string, DealCard[]>, targets: Record<string, number>, rng: Rng) {
  for (let guard = 0; guard < 500; guard++) {
    const bad = anyComplete(players, hands, targets);
    if (bad.length === 0) return;
    const a = bad[0];
    const others = shuffle(
      rng,
      players.map((p) => p.id).filter((id) => id !== a),
    );
    let fixed = false;
    for (const b of others) {
      for (let j = 0; j < 2 && !fixed; j++) {
        if (hands[b][j].value === targets[a]) continue;
        const ha = [...hands[a]];
        const hb = [...hands[b]];
        [ha[0], hb[j]] = [hb[j], ha[0]];
        if (!isHandComplete(hb, targets[b])) {
          hands[a] = ha;
          hands[b] = hb;
          fixed = true;
        }
      }
      if (fixed) break;
    }
    if (!fixed) throw new Error("카드를 공평하게 배부하지 못했습니다.");
  }
}

export interface DealValidation {
  ok: boolean;
  errors: string[];
}

/** 배부 결과가 게임 규칙을 지키는지 검사한다 (서버 SQL 검증과 같은 규칙). */
export function validateDeal(players: DealPlayer[], deal: RoundDeal): DealValidation {
  const errors: string[] = [];
  const targetCount = new Map<number, number>();
  for (const p of players) {
    const q = deal.questions[p.id];
    if (!q) {
      errors.push(`${p.id}: 문제 없음`);
      continue;
    }
    targetCount.set(q.answer, (targetCount.get(q.answer) ?? 0) + 1);
    const hand = deal.hands[p.id];
    if (!hand || hand.length !== 2) errors.push(`${p.id}: 카드가 2장이 아님`);
    else if (isHandComplete(hand, q.answer)) errors.push(`${p.id}: 처음부터 완성됨`);
  }
  // 손패 + 예비 카드 안에 목표마다 (인원 × 2)장 이상 존재해야 한다.
  const all = [...Object.values(deal.hands).flat(), ...deal.reserve];
  for (const [t, n] of targetCount) {
    const have = all.filter((c) => c.value === t).length;
    if (have < n * 2) errors.push(`목표 ${t}: 카드 부족 (${have}/${n * 2})`);
    const inReserve = deal.reserve.filter((c) => c.value === t).length;
    if (inReserve < n && players.length > 1) errors.push(`목표 ${t}: 예비 카드 부족`);
  }
  return { ok: errors.length === 0, errors };
}
