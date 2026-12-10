"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Maximize, Minimize, Volume2, VolumeX, X } from "lucide-react";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { play } from "@/lib/sound";

export function cx(...a: (string | false | null | undefined)[]) {
  return a.filter(Boolean).join(" ");
}

export function WoodSign({ children, className, as: Tag = "h1" }: { children: ReactNode; className?: string; as?: "h1" | "h2" | "h3" | "div" }) {
  return <Tag className={cx("wood wood-sign inline-block text-center font-display text-parchment", className)}>{children}</Tag>;
}

export function Parchment({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("parchment rounded-3xl", className)}>{children}</div>;
}

export function Spinner({ label = "불러오는 중…" }: { label?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 p-6 text-parchment" role="status">
      <div className="h-12 w-12 animate-spin rounded-full border-4 border-gold border-t-transparent" />
      <span className="font-display text-lg">{label}</span>
    </div>
  );
}

/** 서버 렌더링 없이 브라우저에서만 그리는 영역 */
const emptySub = () => () => {};
export function useMounted() {
  return useSyncExternalStore(emptySub, () => true, () => false);
}
export function ClientOnly({ children, fallback = null }: { children: ReactNode; fallback?: ReactNode }) {
  return useMounted() ? <>{children}</> : <>{fallback}</>;
}

export function Modal({
  open,
  onClose,
  title,
  children,
  wide,
  closeOnBackdrop = true,
}: {
  open: boolean;
  onClose?: () => void;
  title?: ReactNode;
  children: ReactNode;
  wide?: boolean;
  /** false면 바깥(어두운 곳)을 눌러도 닫히지 않는다 — 진행 중인 일을 실수로 잃지 않게 */
  closeOnBackdrop?: boolean;
}) {
  // Esc 키로 닫기 (닫을 수 있는 창만)
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center bg-night-dark/60 p-3 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={closeOnBackdrop ? onClose : undefined}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            className={cx("parchment relative max-h-[92dvh] w-full overflow-y-auto rounded-3xl p-5 scroll-thin", wide ? "max-w-4xl" : "max-w-lg")}
            initial={{ scale: 0.9, y: 20 }}
            animate={{ scale: 1, y: 0 }}
            exit={{ scale: 0.9, y: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            {onClose && (
              <button className="absolute right-3 top-3 rounded-full p-1 text-wood hover:bg-gold/30" onClick={onClose} aria-label="닫기">
                <X size={26} />
              </button>
            )}
            {title && <h2 className="mb-3 pr-8 font-display text-2xl text-wood-dark">{title}</h2>}
            {children}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx("flex cursor-pointer items-center justify-between gap-3 py-1.5", disabled && "cursor-not-allowed opacity-60")}>
      <span>
        <span className="font-display text-lg">{label}</span>
        {hint && <span className="block text-sm text-wood">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative h-8 w-14 shrink-0 rounded-full border-[3px] border-wood-dark transition-colors",
          checked ? "bg-leaf" : "bg-parchment-dark",
        )}
      >
        <span className={cx("absolute top-0.5 h-5 w-5 rounded-full border-2 border-wood-dark bg-white transition-all", checked ? "left-7" : "left-0.5")} />
      </button>
    </label>
  );
}

/** 하단 알림(토스트) */
type ToastKind = "info" | "good" | "bad";
interface ToastItem { id: number; text: string; kind: ToastKind }
let toastId = 0;
const toastListeners = new Set<(t: ToastItem) => void>();
export function toast(text: string, kind: ToastKind = "info") {
  const t = { id: ++toastId, text, kind };
  toastListeners.forEach((l) => l(t));
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    const l = (t: ToastItem) => {
      setItems((x) => [...x.slice(-2), t]);
      setTimeout(() => setItems((x) => x.filter((y) => y.id !== t.id)), 3600);
    };
    toastListeners.add(l);
    return () => {
      toastListeners.delete(l);
    };
  }, []);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-3" aria-live="polite">
      <AnimatePresence>
        {items.map((t) => (
          <motion.div
            key={t.id}
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 10 }}
            className={cx(
              "max-w-xl rounded-2xl border-[3px] px-5 py-3 text-center font-display text-lg shadow-lg",
              t.kind === "good" && "border-leaf-dark bg-[#e3f4e8] text-leaf-dark",
              t.kind === "bad" && "border-berry-dark bg-[#fde8e2] text-berry-dark",
              t.kind === "info" && "border-wood-dark bg-parchment text-wood-dark",
            )}
          >
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

export function SoundButton({ locked, className }: { locked?: boolean; className?: string }) {
  const prefs = usePrefs();
  const on = prefs.sound && !locked;
  return (
    <button
      className={cx("btn btn-paper btn-sm", className)}
      onClick={() => {
        setPrefs({ sound: !prefs.sound });
        if (!prefs.sound) setTimeout(() => play("tap"), 30);
      }}
      disabled={locked}
      aria-label={on ? "소리 끄기" : "소리 켜기"}
      title={locked ? "선생님이 소리를 잠갔어요" : on ? "소리 끄기" : "소리 켜기"}
    >
      {on ? <Volume2 size={20} /> : <VolumeX size={20} />}
    </button>
  );
}

export function FullscreenButton({ className, label }: { className?: string; label?: string }) {
  const [fs, setFs] = useState(false);
  useEffect(() => {
    const h = () => setFs(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", h);
    return () => document.removeEventListener("fullscreenchange", h);
  }, []);
  return (
    <button
      className={cx("btn btn-paper btn-sm", className)}
      onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.().catch(() => {});
      }}
      aria-label={fs ? "전체 화면 끝내기" : "전체 화면"}
      title={fs ? "전체 화면 끝내기" : "전체 화면"}
    >
      {fs ? <Minimize size={20} /> : <Maximize size={20} />}
      {label}
    </button>
  );
}

export function ConfigMissing() {
  return (
    <Parchment className="mx-auto max-w-xl p-6 text-center">
      <h2 className="mb-2 font-display text-2xl">서버 연결 설정이 필요해요</h2>
      <p className="mb-2">
        실시간 게임을 하려면 Supabase 주소와 공개 키를 환경 변수로 넣어야 해요.
        <br />
        <code className="rounded bg-parchment-dark px-1">NEXT_PUBLIC_SUPABASE_URL</code>,{" "}
        <code className="rounded bg-parchment-dark px-1">NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY</code>
      </p>
      <p className="text-sm text-wood">docs/SETUP.md(배포하기)의 7단계 환경 변수를 확인해 주세요. 혼자 연습하기는 설정 없이도 할 수 있어요.</p>
    </Parchment>
  );
}

export function ErrorBox({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <Parchment className="mx-auto max-w-md p-6 text-center">
      <p className="mb-4 font-display text-xl">{text}</p>
      {onRetry && (
        <button className="btn btn-gold" onClick={onRetry}>
          다시 시도
        </button>
      )}
    </Parchment>
  );
}
