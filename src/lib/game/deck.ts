/**
 * 카드 생성 및 배부 알고리즘.
 *
 * 원칙
 *  1. 학생들의 목표 양(계산 결과: 들이 또는 무게)을 먼저 정한다.
 *  2. 학생 1명당 목표와 같은 카드 handSize장(서로 다른 표기를 섞음: "1 L 800 mL", "1800 mL")을 덱에 넣는다.
 *     → 덱 전체가 "누군가에게 꼭 필요한 카드"로만 이루어지므로, 카드가 보존되는 한 모든 학생이 완성할 수 있다.
 *  3. 덱을 섞어 handSize장씩 배부하되, 처음부터 미션이 완성된 학생이 없도록 한다.
 *  4. 덱과 별도로 보급 상자용 예비 카드(학생마다 목표 카드 1장 + 헷갈리기 쉬운 카드)를 만든다.
 *
 * 같은 숫자라도 단위가 다르면(1800 mL와 1800 g) 같은 카드가 아니다.
 */
import {
  ANY_MAX_ML,
  ANY_MIN_ML,
  generateCalcQuestion,
  nearMissValues,
  pickMeasure,
  questionSignature,
  type CalcQuestion,
  type Difficulty,
  type MeasureSetting,
  type Step,
} from "./questions";
import { pick, shuffle, type Rng } from "./random";
import { bigFormat, measureOf, smallFormat, type Measure, type VolumeFormat } from "./volume";

export const DEFAULT_HAND_SIZE = 5;
export const MIN_HAND_SIZE = 2;
export const MAX_HAND_SIZE = 5;

export interface DealPlayer {
  id: string;
  teamId?: string | null;
}

export interface DealCard {
  value: number;
  format: VolumeFormat;
}

/** 학생이 모아야 하는 카드: 같은 양 + 같은 종류(들이/무게) */
export interface Target {
  value: number;
  measure: Measure;
}

export interface RoundDeal {
  questions: Record<string, CalcQuestion>;
  hands: Record<string, DealCard[]>;
  reserve: DealCard[];
  handSize: number;
}

export interface DealOptions {
  difficulty: Difficulty;
  step?: Step;
  /** 모을 카드 수 (= 손패 수). 기본 5 */
  handSize?: number;
  /** 들이 / 무게 / 섞기. 기본: 들이 */
  measure?: MeasureSetting;
  /** 예비 카드 중 헷갈리기 쉬운(목표와 다른) 카드 수. 기본: max(4, ceil(N/2)) */
  decoyCount?: number;
}

export function targetOf(q: Pick<CalcQuestion, "answer" | "measure">): Target {
  return { value: q.answer, measure: q.measure };
}

export function cardMatches(card: { value: number; format: VolumeFormat }, target: Target): boolean {
  return card.value === target.value && measureOf(card.format) === target.measure;
}

export function matchCount(hand: readonly { value: number; format: VolumeFormat }[], target: Target): number {
  return hand.filter((c) => cardMatches(c, target)).length;
}

export function isHandComplete(hand: readonly { value: number; format: VolumeFormat }[], target: Target, handSize: number = hand.length): boolean {
  return hand.length === handSize && handSize > 0 && matchCount(hand, target) === handSize;
}

export function clampHandSize(n: unknown): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return DEFAULT_HAND_SIZE;
  return Math.min(MAX_HAND_SIZE, Math.max(MIN_HAND_SIZE, v));
}

/**
 * 목표와 다른 안전한 양 (혼자 플레이할 때 헷갈리는 카드가 모자랄 때 사용).
 * 목표에서 1000씩 떨어진 값을 [ANY_MIN_ML, ANY_MAX_ML] 범위 안에서 돌려 쓴다. i = 0..4 는 서로 다르고 목표와도 다르다.
 */
export function fallbackValue(target: number, i: number): number {
  const span = ANY_MAX_ML - ANY_MIN_ML; // 9800 (100·10의 배수라 단위 간격이 유지된다)
  const off = (1000 * (i + 1)) % span || 1000;
  return ((((target - ANY_MIN_ML + off) % span) + span) % span) + ANY_MIN_ML;
}

