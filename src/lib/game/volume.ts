/**
 * 들이(L·mL)와 무게(kg·g) 유틸리티.
 * 모든 양은 내부적으로 작은 단위(mL 또는 g)의 정수 값으로만 다룬다. 부동소수점 계산을 쓰지 않는다.
 * 1 L = 1000 mL, 1 kg = 1000 g 이므로 계산 규칙은 같고, 단위 이름만 다르다.
 */

export const ML_PER_L = 1000;
/** 큰 단위 1 = 작은 단위 1000 (1 L = 1000 mL, 1 kg = 1000 g) */
export const SMALL_PER_BIG = 1000;

/** 들이(volume) 또는 무게(weight) */
export type Measure = "volume" | "weight";

/**
 * 카드·문제의 표기 방법.
 *  - "lml": 1 L 800 mL   - "ml": 1800 mL
 *  - "kgg": 1 kg 800 g   - "g" : 1800 g
 */
export type VolumeFormat = "lml" | "ml" | "kgg" | "g";
export type AmountFormat = VolumeFormat;

export const MEASURE_LABEL: Record<Measure, string> = { volume: "들이", weight: "무게" };

export const UNITS: Record<Measure, { big: string; small: string }> = {
  volume: { big: "L", small: "mL" },
  weight: { big: "kg", small: "g" },
};

export function measureOf(format: VolumeFormat | string | null | undefined): Measure {
  return format === "kgg" || format === "g" ? "weight" : "volume";
}

/** 큰 단위를 함께 쓰는 표기 (1 L 800 mL / 1 kg 800 g) */
export function bigFormat(m: Measure): "lml" | "kgg" {
  return m === "weight" ? "kgg" : "lml";
}

/** 작은 단위만 쓰는 표기 (1800 mL / 1800 g) */
export function smallFormat(m: Measure): "ml" | "g" {
  return m === "weight" ? "g" : "ml";
}

export function isSmallOnly(format: VolumeFormat): boolean {
  return format === "ml" || format === "g";
}

/** 같은 방식(큰+작은 / 작은 단위만)으로 다른 양의 표기를 고른다 */
export function formatFor(m: Measure, smallOnly: boolean): VolumeFormat {
  return smallOnly ? smallFormat(m) : bigFormat(m);
}

export interface LiterParts {
  l: number;
  ml: number;
}

export function assertIntMl(value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`양은 0 이상의 정수(작은 단위)여야 합니다: ${value}`);
  }
}

/** 작은 단위 정수 → { l(큰 단위), ml(작은 단위) } (ml은 항상 0~999로 정규화) */
export function toParts(totalMl: number): LiterParts {
  assertIntMl(totalMl);
  return { l: Math.floor(totalMl / SMALL_PER_BIG), ml: totalMl % SMALL_PER_BIG };
}

export function fromParts(l: number, ml: number): number {
  if (!Number.isInteger(l) || !Number.isInteger(ml) || l < 0 || ml < 0) {
    throw new Error("큰 단위와 작은 단위 칸은 0 이상의 정수여야 합니다.");
  }
  return l * SMALL_PER_BIG + ml;
}

/**
 * 화면 표시용 문자열.
 *  - "lml": 1 L 800 mL / 3 L / 800 mL     - "ml": 1800 mL
 *  - "kgg": 1 kg 800 g / 3 kg / 800 g     - "g" : 1800 g
 */
export function formatVolume(totalMl: number, format: VolumeFormat = "lml"): string {
  assertIntMl(totalMl);
  const u = UNITS[measureOf(format)];
  if (isSmallOnly(format)) return `${totalMl} ${u.small}`;
  const { l, ml } = toParts(totalMl);
  if (l === 0) return `${ml} ${u.small}`;
  if (ml === 0) return `${l} ${u.big}`;
  return `${l} ${u.big} ${ml} ${u.small}`;
}

/** 양 표시 (측정 종류 + 표기 방식) */
export function formatAmount(total: number, m: Measure, smallOnly = false): string {
  return formatVolume(total, formatFor(m, smallOnly));
}

/** 세로셈 칸에 나눠 쓰기: 큰 단위 숫자 / 작은 단위 숫자 (없으면 null) */
export function columnsOf(total: number, format: VolumeFormat): { big: number | null; small: number | null } {
  assertIntMl(total);
  if (isSmallOnly(format)) return { big: null, small: total };
  const { l, ml } = toParts(total);
  if (l === 0) return { big: null, small: ml };
  if (ml === 0) return { big: l, small: null };
  return { big: l, small: ml };
}

