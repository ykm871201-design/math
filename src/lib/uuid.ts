/**
 * UUID v4. crypto.randomUUID 는 보안 컨텍스트(HTTPS·localhost)에서만 동작하고
 * 구형 iPad 사파리(15.4 미만)에는 없다 → 학교 LAN(http://192.168…)에서도 동작하도록
 * crypto.getRandomValues 로 직접 만든다. (둘 다 없으면 Math.random — 중복 요청 방지 키 용도라 충분)
 */
export function uuidv4(): string {
  const c: Crypto | undefined = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  try {
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
  } catch {
    /* 보안 컨텍스트가 아님 */
  }
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; // 버전 4
  b[8] = (b[8] & 0x3f) | 0x80; // 변형 10xx
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
