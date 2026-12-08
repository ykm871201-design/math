import type { ReactNode } from "react";
import type { AnimalId } from "@/lib/game/characters";

/**
 * 직접 그린 동물 친구 12종 (겨울옷: 목도리·모자).
 * 상업 캐릭터를 따라 그리지 않은 단순한 원본 도형 조합이다.
 */
export type Mood = "normal" | "happy" | "sad" | "wow";

const INK = "#3b2a20";

interface Look {
  fur: string;
  face?: string; // 주둥이·얼굴 밝은 부분
  scarf: string;
  coat: string;
  hat?: { color: string; pom: string };
  back?: ReactNode; // 머리 뒤에 그릴 것(꼬리 등)
  ears: ReactNode;
  head?: ReactNode; // 기본 원형 머리를 대신할 모양
  over?: ReactNode; // 얼굴 위 무늬
  muzzle?: ReactNode;
  nose?: ReactNode;
  eyeY?: number;
  eyeDx?: number;
  noMouth?: boolean;
}

function pointedEars(color: string, inner: string, tip?: string) {
  return (
    <g>
      <path d="M31 46 L36 14 L55 33 Z" fill={color} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M89 46 L84 14 L65 33 Z" fill={color} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M37 38 L39 22 L49 32 Z" fill={inner} />
      <path d="M83 38 L81 22 L71 32 Z" fill={inner} />
      {tip && (
        <>
          <path d="M34 24 L36 14 L42 20 Z" fill={tip} />
          <path d="M86 24 L84 14 L78 20 Z" fill={tip} />
        </>
      )}
    </g>
  );
}

function roundEars(color: string, inner: string) {
  return (
    <g stroke={INK} strokeWidth="2.5">
      <circle cx="35" cy="32" r="11" fill={color} />
      <circle cx="85" cy="32" r="11" fill={color} />
      <circle cx="35" cy="33" r="5.5" fill={inner} stroke="none" />
      <circle cx="85" cy="33" r="5.5" fill={inner} stroke="none" />
    </g>
  );
}