function targetKey(t: Target): string {
  return `${t.measure}:${t.value}`;
}

function anyComplete(players: DealPlayer[], hands: Record<string, DealCard[]>, targets: Record<string, Target>, size: number): string[] {
  return players.filter((p) => isHandComplete(hands[p.id], targets[p.id], size)).map((p) => p.id);
}

/** 같은 양을 두 가지 표기로 번갈아 (큰 단위 포함 / 작은 단위만), 시작 표기는 무작위 */
function formatsFor(m: Measure, count: number, rng: Rng): VolumeFormat[] {
  const start = rng() < 0.5 ? 0 : 1;
  return Array.from({ length: count }, (_, i) => ((i + start) % 2 === 0 ? bigFormat(m) : smallFormat(m)));
}

function randomFormat(m: Measure, rng: Rng): VolumeFormat {
  return rng() < 0.5 ? bigFormat(m) : smallFormat(m);
}

export function createRoundDeal(players: DealPlayer[], rng: Rng, opts: DealOptions): RoundDeal {
  if (players.length < 1) throw new Error("참가자가 없습니다.");
  const ids = new Set(players.map((p) => p.id));
  if (ids.size !== players.length) throw new Error("참가자 ID가 중복되었습니다.");
  const step = opts.step ?? 100;
  const size = clampHandSize(opts.handSize ?? DEFAULT_HAND_SIZE);

  // 1) 목표 결정 (가능하면 서로 다른 목표, 다른 문제)
  const questions: Record<string, CalcQuestion> = {};
  const usedSig = new Set<string>();
  const usedAnswers = new Set<number>();
  for (const p of players) {
    const measure = pickMeasure(rng, opts.measure ?? "volume");
    const q = generateCalcQuestion(rng, { difficulty: opts.difficulty, step, measure, avoidSignatures: usedSig, avoidAnswers: usedAnswers });
    questions[p.id] = q;
    usedSig.add(questionSignature(q));
    usedAnswers.add(q.answer);
  }
  // 모두 같은 목표가 되는 극단적인 경우(시작부터 완성 불가피)를 막는다.
  if (players.length >= 2 && new Set(players.map((p) => targetKey(targetOf(questions[p.id])))).size === 1) {
    const first = questions[players[0].id];
    const last = players[players.length - 1];
    questions[last.id] = generateCalcQuestion(rng, { difficulty: opts.difficulty, step, measure: first.measure, avoidAnswers: new Set([first.answer]) });
    if (questions[last.id].answer === first.answer) {
      throw new Error("서로 다른 목표를 만들지 못했습니다.");
    }
  }
  const targets: Record<string, Target> = {};
  for (const p of players) targets[p.id] = targetOf(questions[p.id]);

  // 2) 필요한 카드 (목표마다 handSize장, 표기는 두 가지를 섞음)
  const needed: DealCard[] = [];
  for (const p of players) {
    const t = targets[p.id];
    for (const f of formatsFor(t.measure, size, rng)) needed.push({ value: t.value, format: f });
  }

  // 3) 섞어서 배부. 처음부터 완성된 학생이 없도록 반복 시도 + 교환 보정
  let hands: Record<string, DealCard[]> = {};
  const dealOnce = () => {
    const deck = shuffle(rng, needed);
    const h: Record<string, DealCard[]> = {};
    players.forEach((p, i) => (h[p.id] = deck.slice(size * i, size * i + size)));
    return h;
  };
  let ok = false;
  for (let attempt = 0; attempt < 300 && players.length > 1; attempt++) {
    hands = dealOnce();
    if (anyComplete(players, hands, targets, size).length === 0) {
      ok = true;
      break;
    }
  }
  if (!ok) {
    hands = players.length > 1 ? dealOnce() : { [players[0].id]: [] };
    if (players.length > 1) repairDeal(players, hands, targets, size, rng);
  }

  // 4) 보급 상자용 예비 카드: 학생마다 목표 카드 1장 + 헷갈리기 쉬운 카드
  const reserve: DealCard[] = [];
  for (const p of players) {
    const t = targets[p.id];
    reserve.push({ value: t.value, format: randomFormat(t.measure, rng) });
  }
  const targetKeys = new Set(Object.values(targets).map(targetKey));
  const targetList = Object.values(targets);
  const decoyCount = opts.decoyCount ?? Math.max(4, Math.ceil(players.length / 2));
  const decoys: Target[] = [];
  let guard = 0;
  while (decoys.length < decoyCount && guard++ < 1000) {
    const base = pick(rng, targetList);
    for (const v of nearMissValues(base.value, step, rng)) {
      const d = { value: v, measure: base.measure };
      if (!targetKeys.has(targetKey(d)) && !decoys.some((x) => targetKey(x) === targetKey(d))) {
        decoys.push(d);
        break;
      }
    }
  }
  for (const d of decoys) reserve.push({ value: d.value, format: randomFormat(d.measure, rng) });

  // 혼자인 경우(연습 등): 목표와 다른 카드로 시작하고, 필요한 카드는 모두 예비 카드로
  if (players.length === 1) {
    const only = players[0].id;
    const t = targets[only];
    const pool = decoys.filter((d) => d.measure === t.measure);
    const fill: DealCard[] = [];
    for (let i = 0; i < size; i++) {
      const d = pool[i % Math.max(1, pool.length)];
      const value = d ? d.value : fallbackValue(t.value, i);
      fill.push({ value, format: i % 2 === 0 ? bigFormat(t.measure) : smallFormat(t.measure) });
    }
    hands[only] = fill;
    reserve.push(...needed);
  }

  const finalHands: Record<string, DealCard[]> = {};
  for (const p of players) finalHands[p.id] = hands[p.id].slice();
  return { questions, hands: finalHands, reserve, handSize: size };
}

