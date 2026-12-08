"use client";

import { Crown, Flag } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { Cabin } from "@/components/art/Scenery";
import { cx } from "@/components/ui/kit";
import { formatAmount } from "@/lib/game/volume";
import type { StudentView } from "@/lib/types";

const REASON: Record<string, string> = {
  time_up: "시간이 다 되었어요.",
  all_done: "모두 산장에 도착했어요!",
  first_win: "1등이 정해져서 게임이 끝났어요.",
  teacher: "선생님이 게임을 끝냈어요.",
};

export function RoundOver({ v }: { v: StudentView }) {
  const s = v.state;
  const b = v.board;
  const myRank = b?.finishers.findIndex((f) => f.id === v.me.id) ?? -1;
  const winner = b?.teams?.find((t) => t.id === b.winner_team_id);
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-center gap-4 p-4">
      <section className="parchment w-full rounded-3xl p-5 text-center">
        <Flag className="mx-auto text-berry" size={40} />
        <h2 className="text-3xl">게임 끝!</h2>
        <p className="text-lg">{REASON[v.round?.finish_reason ?? ""] ?? "이번 게임이 끝났어요."}</p>
        <div className="mt-3 flex flex-col items-center">
          {s?.mission_completed ? (
            <>
              <div className="relative w-52">
                <Cabin className="w-full" />
                <Animal id={v.me.avatar} size={84} mood="happy" className="absolute -bottom-1 left-1/2 -translate-x-1/2" />
              </div>
              <p className="mt-2 font-display text-2xl text-leaf-dark">
                미션 완료!{myRank >= 0 && v.room.settings.showRanking !== "none" ? ` (${myRank + 1}번째 도착)` : ""}
              </p>
            </>
          ) : (
            <>
              <Animal id={v.me.avatar} size={110} />
              <p className="mt-2 font-display text-xl">이번에는 아쉽지만, 계산을 끝까지 해낸 것도 멋져요!</p>
              {s?.target_ml != null && <p className="text-wood">내 물약: {formatAmount(s.target_ml, s.target_unit ?? "volume")} = {formatAmount(s.target_ml, s.target_unit ?? "volume", true)}</p>}
            </>
          )}
        </div>
        {winner && (
          <p className="mt-3 flex items-center justify-center gap-2 font-display text-2xl">
            <Crown className="text-gold-dark" /> 1등 모둠: {winner.name}
          </p>
        )}
      </section>
      {b && v.room.settings.showRanking !== "none" && b.finishers.length > 0 && (
        <section className="parchment w-full rounded-3xl p-4">
          <h3 className="mb-2 text-xl">도착 순서</h3>
          <ol className="grid gap-1 sm:grid-cols-2">
            {b.finishers.map((f, i) => (
              <li key={f.id} className={cx("flex items-center gap-2 rounded-xl bg-white/60 px-2 py-1", f.id === v.me.id && "ring-2 ring-gold")}>
                <span className="w-6 font-display text-lg">{i + 1}</span>
                <Animal id={f.avatar} size={30} />
                <span className="truncate font-display">{f.name}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
      <p className="rounded-2xl bg-night-dark/60 px-4 py-2 font-display text-parchment">선생님이 다음 게임을 준비하면 자동으로 시작돼요.</p>
    </main>
  );
}
