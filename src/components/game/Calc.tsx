"use client";

import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { motion } from "motion/react";
import { Lightbulb, Send } from "lucide-react";
import { cx } from "@/components/ui/kit";
import { calcSymbol } from "@/lib/game/questions";
import {
  answerErrorText,
  columnsOf,
  formatVolume,
  isSmallOnly,
  measureOf,
  parseLmlAnswer,
  parseMlAnswer,
  smallFormat,
  bigFormat,
  UNITS,
  type VolumeFormat,
} from "@/lib/game/volume";

export interface QView {
  kind: "add" | "sub";
  a: number;
  b: number;
  aFormat: VolumeFormat;
  bFormat: VolumeFormat;
}

/**
 * 세로셈 칸: [기호] [큰 단위 수] [L·kg] [작은 단위 수] [mL·g]
 * 계산 카드와 답 칸이 같은 칸 너비(em)를 써서, 위아래로 L는 L끼리, mL는 mL끼리 줄이 맞는다.
 */
const GRID_COLS = "1em 1.7em 1.45em 2.9em 1.6em";
/** 세로셈 전체 너비(em): 1 + 1.7 + 1.45 + 2.9 + 1.6 */
const GRID_EM = 8.65;
/**
 * 글자 크기 상한(rem 기준 → '글자 크게' 설정을 따른다). 실제 크기는 아래 gridStyle 에서
 * 가장 가까운 @container(미션 칸) 너비에 맞춰 줄어들어, 좁은 태블릿 사이드바에서도 넘치지 않는다.
 */
const GRID_SIZE = "[--calc-max:1.375rem] min-[380px]:[--calc-max:1.5625rem] sm:[--calc-max:1.6875rem]";
const GRID_SIZE_COMPACT = "[--calc-max:1.1875rem] sm:[--calc-max:1.3125rem]";
const GRID_SIZE_BIG = "sm:[--calc-max:1.875rem]";

/** 계산 카드의 테두리·안쪽 여백(약 22px)과 여유를 뺀 너비에 세로셈이 들어가도록 */
const FIT_FONT = `min(var(--calc-max, 1.6875rem), calc((100cqw - 1.75rem) / ${GRID_EM + 0.15}))`;

function gridStyle(fit = true): CSSProperties {
  return fit ? { gridTemplateColumns: GRID_COLS, fontSize: FIT_FONT } : { gridTemplateColumns: GRID_COLS };
}

function Num({ n, className }: { n: number | null; className?: string }) {
  return <span className={cx("text-right tabular-nums", className)}>{n ?? ""}</span>;
}

/** 한 줄: 기호 + 양 (표기에 따라 큰 단위·작은 단위 칸에 나누어 쓴다) */
function AmountRow({ sign, value, format, className }: { sign?: ReactNode; value: number; format: VolumeFormat; className?: string }) {
  const u = UNITS[measureOf(format)];
  const { big, small } = columnsOf(value, format);
  return (
    <>
      <span className={cx("text-center", className)}>{sign}</span>
      <Num n={big} className={className} />
      <span className={cx("pl-[0.15em] text-left", className)}>{big != null ? u.big : ""}</span>
      <Num n={small} className={className} />
      <span className={cx("pl-[0.15em] text-left", className)}>{small != null ? u.small : ""}</span>
    </>
  );
}

