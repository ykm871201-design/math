/** "1 L 800 mL" / "1800 mL" / "3 L" → mL */
export function parseVolumeText(t: string): number | null {
  const m = t.trim().match(/^(?:(\d+)\s*L)?\s*(?:(\d+)\s*mL)?$/);
  if (!m || (!m[1] && !m[2])) return null;
  return Number(m[1] ?? 0) * 1000 + Number(m[2] ?? 0);
}

/**
 * CSV 만들기. UTF-8 BOM을 붙여 엑셀에서 한글이 깨지지 않게 하고,
 * 학생이 입력한 글자가 =, +, -, @ 로 시작하면 수식으로 실행되지 않도록 앞에 ' 를 붙인다.
 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    if (v == null) return "";
    let s = String(v);
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n");
}
