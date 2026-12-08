"use client";

import { useRef, useState } from "react";
import { motion } from "motion/react";
import { Lightbulb, Send } from "lucide-react";
import { cx } from "@/components/ui/kit";
import { calcSymbol } from "@/lib/game/questions";
import { formatVolume, parseLmlAnswer, parseMlAnswer, ANSWER_ERROR_TEXT } from "@/lib/game/volume";

export interface QView {
  kind: "add" | "sub";
  a: number;
  b: number;
  aFormat: "lml" | "ml";
  bFormat: "lml" | "ml";
}

/** 계산 카드: 문제를 크게 보여 준다 */
export function QuestionCard({ q, solved, target, compact }: { q: QView; solved?: boolean; target?: number | null; compact?: boolean }) {
  return (
    <div className={cx("relative rounded-2xl border-[3px] border-wood bg-white/85 text-center shadow-[inset_0_-4px_0_rgba(0,0,0,.06)]", compact ? "px-2 py-2" : "px-3 py-3")}>
      <div className="mb-1 text-sm font-bold text-wood">계산 카드</div>
      <div className={cx("font-display leading-tight text-wood-dark", compact ? "text-xl" : "text-2xl sm:text-[28px]")}>
        <span className="whitespace-nowrap">{formatVolume(q.a, q.aFormat)}</span>{" "}
        <span className="whitespace-nowrap">
          <span className="text-berry">{calcSymbol(q.kind)}</span> {formatVolume(q.b, q.bFormat)}
        </span>
      </div>
      {solved && target != null && (
        <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="mt-2 rounded-xl bg-leaf/15 px-2 py-1 font-display text-xl text-leaf-dark">
          = {formatVolume(target, "lml")} <span className="text-base text-wood">({formatVolume(target, "ml")})</span>
        </motion.div>
      )}
    </div>
  );
}

/** 답 입력: [ ] L [ ] mL 또는 [ ] mL */
export function AnswerInput({
  format,
  onSubmit,
  disabled,
  big,
}: {
  format: "lml" | "ml";
  onSubmit: (totalMl: number, l: number | null, ml: number | null) => Promise<void> | void;
  disabled?: boolean;
  big?: boolean;
}) {
  const [l, setL] = useState("");
  const [ml, setMl] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mlRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (busy || disabled) return;
    const r = format === "lml" ? parseLmlAnswer(l, ml) : parseMlAnswer(ml);
    if (!r.ok) {
      setMsg(ANSWER_ERROR_TEXT[r.reason]);
      return;
    }
    setMsg(null);
    setBusy(true);
    try {
      await onSubmit(r.totalMl, format === "lml" ? Number(l || 0) : null, format === "lml" ? Number(ml || 0) : r.totalMl);
    } finally {
      setBusy(false);
    }
  };
  const field = cx("field w-[5.5rem] text-center", big ? "text-3xl" : "text-2xl");
  const clean = (v: string) => v.replace(/[^\d]/g, "").slice(0, 5);
  return (
    <form
      className="flex flex-col items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-center justify-center gap-2 font-display text-2xl">
        {format === "lml" && (
          <>
            <input
              aria-label="L 칸"
              className={field}
              inputMode="numeric"
              pattern="[0-9]*"
              value={l}
              disabled={disabled}
              onChange={(e) => setL(clean(e.target.value))}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "ArrowRight") {
                  e.preventDefault();
                  mlRef.current?.focus();
                }
              }}
            />
            <span>L</span>
          </>
        )}
        <input
          ref={mlRef}
          aria-label="mL 칸"
          className={cx(field, format === "ml" && "w-[7.5rem]")}
          inputMode="numeric"
          pattern="[0-9]*"
          value={ml}
          disabled={disabled}
          onChange={(e) => setMl(clean(e.target.value))}
        />
        <span>mL</span>
        <button className="btn btn-green ml-1" type="submit" disabled={disabled || busy}>
          <Send size={20} /> 확인
        </button>
      </div>
      {msg && <p className="rounded-lg bg-berry/10 px-2 py-1 text-center font-display text-berry-dark">{msg}</p>}
    </form>
  );
}

export function HintBox({ hints, shown, canMore, onMore, note }: { hints: string[]; shown: number; canMore: boolean; onMore?: () => void; note?: string }) {
  if (shown === 0 && !canMore && !note) return null;
  return (
    <div className="rounded-2xl border-2 border-dashed border-gold-dark bg-gold/15 p-2">
      <ol className="space-y-1">
        {hints.slice(0, shown).map((h, i) => (
          <motion.li key={i} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} className="flex gap-2 text-[15px] leading-snug">
            <Lightbulb size={18} className="mt-0.5 shrink-0 text-gold-dark" />
            <span>
              <b>힌트 {i + 1}.</b> {h}
            </span>
          </motion.li>
        ))}
      </ol>
      {canMore && onMore && (
        <button className="btn btn-gold btn-sm mt-1" onClick={onMore}>
          <Lightbulb size={18} /> 힌트 {shown + 1} 보기
        </button>
      )}
      {note && <p className="mt-1 text-sm text-wood">{note}</p>}
    </div>
  );
}
