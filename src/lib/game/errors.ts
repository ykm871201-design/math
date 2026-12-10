/** 오답 유형 분류 (교사용 결과 리포트) */
import { computeAnswer, needsRegroup, type CalcKind } from "./questions";

export type ErrorType = "correct" | "regroup" | "unit" | "operation" | "calc";

export const ERROR_TYPE_LABEL: Record<ErrorType, string> = {
  correct: "정답",
  regroup: "받아올림·받아내림 실수",
  unit: "단위 바꾸기 실수 (L↔mL, kg↔g)",
  operation: "덧셈·뺄셈 혼동",
  calc: "계산 실수",
};

export function classifyAnswer(q: { kind: CalcKind; a: number; b: number }, submitted: number): ErrorType {
  const answer = computeAnswer(q.kind, q.a, q.b);
  if (submitted === answer) return "correct";
  const diff = submitted - answer;
  const other = computeAnswer(q.kind === "add" ? "sub" : "add", q.a, q.b);
  if (submitted === other) return "operation";
  // 덧셈인데 큰 수에서 작은 수를 뺀 경우 (a < b여도 뺄셈 혼동으로 본다)
  if (q.kind === "add" && submitted === Math.abs(q.a - q.b)) return "operation";
  if (needsRegroup(q) && Math.abs(diff) === 1000) return "regroup";
  // 1 L를 100 mL처럼 다룸(±900), 10배·100배 차이, L와 mL 자리 혼동
  if (Math.abs(diff) === 900 || submitted * 10 === answer || submitted === answer * 10 || submitted * 100 === answer || submitted === answer * 100) {
    return "unit";
  }
  const l = Math.floor(answer / 1000);
  const ml = answer % 1000;
  if (ml % 100 === 0 && submitted === l * 1000 + ml / 10) return "unit"; // 1 L 800 mL → 1080 mL
  return "calc";
}
