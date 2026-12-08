/**
 * 문제 생성 엔진.
 * - 계산 카드(들이·무게의 덧셈/뺄셈) : 학생의 목표 양을 정한다.
 * - 단위 변환 문제 : 보급 상자, 추가 미션에서 사용한다.
 * 모든 값은 작은 단위(mL 또는 g)의 정수이며 음수 결과가 나오지 않는다.
 */
import { bigFormat, formatVolume, josa, measureOf, smallFormat, UNITS, type Measure, type VolumeFormat } from "./volume";
import { pick, randInt, type Rng } from "./random";

export type Difficulty = "easy" | "normal" | "hard" | "mixed";
export type Level = "easy" | "normal" | "hard";
export type Step = 100 | 10;
export type CalcKind = "add" | "sub";
/** 교사 설정: 들이만 / 무게만 / 둘 다 섞기 */
export type MeasureSetting = Measure | "mixed";

export const MEASURE_SETTING_LABEL: Record<MeasureSetting, string> = {
  volume: "들이 (L·mL)",
  weight: "무게 (kg·g)",
  mixed: "들이 + 무게",
};

export function pickMeasure(rng: Rng, setting: MeasureSetting = "volume"): Measure {
  if (setting === "mixed") return rng() < 0.5 ? "volume" : "weight";
  return setting;
}

export interface CalcQuestion {
  measure: Measure;
  kind: CalcKind;
  a: number;
  b: number;
  aFormat: VolumeFormat;
  bFormat: VolumeFormat;
  answer: number;
  level: Level;
}

export const DIFFICULTY_LABEL: Record<Difficulty, string> = {
  easy: "쉬움",
  normal: "보통",
  hard: "어려움",
  mixed: "종합",
};

/** 계산 카드 목표 들이의 범위 (L와 mL 두 가지 표기가 서로 달라지도록 1 L 이상) */
export const MAIN_MIN_ML = 1000;
export const MAIN_MAX_ML = 9900;
/** 모든 문제의 결과 범위 */
export const ANY_MIN_ML = 100;
export const ANY_MAX_ML = 9900;

export function calcSymbol(kind: CalcKind): string {
  return kind === "add" ? "+" : "−";
}

/** 문제의 측정 종류 (표기에서 알 수 있다) */
export function questionMeasure(q: { aFormat: VolumeFormat }): Measure {
  return measureOf(q.aFormat);
}

export function questionText(q: Pick<CalcQuestion, "kind" | "a" | "b" | "aFormat" | "bFormat">): string {
  return `${formatVolume(q.a, q.aFormat)} ${calcSymbol(q.kind)} ${formatVolume(q.b, q.bFormat)}`;
}

export function computeAnswer(kind: CalcKind, a: number, b: number): number {
  return kind === "add" ? a + b : a - b;
}

/** 같은 문제인지 가리는 키. 같은 숫자라도 들이(L·mL)와 무게(kg·g)는 다른 문제다. */
export function questionSignature(q: Pick<CalcQuestion, "kind" | "a" | "b"> & { measure?: Measure }): string {
  return `${q.measure ?? "volume"}:${q.kind}:${q.a}:${q.b}`;
}

/** 받아올림/받아내림 여부 */
export function needsRegroup(q: Pick<CalcQuestion, "kind" | "a" | "b">): boolean {
  const am = q.a % 1000;
  const bm = q.b % 1000;
  return q.kind === "add" ? am + bm >= 1000 : am < bm;
}

function mlPart(rng: Rng, step: Step, min: number, max: number): number {
  const lo = Math.ceil(min / step);
  const hi = Math.floor(max / step);
  return randInt(rng, lo, hi) * step;
}