const LOOKS: Record<AnimalId, Look> = {
  fox: {
    fur: "#e07b39",
    scarf: "#5aa876",
    coat: "#b8d9ed",
    ears: pointedEars("#e07b39", "#fff3dc", "#493226"),
    over: <path d="M30 62 Q42 66 52 74 Q60 82 68 74 Q78 66 90 62 Q88 84 60 88 Q32 84 30 62 Z" fill="#fff8ec" />,
    nose: <ellipse cx="60" cy="72" rx="4" ry="3" fill={INK} />,
  },
  rabbit: {
    fur: "#f4ede4",
    scarf: "#c8553d",
    coat: "#e5b65a",
    ears: (
      <g stroke={INK} strokeWidth="2.5">
        <ellipse cx="46" cy="18" rx="8" ry="22" fill="#f4ede4" transform="rotate(-10 46 18)" />
        <ellipse cx="74" cy="18" rx="8" ry="22" fill="#f4ede4" transform="rotate(10 74 18)" />
        <ellipse cx="46" cy="20" rx="3.8" ry="15" fill="#f6b8b8" stroke="none" transform="rotate(-10 46 20)" />
        <ellipse cx="74" cy="20" rx="3.8" ry="15" fill="#f6b8b8" stroke="none" transform="rotate(10 74 20)" />
      </g>
    ),
    nose: <path d="M56 69 L64 69 L60 73 Z" fill="#e88a9a" />,
  },
  redpanda: {
    fur: "#b5502b",
    scarf: "#233d5b",
    coat: "#fff3dc",
    ears: (
      <g stroke={INK} strokeWidth="2.5">
        <path d="M28 42 Q26 20 44 26 Z" fill="#fff3dc" />
        <path d="M92 42 Q94 20 76 26 Z" fill="#fff3dc" />
        <path d="M32 38 Q32 27 41 29 Z" fill="#7a2f17" stroke="none" />
        <path d="M88 38 Q88 27 79 29 Z" fill="#7a2f17" stroke="none" />
      </g>
    ),
    over: (
      <g>
        <ellipse cx="46" cy="50" rx="7" ry="5" fill="#fff3dc" />
        <ellipse cx="74" cy="50" rx="7" ry="5" fill="#fff3dc" />
        <path d="M44 66 Q50 80 46 86" stroke="#6e2a14" strokeWidth="4" fill="none" strokeLinecap="round" />
        <path d="M76 66 Q70 80 74 86" stroke="#6e2a14" strokeWidth="4" fill="none" strokeLinecap="round" />
        <ellipse cx="60" cy="74" rx="13" ry="9" fill="#fff3dc" />
      </g>
    ),
    nose: <ellipse cx="60" cy="70" rx="4" ry="3" fill={INK} />,
  },
  duck: {
    fur: "#f3c94b",
    scarf: "#c8553d",
    coat: "#b8d9ed",
    hat: { color: "#3a6ea5", pom: "#fff" },
    ears: <path d="M58 26 Q56 16 62 14 Q60 20 66 22" stroke={INK} strokeWidth="2.5" fill="#f3c94b" />,
    muzzle: (
      <g>
        <path d="M44 70 Q60 62 76 70 Q74 82 60 82 Q46 82 44 70 Z" fill="#f08a24" stroke={INK} strokeWidth="2.5" />
        <path d="M47 72 Q60 76 73 72" stroke={INK} strokeWidth="1.8" fill="none" />
      </g>
    ),
    nose: null,
    noMouth: true,
    eyeY: 56,
  },
  bear: {
    fur: "#8a5a3b",
    scarf: "#c8553d",
    coat: "#5aa876",
    ears: roundEars("#8a5a3b", "#d9a57a"),
    muzzle: <ellipse cx="60" cy="73" rx="13" ry="10" fill="#d9a57a" />,
    nose: <ellipse cx="60" cy="68" rx="5" ry="3.6" fill={INK} />,
  },
  squirrel: {
    fur: "#c98a4b",
    scarf: "#5aa876",
    coat: "#e5b65a",
    back: (
      <path
        d="M88 112 Q118 100 112 66 Q108 42 92 46 Q104 56 100 74 Q96 94 80 104 Z"
        fill="#b8743a"
        stroke={INK}
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
    ),
    ears: (
      <g stroke={INK} strokeWidth="2.5">
        <path d="M34 40 Q32 20 44 24 Q48 32 46 38 Z" fill="#c98a4b" />
        <path d="M86 40 Q88 20 76 24 Q72 32 74 38 Z" fill="#c98a4b" />
        <path d="M40 22 L38 14 L44 20" fill="#7a4a24" stroke="none" />
        <path d="M80 22 L82 14 L76 20" fill="#7a4a24" stroke="none" />
      </g>
    ),
    over: (
      <g>
        <path d="M60 28 L60 44" stroke="#6e4220" strokeWidth="4" strokeLinecap="round" />
        <path d="M52 30 Q50 38 52 44" stroke="#6e4220" strokeWidth="3" fill="none" strokeLinecap="round" />
        <path d="M68 30 Q70 38 68 44" stroke="#6e4220" strokeWidth="3" fill="none" strokeLinecap="round" />
        <ellipse cx="60" cy="75" rx="14" ry="9" fill="#f6dfba" />
      </g>
    ),
    nose: <ellipse cx="60" cy="70" rx="3.5" ry="2.6" fill={INK} />,
  },
  hedgehog: {
    fur: "#e8c9a0",
    scarf: "#e5b65a",
    coat: "#c8553d",
    back: (
      <path
        d="M22 66 L14 54 L24 50 L16 36 L30 36 L26 22 L40 28 L42 12 L52 24 L60 8 L68 24 L78 12 L80 28 L94 22 L90 36 L104 36 L96 50 L106 54 L98 66 Z"
        fill="#7a5a44"
        stroke={INK}
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
    ),
    ears: roundEars("#e8c9a0", "#d79f86"),
    over: <path d="M30 50 Q36 34 52 36 Q60 30 68 36 Q84 34 90 50 Q74 42 60 44 Q46 42 30 50 Z" fill="#7a5a44" />,
    nose: <circle cx="60" cy="70" r="4" fill={INK} />,
  },
  penguin: {
    fur: "#2e3a4f",
    scarf: "#c8553d",
    coat: "#2e3a4f",
    hat: { color: "#e5b65a", pom: "#c8553d" },
    ears: null,
    over: <path d="M60 46 Q68 36 78 42 Q88 50 84 66 Q80 82 60 86 Q40 82 36 66 Q32 50 42 42 Q52 36 60 46 Z" fill="#f8f8f4" />,
    muzzle: <path d="M53 68 L67 68 L60 76 Z" fill="#f08a24" stroke={INK} strokeWidth="2" strokeLinejoin="round" />,
    nose: null,
    noMouth: true,
  },
  wolf: {
    fur: "#8e9aa8",
    scarf: "#233d5b",
    coat: "#e5b65a",
    ears: pointedEars("#8e9aa8", "#dde3e8"),
    over: (
      <g>
        <path d="M40 64 Q50 60 60 66 Q70 60 80 64 Q80 86 60 88 Q40 86 40 64 Z" fill="#dde3e8" />
        <path d="M54 34 L60 48 L66 34" fill="#6f7b8a" />
      </g>
    ),
    nose: <ellipse cx="60" cy="70" rx="4.5" ry="3.2" fill={INK} />,
  },
  owl: {
    fur: "#8b6a4e",
    scarf: "#b8d9ed",
    coat: "#5aa876",
    ears: (
      <g stroke={INK} strokeWidth="2.5" strokeLinejoin="round">
        <path d="M30 40 L28 18 L46 32 Z" fill="#8b6a4e" />
        <path d="M90 40 L92 18 L74 32 Z" fill="#8b6a4e" />
      </g>
    ),
    over: (
      <g>
        <circle cx="47" cy="56" r="12" fill="#f3e2c0" />
        <circle cx="73" cy="56" r="12" fill="#f3e2c0" />
        <path d="M44 80 Q60 92 76 80 Q74 70 60 72 Q46 70 44 80 Z" fill="#c9a37c" />
      </g>
    ),
    muzzle: <path d="M55 64 L65 64 L60 74 Z" fill="#e5b65a" stroke={INK} strokeWidth="2" strokeLinejoin="round" />,
    nose: null,
    noMouth: true,
    eyeY: 56,
    eyeDx: 13,
  },
  deer: {
    fur: "#b97f4e",
    scarf: "#5aa876",
    coat: "#c8553d",
    back: (
      <g stroke="#6e4a2c" strokeWidth="5" strokeLinecap="round" fill="none">
        <path d="M44 30 L36 10 M38 16 L28 12 M40 22 L46 12" />
        <path d="M76 30 L84 10 M82 16 L92 12 M80 22 L74 12" />
      </g>
    ),
    ears: (
      <g stroke={INK} strokeWidth="2.5">
        <ellipse cx="26" cy="44" rx="12" ry="6" fill="#b97f4e" transform="rotate(-25 26 44)" />
        <ellipse cx="94" cy="44" rx="12" ry="6" fill="#b97f4e" transform="rotate(25 94 44)" />
      </g>
    ),
    over: (
      <g fill="#fff3dc">
        <circle cx="48" cy="40" r="2.5" />
        <circle cx="56" cy="36" r="2" />
        <circle cx="70" cy="40" r="2.5" />
        <ellipse cx="60" cy="76" rx="12" ry="9" />
      </g>
    ),
    nose: <ellipse cx="60" cy="71" rx="4.5" ry="3.2" fill={INK} />,
  },
  cat: {
    fur: "#f0a860",
    scarf: "#e5b65a",
    coat: "#233d5b",
    ears: (
      <g>
        <path d="M30 46 L32 18 L54 32 Z" fill="#f0a860" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M90 46 L88 18 L66 32 Z" fill="#f0a860" stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M36 38 L37 26 L47 33 Z" fill="#f6b8b8" />
        <path d="M84 38 L83 26 L73 33 Z" fill="#f6b8b8" />
      </g>
    ),
    over: (
      <g stroke="#c4742e" strokeWidth="3.5" strokeLinecap="round">
        <path d="M60 28 L60 38" />
        <path d="M52 30 L54 38" />
        <path d="M68 30 L66 38" />
        <path d="M30 62 L38 62" />
        <path d="M82 62 L90 62" />
      </g>
    ),
    muzzle: (
      <g stroke={INK} strokeWidth="1.5" strokeLinecap="round">
        <path d="M40 72 L26 70 M40 76 L27 78" />
        <path d="M80 72 L94 70 M80 76 L93 78" />
      </g>
    ),
    nose: <path d="M56 68 L64 68 L60 72 Z" fill="#e88a9a" />,
  },
};