export type AnswerParseResult =
  | { ok: true; totalMl: number }
  | { ok: false; reason: "empty" | "not_number" | "ml_overflow" | "too_big" };

const MAX_ANSWER_ML = 99_999;

function parseIntField(raw: string): number | null | "bad" | "too_big" {
  const t = raw.trim();
  if (t === "") return null;
  if (!/^\d+$/.test(t)) return "bad";
  // 숫자이긴 하지만 너무 긴 값은 「숫자가 아니에요」가 아니라 「너무 커요」로 안내한다
  if (t.replace(/^0+(?=\d)/, "").length > 5) return "too_big";
  return Number.parseInt(t, 10);
}

/** [ ] L [ ] mL (또는 [ ] kg [ ] g) 형식 입력을 해석한다. 작은 단위 칸은 0~999만 허용한다. */
export function parseLmlAnswer(lRaw: string, mlRaw: string): AnswerParseResult {
  const l = parseIntField(lRaw);
  const ml = parseIntField(mlRaw);
  if (l === "bad" || ml === "bad") return { ok: false, reason: "not_number" };
  if (l === "too_big" || ml === "too_big") return { ok: false, reason: "too_big" };
  if (l === null && ml === null) return { ok: false, reason: "empty" };
  const lv = l ?? 0;
  const mv = ml ?? 0;
  if (mv >= SMALL_PER_BIG) return { ok: false, reason: "ml_overflow" };
  const total = fromParts(lv, mv);
  if (total > MAX_ANSWER_ML) return { ok: false, reason: "too_big" };
  return { ok: true, totalMl: total };
}

/** [ ] mL (또는 [ ] g) 형식(작은 단위 전체) 입력을 해석한다. */
export function parseMlAnswer(mlRaw: string): AnswerParseResult {
  const ml = parseIntField(mlRaw);
  if (ml === "bad") return { ok: false, reason: "not_number" };
  if (ml === "too_big") return { ok: false, reason: "too_big" };
  if (ml === null) return { ok: false, reason: "empty" };
  if (ml > MAX_ANSWER_ML) return { ok: false, reason: "too_big" };
  return { ok: true, totalMl: ml };
}

export function answerErrorText(reason: Exclude<AnswerParseResult, { ok: true }>["reason"], m: Measure = "volume"): string {
  const u = UNITS[m];
  switch (reason) {
    case "empty":
      return "답을 칸에 써 주세요.";
    case "not_number":
      return "숫자만 쓸 수 있어요.";
    case "ml_overflow":
      return `${u.small} 칸에는 999까지만 쓸 수 있어요. 1000 ${u.small}${josa(m, "topic")} 1 ${u.big}${josa(m, "to")} 바꾸어 써요!`;
    case "too_big":
      return "숫자가 너무 커요. 다시 확인해 볼까요?";
  }
}

export const ANSWER_ERROR_TEXT: Record<Exclude<AnswerParseResult, { ok: true }>["reason"], string> = {
  empty: answerErrorText("empty"),
  not_number: answerErrorText("not_number"),
  ml_overflow: answerErrorText("ml_overflow"),
  too_big: answerErrorText("too_big"),
};

/** 단위 관계 한 줄 (1 L = 1000 mL / 1 kg = 1000 g) */
export function unitFact(m: Measure): string {
  const u = UNITS[m];
  return `1 ${u.big} = 1000 ${u.small}`;
}

/**
 * 단위 뒤에 붙는 조사. 들이 단위(리터·밀리리터)는 받침이 없고, 무게 단위(킬로그램·그램)는 받침이 있다.
 *  - topic: 는/은  - and: 와/과  - obj: 를/을  - subj: 가/이  - to: 로/으로  - is: 예요/이에요
 */
export function josa(m: Measure, kind: "topic" | "and" | "obj" | "subj" | "to" | "is"): string {
  const volume = { topic: "는", and: "와", obj: "를", subj: "가", to: "로", is: "예요" } as const;
  const weight = { topic: "은", and: "과", obj: "을", subj: "이", to: "으로", is: "이에요" } as const;
  return (m === "weight" ? weight : volume)[kind];
}

/**
 * 카드에 적힌 값("9 kg 990 g")에서 숫자와 단위가 떨어지지 않게 줄바꿈 금지 공백으로 묶는다.
 * 그러면 좁은 카드에서는 큰 단위와 작은 단위 사이에서만 줄이 바뀌어 글자가 잘리지 않는다.
 */
export function cardLabel(text: string): string {
  return text.replace(/(\d)\s+(kg|g|mL|L)(?![a-zA-Z])/g, "$1\u00a0$2");
}