function rawForLevel(rng: Rng, level: Level, step: Step, measure: Measure): Omit<CalcQuestion, "answer"> {
  const kind: CalcKind = rng() < 0.5 ? "add" : "sub";
  const regroup = level !== "easy";
  let la: number, lb: number, ma: number, mb: number;
  if (kind === "add") {
    if (regroup) {
      la = randInt(rng, 1, 6);
      lb = randInt(rng, 1, Math.max(1, 7 - la));
      ma = mlPart(rng, step, 100, 900);
      mb = mlPart(rng, step, Math.max(1000 - ma, step), 900);
    } else {
      la = randInt(rng, 1, 6);
      lb = randInt(rng, 1, Math.max(1, 8 - la));
      ma = mlPart(rng, step, step, 800);
      mb = mlPart(rng, step, step, 900 - ma);
    }
  } else {
    if (regroup) {
      la = randInt(rng, 3, 9);
      lb = randInt(rng, 1, la - 2);
      ma = mlPart(rng, step, 0, 800);
      mb = mlPart(rng, step, ma + step, 900);
    } else {
      la = randInt(rng, 2, 9);
      lb = randInt(rng, 1, la - 1);
      ma = mlPart(rng, step, step, 900);
      mb = mlPart(rng, step, step, ma);
    }
  }
  const a = la * 1000 + ma;
  const b = lb * 1000 + mb;
  const big = bigFormat(measure);
  const small = smallFormat(measure);
  let aFormat: VolumeFormat = big;
  let bFormat: VolumeFormat = big;
  if (level === "hard") {
    // 다양한 단위 표현 혼합: 한쪽(또는 드물게 양쪽)을 작은 단위(mL·g)로만 표기
    const r = rng();
    if (r < 0.45) aFormat = small;
    else if (r < 0.9) bFormat = small;
    else {
      aFormat = small;
      bFormat = small;
    }
  }
  return { measure, kind, a, b, aFormat, bFormat, level };
}

export function levelForDifficulty(rng: Rng, difficulty: Difficulty): Level {
  if (difficulty === "mixed") return pick(rng, ["easy", "normal", "hard"] as const);
  return difficulty;
}

export interface GenerateOptions {
  difficulty: Difficulty;
  /** 들이 또는 무게 (기본: 들이) */
  measure?: Measure;
  step?: Step;
  /** 이미 출제한 문제 서명(중복 방지) */
  avoidSignatures?: Set<string>;
  /** 이미 사용한 목표 들이(가능하면 피함) */
  avoidAnswers?: Set<number>;
  minAnswer?: number;
  maxAnswer?: number;
}

export function isValidMainQuestion(q: CalcQuestion, step: Step = 100, min = MAIN_MIN_ML, max = MAIN_MAX_ML): boolean {
  return (
    Number.isInteger(q.a) &&
    Number.isInteger(q.b) &&
    q.a > 0 &&
    q.b > 0 &&
    q.a % step === 0 &&
    q.b % step === 0 &&
    q.answer === computeAnswer(q.kind, q.a, q.b) &&
    q.answer >= min &&
    q.answer <= max &&
    q.answer % step === 0 &&
    measureOf(q.aFormat) === q.measure &&
    measureOf(q.bFormat) === q.measure
  );
}

export function generateCalcQuestion(rng: Rng, opts: GenerateOptions): CalcQuestion {
  const step = opts.step ?? 100;
  const min = opts.minAnswer ?? MAIN_MIN_ML;
  const max = opts.maxAnswer ?? MAIN_MAX_ML;
  let fallback: CalcQuestion | null = null;
  for (let attempt = 0; attempt < 400; attempt++) {
    const level = levelForDifficulty(rng, opts.difficulty);
    const raw = rawForLevel(rng, level, step, opts.measure ?? "volume");
    const q: CalcQuestion = { ...raw, answer: computeAnswer(raw.kind, raw.a, raw.b) };
    if (!isValidMainQuestion(q, step, min, max)) continue;
    if (level === "easy" && needsRegroup(q)) continue;
    if (level !== "easy" && !needsRegroup(q)) continue;
    fallback ??= q;
    if (opts.avoidSignatures?.has(questionSignature(q))) continue;
    if (attempt < 300 && opts.avoidAnswers?.has(q.answer)) continue;
    return q;
  }
  if (fallback) return fallback;
  throw new Error("문제를 만들지 못했습니다.");
}

// ---------------------------------------------------------------------------
// 단위 변환 문제 (보급 상자 / 추가 미션)
// ---------------------------------------------------------------------------

/** to_ml: 큰+작은 단위 → 작은 단위로 / to_lml: 작은 단위 → 큰+작은 단위로 (무게는 to_g / to_kgg) */
export type ConvertKind = "to_ml" | "to_lml" | "to_g" | "to_kgg";

export interface ConvertQuestion {
  kind: ConvertKind;
  value: number;
}

