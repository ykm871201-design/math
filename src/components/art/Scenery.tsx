import type { ReactNode } from "react";

/** 눈 내리는 효과 (위치는 고정 수열로 정해 서버·브라우저 결과가 같다) */
export function Snow({ count = 40 }: { count?: number }) {
  const flakes = Array.from({ length: count }, (_, i) => {
    const x = (i * 37.3) % 100;
    const s = 2 + ((i * 7) % 5);
    const d = 7 + ((i * 13) % 9);
    const delay = -((i * 3.7) % d);
    const drift = ((i * 11) % 40) - 20;
    return (
      <span
        key={i}
        className="snowflake"
        style={{
          left: `${x}%`,
          width: s,
          height: s,
          opacity: 0.5 + ((i * 17) % 50) / 100,
          animationDuration: `${d}s`,
          animationDelay: `${delay}s`,
          ["--drift" as string]: `${drift}px`,
        }}
      />
    );
  });
  return <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>{flakes}</div>;
}

export function Pine({ x, y, s = 1, color = "#1f4a45" }: { x: number; y: number; s?: number; color?: string }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <rect x="-4" y="-6" width="8" height="14" fill="#493226" />
      <path d="M0 -70 L-22 -34 L-12 -34 L-30 -8 L30 -8 L12 -34 L22 -34 Z" fill={color} />
      <path d="M0 -70 L-10 -54 Q0 -50 10 -54 Z M-12 -34 L-20 -24 Q0 -18 20 -24 L12 -34 Q0 -30 -12 -34 Z" fill="#fff" opacity="0.85" />
    </g>
  );
}

export function Cabin({ className, lit = true }: { className?: string; lit?: boolean }) {
  return (
    <svg viewBox="0 0 200 170" className={className} aria-hidden>
      <ellipse cx="100" cy="160" rx="96" ry="10" fill="#fff" opacity="0.9" />
      {/* 굴뚝 연기 */}
      <g fill="#fff" opacity="0.6">
        <circle cx="146" cy="20" r="7" />
        <circle cx="156" cy="10" r="9" />
        <circle cx="170" cy="4" r="6" />
      </g>
      <rect x="136" y="26" width="18" height="34" fill="#6b4a36" stroke="#3b2a20" strokeWidth="3" />
      <rect x="26" y="74" width="148" height="84" fill="#805438" stroke="#3b2a20" strokeWidth="3" />
      {[84, 98, 112, 126, 140].map((y) => (
        <path key={y} d={`M26 ${y} L174 ${y}`} stroke="#5e3d27" strokeWidth="2" />
      ))}
      <path d="M10 80 L100 18 L190 80 Z" fill="#493226" stroke="#3b2a20" strokeWidth="3" strokeLinejoin="round" />
      <path d="M10 80 Q30 70 50 78 Q72 64 100 70 Q128 62 150 76 Q170 68 190 80 L100 18 Z" fill="#fff" />
      <path d="M10 80 Q30 88 50 82 Q74 92 100 84 Q126 92 150 84 Q172 90 190 80" fill="none" stroke="#dbe9f3" strokeWidth="4" />
      {/* 문 */}
      <path d="M86 158 L86 112 Q100 100 114 112 L114 158 Z" fill="#5e3d27" stroke="#3b2a20" strokeWidth="3" />
      <circle cx="108" cy="136" r="3" fill="#e5b65a" />
      {/* 창문 */}
      {[44, 132].map((x) => (
        <g key={x}>
          <rect x={x} y="104" width="26" height="24" rx="3" fill={lit ? "#ffd36e" : "#9bb5c9"} stroke="#3b2a20" strokeWidth="3" />
          {lit && <rect x={x - 6} y="98" width="38" height="36" rx="10" fill="#ffd36e" opacity="0.25" className="lantern-glow" />}
          <path d={`M${x + 13} 104 L${x + 13} 128 M${x} 116 L${x + 26} 116`} stroke="#3b2a20" strokeWidth="2.5" />
        </g>
      ))}
      {/* 등불 */}
      <g transform="translate(76 96)">
        <path d="M0 0 L0 8" stroke="#3b2a20" strokeWidth="2" />
        <rect x="-5" y="8" width="10" height="13" rx="3" fill="#ffd36e" stroke="#3b2a20" strokeWidth="2" />
        <circle cx="0" cy="14" r="12" fill="#ffd36e" opacity="0.3" className="lantern-glow" />
      </g>
    </svg>
  );
}

