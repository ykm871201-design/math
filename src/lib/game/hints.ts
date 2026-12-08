/** 단계별 힌트. 정답을 직접 알려 주지 않고 계산 방법을 안내한다. */
import { calcSymbol, needsRegroup, type CalcQuestion } from "./questions";
import { formatVolume, toParts } from "./volume";

export function hintsFor(q: Pick<CalcQuestion, "kind" | "a" | "b" | "aFormat" | "bFormat">): string[] {
  const a = toParts(q.a);
  const b = toParts(q.b);
  const hints: string[] = ["1 L는 1000 mL예요."];
  if (q.aFormat === "ml" || q.bFormat === "ml") {
    const which = q.aFormat === "ml" ? q.a : q.b;
    hints.push(`먼저 ${formatVolume(which, "ml")}를 몇 L 몇 mL로 바꾸어 보세요. (1000 mL = 1 L)`);
  } else {
    hints.push("L는 L끼리, mL는 mL끼리 계산해 보세요.");
  }
  if (needsRegroup(q)) {
    if (q.kind === "add") {
      hints.push(`${a.ml} mL ${calcSymbol(q.kind)} ${b.ml} mL처럼 mL끼리 더한 값이 1000 mL보다 크면, 1000 mL를 1 L로 바꾸어 L에 더해요.`);
    } else {
      hints.push(`${a.ml} mL에서 ${b.ml} mL를 뺄 수 없다면, 1 L를 1000 mL로 바꾸어 mL에 더한 뒤 빼 보세요.`);
    }
  } else {
    hints.push(
      q.kind === "add"
        ? `L끼리: ${a.l} L + ${b.l} L, mL끼리: ${a.ml} mL + ${b.ml} mL를 각각 계산해요.`
        : `L끼리: ${a.l} L − ${b.l} L, mL끼리: ${a.ml} mL − ${b.ml} mL를 각각 계산해요.`,
    );
  }
  return hints;
}

/** 오답 횟수에 따라 열 수 있는 힌트 단계 수 (교사가 추가로 열어 줄 수 있음) */
export function unlockedHintCount(wrongAttempts: number, teacherGranted: number): number {
  const auto = wrongAttempts >= 4 ? 3 : wrongAttempts >= 3 ? 2 : wrongAttempts >= 2 ? 1 : 0;
  return Math.min(3, Math.max(auto, teacherGranted));
}