function Eyes({ mood, y, dx }: { mood: Mood; y: number; dx: number }) {
  const l = 60 - dx;
  const r = 60 + dx;
  if (mood === "happy") {
    return (
      <g stroke={INK} strokeWidth="3" fill="none" strokeLinecap="round">
        <path d={`M${l - 5} ${y + 1} Q${l} ${y - 5} ${l + 5} ${y + 1}`} />
        <path d={`M${r - 5} ${y + 1} Q${r} ${y - 5} ${r + 5} ${y + 1}`} />
      </g>
    );
  }
  const ry = mood === "wow" ? 5 : 4.2;
  return (
    <g>
      <ellipse cx={l} cy={y} rx="3.6" ry={ry} fill={INK} />
      <ellipse cx={r} cy={y} rx="3.6" ry={ry} fill={INK} />
      <circle cx={l + 1.2} cy={y - 1.5} r="1.3" fill="#fff" />
      <circle cx={r + 1.2} cy={y - 1.5} r="1.3" fill="#fff" />
      {mood === "sad" && (
        <g stroke={INK} strokeWidth="2" strokeLinecap="round">
          <path d={`M${l - 5} ${y - 8} L${l + 3} ${y - 6}`} />
          <path d={`M${r + 5} ${y - 8} L${r - 3} ${y - 6}`} />
        </g>
      )}
    </g>
  );
}

