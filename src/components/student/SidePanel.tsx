"use client";

import { AnimatePresence, motion } from "motion/react";
import { Calculator, Check, Crown, Search, Swords, WifiOff } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { cx } from "@/components/ui/kit";
import { CHEERS } from "@/lib/game/characters";
import type { StudentView } from "@/lib/types";

export function SidePanel({ v }: { v: StudentView }) {
  return (
    <aside className="flex flex-col gap-3" aria-label="진행 현황">
      <Cheers v={v} />
      {v.team && <TeamBox v={v} />}
      <Board v={v} />
    </aside>
  );
}

function TeamBox({ v }: { v: StudentView }) {
  const t = v.team!;
  const size = v.state?.hand_size ?? v.room.settings.handSize ?? 2;
  return (
    <section className="parchment rounded-3xl p-3">
      <h2 className="mb-2 flex items-center gap-2 text-lg">
        <Animal id={t.avatar} size={30} /> 우리 모둠 · {t.name}
      </h2>
      <ul className="space-y-1">
        {t.members.map((m) => (
          <li key={m.id} className={cx("flex items-center gap-2 rounded-xl px-2 py-1", m.is_me ? "bg-gold/30" : "bg-white/50", !m.online && "opacity-60")}>
            <Animal id={m.avatar} size={30} />
            <span className="flex-1 truncate font-display">{m.name}{m.is_me && " (나)"}</span>
            {!m.online && <WifiOff size={14} aria-label="연결 끊김" />}
            {m.mission_completed ? (
              <span className="chip border-leaf-dark bg-leaf text-white"><Check size={14} /> 완료</span>
            ) : m.question_completed ? (
              <span className="chip bg-ice/60">{m.progress != null ? `모으는 중 ${m.progress}/${size}` : "모으는 중"}</span>
            ) : (
              <span className="chip bg-parchment-dark"><Calculator size={14} /> 계산 중</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Board({ v }: { v: StudentView }) {
  const b = v.board;
  if (!b) return null;
  return (
    <section className="parchment rounded-3xl p-3">
      <h2 className="mb-2 text-lg">산장 도착 현황</h2>
      <div className="mb-2 h-4 overflow-hidden rounded-full border-2 border-wood-dark bg-parchment-dark">
        <motion.div className="h-full bg-leaf" animate={{ width: `${(b.completed / Math.max(1, b.total)) * 100}%` }} />
      </div>
      <p className="mb-2 text-center font-display">
        {b.completed} / {b.total}명 도착
      </p>
      {b.teams && (
        <ul className="mb-2 space-y-1">
          {b.teams.map((t) => (
            <li key={t.id} className="flex items-center gap-2">
              <Animal id={t.avatar} size={26} />
              <span className="w-20 truncate text-sm font-bold">{t.name}</span>
              <div className="h-3 flex-1 overflow-hidden rounded-full bg-parchment-dark">
                <div className="h-full" style={{ width: `${(t.completed / Math.max(1, t.members)) * 100}%`, background: t.color }} />
              </div>
              <span className="w-9 text-right text-sm">{t.completed}/{t.members}</span>
              {b.winner_team_id === t.id && <Crown size={16} className="text-gold-dark" aria-label="1등" />}
            </li>
          ))}
        </ul>
      )}
      {b.finishers.length > 0 && (
        <>
          <h3 className="mb-1 text-base">먼저 도착한 친구</h3>
          <ol className="space-y-0.5">
            {b.finishers.slice(0, 10).map((f, i) => (
              <li key={f.id} className={cx("flex items-center gap-2 rounded-lg px-1", f.id === v.me.id && "bg-gold/30")}>
                <span className="w-5 text-center font-display">{i + 1}</span>
                <Animal id={f.avatar} size={24} />
                <span className="truncate">{f.name}</span>
              </li>
            ))}
          </ol>
        </>
      )}
      {!b.teams && v.state && !v.state.mission_completed && (
        <p className="mt-1 flex items-center gap-1 text-sm text-wood">
          {v.state.phase === "searching" ? <Search size={14} /> : <Swords size={14} />} 끝까지 힘내요!
        </p>
      )}
    </section>
  );
}

function Cheers({ v }: { v: StudentView }) {
  const text = (id: string) => CHEERS.find((c) => c.id === id)?.text ?? "";
  return (
    <div className="pointer-events-none fixed right-3 top-20 z-30 flex w-64 flex-col items-end gap-2" aria-live="polite">
      <AnimatePresence>
        {v.cheers.slice(0, 3).map((c) => (
          <motion.div
            key={c.id}
            initial={{ x: 80, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex items-center gap-2 rounded-2xl border-[3px] border-gold-dark bg-parchment px-3 py-1 shadow-lg"
          >
            <Animal id={c.avatar} size={34} mood="happy" />
            <span className="font-display">
              {c.from}: {text(c.cheer)}
            </span>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
