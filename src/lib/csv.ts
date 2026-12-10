/** "1 L 800 mL" / "1800 mL" / "3 L" → mL */
export function parseVolumeText(t: string): number | null {
  const m = t.trim().match(/^(?:(\d+)\s*L)?\s*(?:(\d+)\s*mL)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] ?? 0) * 1000 + Number(m[2] ?? 0);
}

/** "3 L 200 mL", "3200 mL", "3 kg 200 g", "3200 g" → 작은 단위 값과 들이/무게 */
export function parseAmountText(t: string): { value: number; measure: "volume" | "weight" } | null {
  const v = parseVolumeText(t);
  if (v != null) return { value: v, measure: "volume" };
  const m = t.trim().match(/^(?:(\d+)\s*kg)?\s*(?:(\d+)\s*g)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return { value: Number(m[1] ?? 0) * 1000 + Number(m[2] ?? 0), measure: "weight" };
}

/**
 * CSV 만들기. UTF-8 BOM을 붙여 엑셀에서 한글이 깨지지 않게 하고,
 * 학생이 입력한 글자가 (앞 공백·탭·줄바꿈을 건너뛰고) =, +, -, @, | 로 시작하거나 탭·줄바꿈으로 시작하면
 * 수식으로 실행되지 않도록 앞에 ' 를 붙인다.
 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    if (v == null) return "";
    let s = String(v);
    if (typeof v === "string" && /^(?:[\s\t\r\n]*[=+\-@|]|[\t\r\n])/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "\uFEFF" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
}