function Mouth({ mood }: { mood: Mood }) {
  if (mood === "sad") return <path d="M54 81 Q60 76 66 81" stroke={INK} strokeWidth="2.5" fill="none" strokeLinecap="round" />;
  if (mood === "wow") return <ellipse cx="60" cy="80" rx="3.5" ry="4.5" fill={INK} />;
  return <path d="M53 77 Q56.5 81 60 77 Q63.5 81 67 77" stroke={INK} strokeWidth="2.3" fill="none" strokeLinecap="round" />;
}

export function Animal({
  id,
  mood = "normal",
  size = 80,
  className,
  title,
  ring,
}: {
  id: AnimalId | string;
  mood?: Mood;
  size?: number | string;
  className?: string;
  title?: string;
  ring?: string;
}) {
  const look = LOOKS[(id in LOOKS ? id : "fox") as AnimalId];
  const eyeY = look.eyeY ?? 60;
  const eyeDx = look.eyeDx ?? 11;
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} className={className} role="img" aria-label={title}>
      {title && <title>{title}</title>}
      {ring && <circle cx="60" cy="60" r="58" fill={ring} />}
      {look.back}
      {/* 몸(외투) */}
      <path d="M22 120 Q24 92 60 90 Q96 92 98 120 Z" fill={look.coat} stroke={INK} strokeWidth="2.5" />
      <path d="M60 92 L60 120" stroke={INK} strokeWidth="1.5" opacity="0.4" />
      <circle cx="60" cy="104" r="2.4" fill={INK} opacity="0.5" />
      {look.ears}
      {look.head ?? <ellipse cx="60" cy="60" rx="31" ry="29" fill={look.fur} stroke={INK} strokeWidth="2.5" />}
      {look.over}
      {/* 볼터치 */}
      <ellipse cx="41" cy="71" rx="5.5" ry="3.5" fill="#f29b9b" opacity="0.55" />
      <ellipse cx="79" cy="71" rx="5.5" ry="3.5" fill="#f29b9b" opacity="0.55" />
      {look.muzzle}
      <Eyes mood={mood} y={eyeY} dx={eyeDx} />
      {look.nose}
      {!look.noMouth && <Mouth mood={mood} />}
      {/* 목도리 */}
      <path d="M32 86 Q60 98 88 86 L90 96 Q60 108 30 96 Z" fill={look.scarf} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M70 98 L76 118 L86 114 L80 96 Z" fill={look.scarf} stroke={INK} strokeWidth="2.5" strokeLinejoin="round" />
      <path d="M40 92 L42 98 M50 95 L51 101 M62 96 L62 102 M74 94 L73 100" stroke="rgba(255,255,255,0.55)" strokeWidth="2" />
      {/* 모자 */}
      {look.hat && (
        <g>
          <path d="M32 44 Q34 18 60 18 Q86 18 88 44 Z" fill={look.hat.color} stroke={INK} strokeWidth="2.5" />
          <rect x="29" y="38" width="62" height="10" rx="5" fill={look.hat.color} stroke={INK} strokeWidth="2.5" />
          <path d="M36 43 L84 43" stroke="rgba(255,255,255,0.5)" strokeWidth="2" strokeDasharray="3 4" />
          <circle cx="60" cy="15" r="7" fill={look.hat.pom} stroke={INK} strokeWidth="2.5" />
        </g>
      )}
    </svg>
  );
}
