/**
 * 들이(volume) 유틸리티.
 * 모든 들이는 내부적으로 정수 mL 값으로만 다룬다. 부동소수점 계산을 쓰지 않는다.
 */

export const ML_PER_L = 1000;

export type VolumeFormat = "lml" | "ml";

export interface LiterParts {
  l: number;
  ml: number;
}

export function assertIntMl(value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`들이 값은 0 이상의 정수 mL이어야 합니다: ${value}`);
  }
}

/** 정수 mL → { l, ml } (ml은 항상 0~999로 정규화) */
export function toParts(totalMl: number): LiterParts {
  assertIntMl(totalMl);
  return { l: Math.floor(totalMl / ML_PER_L), ml: totalMl % ML_PER_L };
}

export function fromParts(l: number, ml: number): number {
  if (!Number.isInteger(l) || !Number.isInteger(ml) || l < 0 || ml < 0) {
    throw new Error("L와 mL는 0 이상의 정수여야 합니다.");
  }
  return l * ML_PER_L + ml;
}

/**
 * 화면 표시용 문자열.
 *  - "lml": 1 L 800 mL / 3 L / 800 mL
 *  - "ml" : 1800 mL
 */
export function formatVolume(totalMl: number, format: VolumeFormat = "lml"): string {
  assertIntMl(totalMl);
  if (format === "ml") return `${totalMl} mL`;
  const { l, ml } = toParts(totalMl);
  if (l === 0) return `${ml} mL`;
  if (ml === 0) return `${l} L`;
  return `${l} L ${ml} mL`;
}

export type AnswerParseResult =
  | { ok: true; totalMl: number }
  | { ok: false; reason: "empty" | "not_number" | "ml_overflow" | "too_big" };

const MAX_ANSWER_ML = 99_999;

function parseIntField(raw: string): number | null | "bad" {
  const t = raw.trim();
  if (t === "") return null;
  if (!/^\d{1,5}$/.test(t)) return "bad";
  return Number.parseInt(t, 10);
}

/** [ ] L [ ] mL 형식 입력을 해석한다. mL 칸은 0~999만 허용한다. */
export function parseLmlAnswer(lRaw: string, mlRaw: string): AnswerParseResult {
  const l = parseIntField(lRaw);
  const ml = parseIntField(mlRaw);
  if (l === "bad" || ml === "bad") return { ok: false, reason: "not_number" };
  if (l === null && ml === null) return { ok: false, reason: "empty" };
  const lv = l ?? 0;
  const mv = ml ?? 0;
  if (mv >= ML_PER_L) return { ok: false, reason: "ml_overflow" };
  const total = fromParts(lv, mv);
  if (total > MAX_ANSWER_ML) return { ok: false, reason: "too_big" };
  return { ok: true, totalMl: total };
}

/** [ ] mL 형식(전체 mL) 입력을 해석한다. */
export function parseMlAnswer(mlRaw: string): AnswerParseResult {
  const ml = parseIntField(mlRaw);
  if (ml === "bad") return { ok: false, reason: "not_number" };
  if (ml === null) return { ok: false, reason: "empty" };
  if (ml > MAX_ANSWER_ML) return { ok: false, reason: "too_big" };
  return { ok: true, totalMl: ml };
}

export const ANSWER_ERROR_TEXT: Record<Exclude<AnswerParseResult, { ok: true }>["reason"], string> = {
  empty: "답을 칸에 써 주세요.",
  not_number: "숫자만 쓸 수 있어요.",
  ml_overflow: "mL 칸에는 999까지만 쓸 수 있어요. 1000 mL는 1 L로 바꾸어 써요!",
  too_big: "숫자가 너무 커요. 다시 확인해 볼까요?",
};