/** 계산 카드: 문제를 세로셈으로 크게 보여 준다 */
export function QuestionCard({ q, solved, target, compact }: { q: QView; solved?: boolean; target?: number | null; compact?: boolean }) {
  const m = measureOf(q.aFormat);
  const label = `${formatVolume(q.a, q.aFormat)} ${calcSymbol(q.kind)} ${formatVolume(q.b, q.bFormat)}`;
  return (
    <div className={cx("relative rounded-2xl border-[3px] border-wood bg-white/85 text-center shadow-[inset_0_-4px_0_rgba(0,0,0,.06)]", compact ? "px-2 py-2" : "px-2 py-3")}>
      <div className="mb-1 text-sm font-bold text-wood">계산 카드 · {m === "weight" ? "무게" : "들이"}</div>
      <div
        role="math"
        aria-label={label}
        className={cx("mx-auto grid w-max items-baseline font-display leading-tight text-wood-dark", compact ? GRID_SIZE_COMPACT : GRID_SIZE)}
        style={gridStyle()}
      >
        <AmountRow value={q.a} format={q.aFormat} />
        <AmountRow sign={<span className="text-berry">{calcSymbol(q.kind)}</span>} value={q.b} format={q.bFormat} />
        <span className="col-span-5 my-1 border-t-[3px] border-wood-dark/70" aria-hidden />
        {solved && target != null && (
          <motion.div initial={{ scale: 0.85, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className="col-span-5 grid items-baseline rounded-xl bg-leaf/15 py-0.5 text-leaf-dark" style={gridStyle(false)}>
            <AmountRow value={target} format={bigFormat(m)} />
          </motion.div>
        )}
      </div>
      {solved && target != null && <div className="mt-1 font-display text-base text-wood">= {formatVolume(target, smallFormat(m))}</div>}
    </div>
  );
}

/**
 * 답 입력. format 에 따라
 *  - lml / kgg : [ ] L [ ] mL  /  [ ] kg [ ] g
 *  - ml / g    : [ ] mL        /  [ ] g
 * 칸은 계산 카드의 세로셈 줄과 같은 위치에 놓인다.
 */
export function AnswerInput({
  format,
  onSubmit,
  disabled,
  big,
  compact,
}: {
  format: VolumeFormat;
  onSubmit: (totalMl: number, l: number | null, ml: number | null) => Promise<void> | void;
  disabled?: boolean;
  big?: boolean;
  compact?: boolean;
}) {
  const [l, setL] = useState("");
  const [ml, setMl] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mlRef = useRef<HTMLInputElement>(null);
  const m = measureOf(format);
  const u = UNITS[m];
  const smallOnly = isSmallOnly(format);

  const submit = async () => {
    if (busy || disabled) return;
    const r = smallOnly ? parseMlAnswer(ml) : parseLmlAnswer(l, ml);
    if (!r.ok) {
      setMsg(answerErrorText(r.reason, m));
      return;
    }
    setMsg(null);
    setBusy(true);
    try {
      await onSubmit(r.totalMl, smallOnly ? null : Number(l || 0), smallOnly ? r.totalMl : Number(ml || 0));
    } finally {
      setBusy(false);
    }
  };
  const field = "field w-full px-1! text-center text-[1em]! leading-none";
  const clean = (v: string) => v.replace(/[^\d]/g, "").slice(0, 5);
  return (
    <form
      className="flex flex-col items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className={cx("grid w-max items-center gap-y-1 font-display text-wood-dark", compact ? GRID_SIZE_COMPACT : GRID_SIZE, big && GRID_SIZE_BIG)} style={gridStyle()}>
        <span aria-hidden />
        {smallOnly ? (
          <span className="col-span-3 flex justify-end">
            <input
              ref={mlRef}
              aria-label={`${u.small} 칸`}
              className={cx(field, "w-[4.6em]!")}
              inputMode="numeric"
              pattern="[0-9]*"
              value={ml}
              disabled={disabled}
              onChange={(e) => setMl(clean(e.target.value))}
            />
          </span>
        ) : (
          <>
            <input
              aria-label={`${u.big} 칸`}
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
            <span className="pl-[0.15em]">{u.big}</span>
            <input
              ref={mlRef}
              aria-label={`${u.small} 칸`}
              className={field}
              inputMode="numeric"
              pattern="[0-9]*"
              value={ml}
              disabled={disabled}
              onChange={(e) => setMl(clean(e.target.value))}
            />
          </>
        )}
        <span className="pl-[0.15em]">{u.small}</span>
      </div>
      <button className="btn btn-green" type="submit" disabled={disabled || busy}>
        <Send size={20} /> 확인
      </button>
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