export function Lantern({ size = 40, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 40 60" width={size} height={size * 1.5} className={className} aria-hidden>
      <circle cx="20" cy="34" r="18" fill="#ffd36e" opacity="0.35" className="lantern-glow" />
      <path d="M20 0 L20 8" stroke="#3b2a20" strokeWidth="2.5" />
      <path d="M12 12 Q20 4 28 12 Z" fill="#493226" stroke="#3b2a20" strokeWidth="2" />
      <rect x="10" y="12" width="20" height="30" rx="5" fill="#ffd36e" stroke="#3b2a20" strokeWidth="2.5" />
      <path d="M20 22 Q16 28 20 34 Q24 28 20 22 Z" fill="#e5762f" />
      <rect x="8" y="42" width="24" height="6" rx="2" fill="#493226" stroke="#3b2a20" strokeWidth="2" />
    </svg>
  );
}

/** 화면 전체 배경: 밤하늘, 눈 덮인 산, 소나무, 눈 */
export function WinterBackdrop({ children, tone = "night", snow = true }: { children?: ReactNode; tone?: "night" | "dusk"; snow?: boolean }) {
  const sky = tone === "night" ? "linear-gradient(180deg, #172a40 0%, #233d5b 45%, #3d6185 100%)" : "linear-gradient(180deg, #233d5b 0%, #5a83ab 55%, #b8d9ed 100%)";
  return (
    <div className="relative min-h-dvh w-full" style={{ background: sky }}>
      <div className="pointer-events-none fixed inset-0 overflow-hidden" style={{ background: sky }} aria-hidden>
      <svg className="absolute inset-x-0 bottom-0 h-[42vh] w-full" viewBox="0 0 1200 400" preserveAspectRatio="xMidYMax slice" aria-hidden>
        <g fill="#fff" opacity="0.8">
          {[[80, 40], [220, 90], [400, 30], [610, 70], [820, 20], [1000, 80], [1130, 40], [320, 140], [930, 150]].map(([x, y], i) => (
            <circle key={i} cx={x} cy={y} r={i % 3 === 0 ? 2.2 : 1.4} />
          ))}
        </g>
        <circle cx="1040" cy="70" r="34" fill="#fff3dc" opacity="0.92" />
        <circle cx="1054" cy="60" r="30" fill={tone === "night" ? "#2a4769" : "#6b93ba"} opacity="0.95" />
        <path d="M0 260 L140 150 L240 220 L380 110 L520 230 L640 140 L780 240 L920 120 L1060 220 L1200 160 L1200 400 L0 400 Z" fill="#b8d9ed" opacity="0.55" />
        <path d="M380 110 L410 134 L392 140 L360 128 Z M920 120 L950 146 L930 150 L896 140 Z M140 150 L166 170 L148 176 L120 166 Z" fill="#fff" />
        <path d="M0 300 Q200 250 420 290 Q640 330 860 280 Q1040 245 1200 290 L1200 400 L0 400 Z" fill="#e8f3fa" />
        <Pine x={70} y={300} s={1.2} />
        <Pine x={140} y={312} s={0.9} />
        <Pine x={1080} y={296} s={1.3} />
        <Pine x={1150} y={312} s={0.95} />
        <Pine x={980} y={318} s={0.8} color="#25544e" />
        <path d="M0 350 Q300 320 600 350 Q900 380 1200 345 L1200 400 L0 400 Z" fill="#fff" />
      </svg>
      {snow && <Snow />}
      </div>
      <div className="relative z-10">{children}</div>
    </div>
  );
}
