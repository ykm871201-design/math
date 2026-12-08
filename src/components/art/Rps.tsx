import type { RpsChoice } from "@/lib/game/rps";

/** 털장갑 낀 손 모양 가위·바위·보 (직접 그린 단순 도형) */
const MITTEN = "#e5b65a";
const CUFF = "#c8553d";
const INK = "#3b2a20";

export function RpsIcon({ choice, size = 72, className }: { choice: RpsChoice; size?: number | string; className?: string }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className={className} aria-hidden>
      <g stroke={INK} strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round">
        {choice === "rock" && (
          <>
            <rect x="22" y="28" width="56" height="46" rx="20" fill={MITTEN} />
            <path d="M36 30 L36 44 M50 29 L50 44 M64 30 L64 44" fill="none" opacity="0.6" />
            <path d="M24 52 Q14 46 20 38 Q26 34 32 42" fill={MITTEN} />
          </>
        )}
        {choice === "paper" && (
          <>
            <rect x="20" y="22" width="12" height="38" rx="6" fill={MITTEN} transform="rotate(-14 26 40)" />
            <rect x="33" y="10" width="12" height="46" rx="6" fill={MITTEN} />
            <rect x="47" y="8" width="12" height="48" rx="6" fill={MITTEN} />
            <rect x="61" y="14" width="12" height="44" rx="6" fill={MITTEN} transform="rotate(10 67 36)" />
            <rect x="24" y="42" width="52" height="34" rx="16" fill={MITTEN} />
            <rect x="72" y="40" width="12" height="28" rx="6" fill={MITTEN} transform="rotate(38 78 54)" />
          </>
        )}
        {choice === "scissors" && (
          <>
            <rect x="32" y="6" width="13" height="46" rx="6.5" fill={MITTEN} transform="rotate(-16 38 40)" />
            <rect x="52" y="6" width="13" height="46" rx="6.5" fill={MITTEN} transform="rotate(16 58 40)" />
            <rect x="24" y="40" width="54" height="36" rx="17" fill={MITTEN} />
            <path d="M46 52 L46 60 M60 52 L60 60" fill="none" opacity="0.6" />
            <path d="M26 58 Q16 52 22 44 Q28 40 34 48" fill={MITTEN} />
          </>
        )}
        <rect x="26" y="72" width="48" height="18" rx="6" fill={CUFF} />
        <path d="M32 76 L32 86 M42 76 L42 86 M52 76 L52 86 M62 76 L62 86" stroke="rgba(255,255,255,0.55)" strokeWidth="2.5" />
      </g>
    </svg>
  );
}