export function convertMeasure(kind: ConvertKind): Measure {
  return kind === "to_g" || kind === "to_kgg" ? "weight" : "volume";
}

/** 답을 작은 단위 하나로 쓰는지 (to_ml / to_g) */
export function convertWantsSmall(kind: ConvertKind): boolean {
  return kind === "to_ml" || kind === "to_g";
}

/** 답을 쓰는 칸 모양 */
export function convertAnswerFormat(kind: ConvertKind): VolumeFormat {
  const m = convertMeasure(kind);
  return convertWantsSmall(kind) ? smallFormat(m) : bigFormat(m);
}

export function convertQuestionText(q: ConvertQuestion): string {
  const m = convertMeasure(q.kind);
  const u = UNITS[m];
  return convertWantsSmall(q.kind)
    ? `${formatVolume(q.value, bigFormat(m))}${josa(m, "topic")} 몇 ${u.small}일까요?`
    : `${formatVolume(q.value, smallFormat(m))}${josa(m, "topic")} 몇 ${u.big} 몇 ${u.small}일까요?`;
}

export function generateConvertQuestion(rng: Rng, step: Step = 100, measure: Measure = "volume"): ConvertQuestion {
  const l = randInt(rng, 1, 9);
  const ml = mlPart(rng, step, step, 900);
  const toSmall = rng() < 0.5;
  const kind: ConvertKind = measure === "weight" ? (toSmall ? "to_g" : "to_kgg") : toSmall ? "to_ml" : "to_lml";
  return { kind, value: l * 1000 + ml };
}

// ---------------------------------------------------------------------------
// 추가 미션 (순위에 영향 없음)
// ---------------------------------------------------------------------------

export type ExtraMission =
  | { type: "convert"; q: ConvertQuestion; answer: number }
  | { type: "calc"; q: CalcQuestion; answer: number }
  | { type: "find_same"; target: number; targetFormat: VolumeFormat; options: { value: number; format: VolumeFormat }[]; answer: number };

export function generateExtraMission(rng: Rng, difficulty: Difficulty = "mixed", step: Step = 100, measureSetting: MeasureSetting = "volume"): ExtraMission {
  const r = rng();
  const measure = pickMeasure(rng, measureSetting);
  if (r < 0.3) {
    const q = generateConvertQuestion(rng, step, measure);
    return { type: "convert", q, answer: q.value };
  }
  if (r < 0.65) {
    const q = generateCalcQuestion(rng, { difficulty, step, measure });
    return { type: "calc", q, answer: q.answer };
  }
  const target = randInt(rng, 11, 89) * 100;
  const smallFirst = rng() < 0.5;
  const targetFormat: VolumeFormat = smallFirst ? smallFormat(measure) : bigFormat(measure);
  const other: VolumeFormat = smallFirst ? bigFormat(measure) : smallFormat(measure);
  const decoys = nearMissValues(target, step, rng).slice(0, 2);
  const options = [{ value: target, format: other }, ...decoys.map((v) => ({ value: v, format: other }))];
  // 섞기
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [options[i], options[j]] = [options[j], options[i]];
  }
  return { type: "find_same", target, targetFormat, options, answer: target };
}

/**
 * 헷갈리기 쉬운 값 (예: 1 L 800 mL ↔ 1080 mL, 1 L 800 mL ↔ 2800 mL ↔ 1700 mL).
 * 목표 값과 같지 않고 범위 안의 값만 돌려준다.
 */
export function nearMissValues(target: number, step: Step, rng: Rng): number[] {
  const l = Math.floor(target / 1000);
  const ml = target % 1000;
  const candidates = new Set<number>();
  if (ml >= 100 && ml % 100 === 0) candidates.add(l * 1000 + ml / 10); // 1 L 800 mL → 1080 mL
  candidates.add(target + 1000);
  candidates.add(target - 1000);
  candidates.add(target + step);
  candidates.add(target - step);
  candidates.add(target + 2 * step);
  if (ml > 0) candidates.add(l * 1000 + (1000 - ml)); // 보수 혼동
  const list = [...candidates].filter(
    (v) => Number.isInteger(v) && v !== target && v >= ANY_MIN_ML && v <= ANY_MAX_ML && v % 10 === 0,
  );
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}
