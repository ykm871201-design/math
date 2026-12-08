import { useId } from "react";

/** 물약병 그림. 색과 모양은 카드마다 장식용으로만 달라진다(들이 값을 알려 주지 않음). */
const LIQUIDS = [
  ["#7fc8f8", "#4a9fd8"],
  ["#9be38f", "#5aa876"],
  ["#f7a8c4", "#d9668f"],
  ["#c3a6f2", "#8b66d1"],
  ["#ffd36e", "#e5a23a"],
  ["#8ee3d6", "#3fb4a2"],
];

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function Potion({ seed, size = 64, className }: { seed: string; size?: number | string; className?: string }) {
  const h = hashString(seed);
  const [light, dark] = LIQUIDS[h % LIQUIDS.length];
  const shape = (h >> 4) % 3; // 0 둥근 플라스크, 1 길쭉한 병, 2 네모 병
  const level = 0.45 + ((h >> 8) % 30) / 100; // 45%~75%
  // 같은 카드가 한 화면에 여러 번 그려져도 clipPath·그라디언트 id가 겹치지 않게 한다.
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const id = `p${h.toString(36)}-${uid}`;
  const body =
    shape === 0
      ? "M40 36 L40 48 Q18 58 18 82 Q18 108 50 108 Q82 108 82 82 Q82 58 60 48 L60 36 Z"
      : shape === 1
        ? "M40 34 L40 46 Q28 52 28 66 L28 100 Q28 108 36 108 L64 108 Q72 108 72 100 L72 66 Q72 52 60 46 L60 34 Z"
        : "M40 34 L40 46 L24 56 Q20 58 20 64 L20 102 Q20 108 26 108 L74 108 Q80 108 80 102 L80 64 Q80 58 76 56 L60 46 L60 34 Z";
  const top = 108 - 62 * level;
  return (
    <svg viewBox="0 0 100 116" width={size} height={size} className={className} aria-hidden>
      <defs>
        <clipPath id={id}>
          <path d={body} />
        </clipPath>
        <linearGradient id={id + "g"} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={light} />
          <stop offset="1" stopColor={dark} />
        </linearGradient>
      </defs>
      <ellipse cx="50" cy="110" rx="30" ry="5" fill="rgba(0,0,0,0.18)" />
      <path d={body} fill="rgba(235,248,255,0.65)" />
      <g clipPath={`url(#${id})`}>
        <g className="potion-wave">
          <path d={`M0 ${top} Q14 ${top - 5} 28 ${top} T56 ${top} T84 ${top} T112 ${top} L112 120 L0 120 Z`} fill={`url(#${id}g)`} />
        </g>
        <circle cx="38" cy={top + 14} r="3" fill="rgba(255,255,255,0.6)" />
        <circle cx="58" cy={top + 26} r="2" fill="rgba(255,255,255,0.5)" />
        <circle cx="46" cy={top + 34} r="2.5" fill="rgba(255,255,255,0.45)" />
      </g>
      <path d={body} fill="none" stroke="#3b2a20" strokeWidth="3" strokeLinejoin="round" />
      <path d="M30 64 Q26 76 28 92" stroke="rgba(255,255,255,0.8)" strokeWidth="4" fill="none" strokeLinecap="round" />
      {/* 코르크 마개 */}
      <rect x="36" y="22" width="28" height="16" rx="4" fill="#b98a5a" stroke="#3b2a20" strokeWidth="3" />
      <path d="M42 27 L42 33 M50 26 L50 34 M58 27 L58 33" stroke="#7a5532" strokeWidth="2" />
      {/* 리본 */}
      <path d="M38 40 Q50 46 62 40" stroke="#c8553d" strokeWidth="3" fill="none" />
    </svg>
  );
}