/** 처음부터 완성된 학생이 생기면 다른 학생과 카드 1장을 바꿔 완성 상태를 없앤다. */
function repairDeal(players: DealPlayer[], hands: Record<string, DealCard[]>, targets: Record<string, Target>, size: number, rng: Rng) {
  for (let guard = 0; guard < 500; guard++) {
    const bad = anyComplete(players, hands, targets, size);
    if (bad.length === 0) return;
    const a = bad[0];
    const others = shuffle(
      rng,
      players.map((p) => p.id).filter((id) => id !== a),
    );
    let fixed = false;
    for (const b of others) {
      for (let j = 0; j < hands[b].length && !fixed; j++) {
        if (cardMatches(hands[b][j], targets[a])) continue;
        const ha = [...hands[a]];
        const hb = [...hands[b]];
        [ha[0], hb[j]] = [hb[j], ha[0]];
        if (!isHandComplete(hb, targets[b], size)) {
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
  const size = deal.handSize;
  const targetCount = new Map<string, { t: Target; n: number }>();
  for (const p of players) {
    const q = deal.questions[p.id];
    if (!q) {
      errors.push(`${p.id}: 문제 없음`);
      continue;
    }
    const t = targetOf(q);
    const k = targetKey(t);
    targetCount.set(k, { t, n: (targetCount.get(k)?.n ?? 0) + 1 });
    const hand = deal.hands[p.id];
    if (!hand || hand.length !== size) errors.push(`${p.id}: 카드가 ${size}장이 아님`);
    else if (isHandComplete(hand, t, size)) errors.push(`${p.id}: 처음부터 완성됨`);
  }
  // 손패 + 예비 카드 안에 목표마다 (인원 × handSize)장 이상 존재해야 한다.
  const all = [...Object.values(deal.hands).flat(), ...deal.reserve];
  for (const { t, n } of targetCount.values()) {
    const have = all.filter((c) => cardMatches(c, t)).length;
    if (have < n * size) errors.push(`목표 ${t.measure} ${t.value}: 카드 부족 (${have}/${n * size})`);
    const inReserve = deal.reserve.filter((c) => cardMatches(c, t)).length;
    if (inReserve < n && players.length > 1) errors.push(`목표 ${t.measure} ${t.value}: 예비 카드 부족`);
  }
  return { ok: errors.length === 0, errors };
}
