"use client";

import type { ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Animal, type Mood } from "@/components/art/Animal";
import { RpsIcon } from "@/components/art/Rps";
import { cx } from "@/components/ui/kit";
import { RPS_CHOICES, RPS_LABEL, type RpsChoice } from "@/lib/game/rps";

export function CountdownRing({ seconds, total, label }: { seconds: number | null; total: number; label?: string }) {
  if (seconds == null) return null;
  const pct = Math.max(0, Math.min(1, seconds / Math.max(1, total)));
  const r = 26;
  const c = 2 * Math.PI * r;
  return (
    <div className="flex items-center gap-2" aria-label={`${label ?? "남은 시간"} ${seconds}초`}>
      <svg width="64" height="64" viewBox="0 0 64 64">
        <circle cx="32" cy="32" r={r} fill="#fff3dc" stroke="#e5d3b0" strokeWidth="7" />
        <circle
          cx="32"
          cy="32"
          r={r}
          fill="none"
          stroke={seconds <= 3 ? "#c8553d" : "#5aa876"}
          strokeWidth="7"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct)}
          strokeLinecap="round"
          transform="rotate(-90 32 32)"
          style={{ transition: "stroke-dashoffset .25s linear" }}
        />
        <text x="32" y="39" textAnchor="middle" fontFamily="Jua" fontSize="20" fill="#493226">
          {seconds}
        </text>
      </svg>
      {label && <span className="font-display text-wood-dark">{label}</span>}
    </div>
  );
}

export function Fighter({ avatar, name, sub, mood, side, badge }: { avatar: string; name: string; sub?: string; mood?: Mood; side: "left" | "right"; badge?: ReactNode }) {
  return (
    <div className={cx("flex flex-col items-center", side === "right" && "order-last")}>
      <div className="relative">
        <Animal id={avatar} size={80} mood={mood} />
        {badge && <div className="absolute -right-1 -top-1">{badge}</div>}
      </div>
      <div className="mt-1 max-w-[9rem] truncate rounded-full bg-white/80 px-3 font-display text-lg text-wood-dark">{name}</div>
      {sub && <div className="text-sm text-wood">{sub}</div>}
    </div>
  );
}

export function RpsPicker({ value, onPick, disabled }: { value: RpsChoice | null; onPick: (c: RpsChoice) => void; disabled?: boolean }) {
  return (
    <div className="flex justify-center gap-3" role="radiogroup" aria-label="가위바위보 고르기">
      {RPS_CHOICES.map((c) => (
        <motion.button
          key={c}
          role="radio"
          aria-checked={value === c}
          disabled={disabled}
          onClick={() => onPick(c)}
          whileTap={{ scale: 0.92 }}
          className={cx(
            "flex flex-col items-center rounded-3xl border-[3px] border-wood-dark px-2 pb-1 pt-2 shadow-[0_5px_0_#493226]",
            value === c ? "bg-gold" : "bg-parchment hover:bg-white",
            disabled && value !== c && "opacity-50",
          )}
        >
          <RpsIcon choice={c} size={64} />
          <span className="font-display text-lg">{RPS_LABEL[c]}</span>
        </motion.button>
      ))}
    </div>
  );
}

/** 가위바위보 결과 공개 */
export function RpsReveal({ mine, theirs, outcome, auto, compact }: { mine: RpsChoice | null; theirs: RpsChoice | null; outcome: "win" | "lose" | "draw"; auto?: boolean | null; compact?: boolean }) {
  const size = compact ? 48 : 80;
  const text = outcome === "win" ? "이겼어요!" : outcome === "lose" ? "아쉬워요!" : "비겼어요! 한 번 더!";
  return (
    <AnimatePresence mode="wait">
      <motion.div key={`${mine}-${theirs}-${outcome}`} initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} className={cx("flex items-center gap-1", compact ? "flex-row gap-4" : "flex-col")}>
        <div className="flex items-center gap-6">
          <motion.div initial={{ x: -40, rotate: -20 }} animate={{ x: 0, rotate: 0 }} transition={{ type: "spring" }} className="flex flex-col items-center">
            {mine && <RpsIcon choice={mine} size={size} />}
            <span className="font-display text-sm">나{auto ? " (자동)" : ""}</span>
          </motion.div>
          <span className="font-display text-3xl text-wood">VS</span>
          <motion.div initial={{ x: 40, rotate: 20 }} animate={{ x: 0, rotate: 0 }} transition={{ type: "spring" }} className="flex flex-col items-center">
            {theirs && <RpsIcon choice={theirs} size={size} className="-scale-x-100" />}
            <span className="font-display text-sm">상대</span>
          </motion.div>
        </div>
        <div className={cx("font-display", compact ? "text-2xl" : "text-3xl", outcome === "win" ? "text-leaf-dark" : outcome === "lose" ? "text-berry-dark" : "text-night")}>{text}</div>
      </motion.div>
    </AnimatePresence>
  );
}

/** 미션 완료·승리 때 반짝이 효과 */
export function Sparkles({ show }: { show: boolean }) {
  if (!show) return null;
  const items = Array.from({ length: 28 }, (_, i) => i);
  return (
    <div className="pointer-events-none fixed inset-0 z-40 overflow-hidden" aria-hidden>
      {items.map((i) => {
        const x = (i * 37) % 100;
        const colors = ["#e5b65a", "#5aa876", "#b8d9ed", "#f7a8c4", "#fff3dc"];
        return (
          <motion.span
            key={i}
            className="absolute block h-3 w-3 rounded-sm"
            style={{ left: `${x}%`, top: "-5%", background: colors[i % colors.length] }}
            initial={{ y: 0, rotate: 0, opacity: 1 }}
            animate={{ y: "110vh", rotate: 360 + i * 20, opacity: [1, 1, 0.6] }}
            transition={{ duration: 2.2 + (i % 5) * 0.3, delay: (i % 7) * 0.08, ease: "easeIn" }}
          />
        );
      })}
    </div>
  );
}
