/** 단계별 힌트. 정답을 직접 알려 주지 않고 계산 방법을 안내한다. 들이(L·mL)와 무게(kg·g) 모두 같은 방식. */
import { calcSymbol, needsRegroup, type CalcQuestion } from "./questions";
import { formatVolume, isSmallOnly, josa, measureOf, smallFormat, toParts, UNITS } from "./volume";

export function hintsFor(q: Pick<CalcQuestion, "kind" | "a" | "b" | "aFormat" | "bFormat">): string[] {
  const m = measureOf(q.aFormat);
  const { big: B, small: S } = UNITS[m];
  const a = toParts(q.a);
  const b = toParts(q.b);
  const hints: string[] = [`1 ${B}${josa(m, "topic")} 1000 ${S}${josa(m, "is")}.`];
  if (isSmallOnly(q.aFormat) || isSmallOnly(q.bFormat)) {
    const which = isSmallOnly(q.aFormat) ? q.a : q.b;
    hints.push(`먼저 ${formatVolume(which, smallFormat(m))}${josa(m, "obj")} 몇 ${B} 몇 ${S}${josa(m, "to")} 바꾸어 보세요. (1000 ${S} = 1 ${B})`);
  } else {
    hints.push(`${B}${josa(m, "topic")} ${B}끼리, ${S}${josa(m, "topic")} ${S}끼리 계산해 보세요.`);
  }
  if (needsRegroup(q)) {
    if (q.kind === "add") {
      hints.push(`${a.ml} ${S} ${calcSymbol(q.kind)} ${b.ml} ${S}처럼 ${S}끼리 더한 값이 1000 ${S} 이상이면, 1000 ${S}${josa(m, "obj")} 1 ${B}${josa(m, "to")} 바꾸어 ${B}에 더해요.`);
    } else {
      hints.push(`${a.ml} ${S}에서 ${b.ml} ${S}${josa(m, "obj")} 뺄 수 없다면, 1 ${B}${josa(m, "obj")} 1000 ${S}${josa(m, "to")} 바꾸어 ${S}에 더한 뒤 빼 보세요.`);
    }
  } else {
    const op = q.kind === "add" ? "+" : "−";
    hints.push(`${B}끼리: ${a.l} ${B} ${op} ${b.l} ${B}, ${S}끼리: ${a.ml} ${S} ${op} ${b.ml} ${S}${josa(m, "obj")} 각각 계산해요.`);
  }
  return hints;
}

/** 오답 횟수에 따라 열 수 있는 힌트 단계 수 (교사가 추가로 열어 줄 수 있음; 힌트 꺼짐이면 교사 지급분만 허용) */
export function unlockedHintCount(wrongAttempts: number, teacherGranted: number, hintsEnabled = true): number {
  const auto = !hintsEnabled ? 0 : wrongAttempts >= 4 ? 3 : wrongAttempts >= 3 ? 2 : wrongAttempts >= 2 ? 1 : 0;
  return Math.min(3, Math.max(auto, teacherGranted));
}
