"use client";

import { motion } from "motion/react";
import { Shield } from "lucide-react";
import { Potion } from "@/components/art/Potion";
import { cx } from "@/components/ui/kit";
import { cardLabel } from "@/lib/game/volume";

export interface CardFace {
  id?: string;
  text?: string;
  hidden?: boolean;
  protected?: boolean;
}

const SIZES = {
  xs: { w: "w-[52px]", h: "h-[72px]", potion: 30, text: "text-[11px]", long: "text-[9px]" },
  sm: { w: "w-[92px]", h: "h-[128px]", potion: 54, text: "text-[15px]", long: "text-[13px]" },
  md: { w: "w-[124px]", h: "h-[170px]", potion: 76, text: "text-lg", long: "text-base" },
  lg: { w: "w-[150px]", h: "h-[206px]", potion: 96, text: "text-xl", long: "text-lg" },
} as const;

export function CardBack({ size = "md" }: { size?: keyof typeof SIZES }) {
  const s = SIZES[size];
  return (
    <div
      className={cx(s.w, s.h, "relative flex items-center justify-center overflow-hidden rounded-2xl border-[3px] border-gold")}
      style={{
        background:
          "radial-gradient(circle at 50% 40%, rgba(229,182,90,.35), transparent 60%), repeating-linear-gradient(45deg, #233d5b 0 10px, #2b4a6d 10px 20px)",
        boxShadow: "inset 0 0 0 4px #172a40, 0 5px 0 rgba(0,0,0,.3)",
      }}
    >
      <svg viewBox="0 0 60 60" width={size === "xs" ? 28 : 56} height={size === "xs" ? 28 : 56} aria-hidden>
        <g stroke="#e5b65a" strokeWidth="3" strokeLinecap="round" fill="none">
          <path d="M30 6 L30 54 M9 18 L51 42 M9 42 L51 18" />
          <path d="M24 10 L30 16 L36 10 M24 50 L30 44 L36 50" />
        </g>
        <circle cx="30" cy="30" r="6" fill="#e5b65a" />
      </svg>
    </div>
  );
}

export function PotionCard({
  card,
  size = "md",
  selected,
  onClick,
  disabled,
  mark,
  label,
  layoutId,
}: {
  card: CardFace;
  size?: keyof typeof SIZES;
  selected?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  mark?: "take" | "give" | "good";
  label?: string;
  layoutId?: string;
}) {
  const s = SIZES[size];
  const interactive = !!onClick && !disabled;
  const inner = card.hidden ? (
    <CardBack size={size} />
  ) : (
    <div
      className={cx(
        s.w,
        s.h,
        "parchment relative flex flex-col items-center justify-between overflow-hidden rounded-2xl px-1.5 pb-2 pt-2",
        selected && "ring-4 ring-gold",
        mark === "take" && "ring-4 ring-leaf",
        mark === "give" && "ring-4 ring-berry",
        mark === "good" && "animate-glow",
      )}
      style={{ borderWidth: 3 }}
    >
      <div className="flex flex-1 items-center justify-center">
        <Potion seed={card.id ?? card.text ?? "x"} size={s.potion} />
      </div>
      <div
        className={cx(
          "w-full rounded-lg bg-white/80 px-0.5 py-0.5 text-center font-display leading-tight tracking-tight text-wood-dark shadow-[inset_0_-2px_0_rgba(0,0,0,.08)] [overflow-wrap:normal] [text-wrap:balance]",
          (card.text?.length ?? 0) > 8 ? s.long : s.text,
        )}
        data-testid="card-label"
      >
        {card.text ? cardLabel(card.text) : null}
      </div>
    </div>
  );
  return (
    <motion.button
      type="button"
      layoutId={layoutId}
      onClick={interactive ? onClick : undefined}
      disabled={!interactive}
      aria-pressed={selected}
      aria-label={card.hidden ? "뒤집힌 카드" : `물약 카드 ${card.text}${card.protected ? " (보호 중)" : ""}`}
      className={cx("relative shrink-0 rounded-2xl", interactive ? "cursor-pointer" : "cursor-default")}
      initial={{ rotateY: 90, opacity: 0 }}
      animate={{ rotateY: 0, opacity: 1, y: selected ? -12 : 0 }}
      whileHover={interactive ? { y: selected ? -14 : -6 } : undefined}
      whileTap={interactive ? { scale: 0.96 } : undefined}
      transition={{ type: "spring", stiffness: 300, damping: 22 }}
      style={{ transformPerspective: 600 }}
    >
      {inner}
      {card.protected && (
        <span className="absolute -right-2 -top-2 flex h-9 w-9 items-center justify-center rounded-full border-[3px] border-wood-dark bg-gold text-wood-dark shadow" title="보호 중">
          <Shield size={18} fill="#fff3dc" />
        </span>
      )}
      {label && (
        <span
          className={cx(
            "absolute -bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border-2 border-wood-dark px-2 py-0.5 font-display text-xs",
            mark === "take" ? "bg-leaf text-white" : mark === "give" ? "bg-berry text-white" : "bg-gold text-wood-dark",
          )}
        >
          {label}
        </span>
      )}
    </motion.button>
  );
}
