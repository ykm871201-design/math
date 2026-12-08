"use client";

import { useState } from "react";
import { ArrowLeftRight, SkipForward } from "lucide-react";
import { PotionCard } from "./PotionCard";
import { CountdownRing } from "./Battle";
import type { CardView } from "@/lib/types";

/** 이긴 사람: 상대 카드 1장 가져오기 + 내 카드 1장 주기 */
export function ExchangePicker({
  oppCards,
  myCards,
  onConfirm,
  onSkip,
  seconds,
  total,
  busy,
  oppName,
}: {
  oppCards: CardView[];
  myCards: CardView[];
  onConfirm: (takeId: string, giveId: string) => void;
  onSkip: () => void;
  seconds: number | null;
  total: number;
  busy?: boolean;
  oppName: string;
}) {
  const [take, setTake] = useState<string | null>(null);
  const [give, setGive] = useState<string | null>(null);
  // 카드가 많으면(5장 모으기) 두 줄로 쌓아 카드가 잘리지 않게 한다
  const many = Math.max(oppCards.length, myCards.length) > 3;
  return (
    <div className="flex w-full flex-col items-center gap-3">
      <div className="flex w-full items-center justify-between gap-2">
        <h3 className="font-display text-2xl text-leaf-dark">이겼어요! 카드를 바꿔요</h3>
        <CountdownRing seconds={seconds} total={total} />
      </div>
      <div className={many ? "grid w-full gap-2" : "grid w-full gap-2 sm:grid-cols-2"}>
      <div className="rounded-2xl bg-white/50 p-2">
        <p className="mb-1 font-display text-lg">① {oppName}의 카드에서 가져올 카드 1장</p>
        <div className="flex flex-wrap justify-center gap-x-2 gap-y-6 pb-3 pt-3">
          {oppCards.map((c) => (
            <PotionCard
              key={c.id}
              card={c}
              size="sm"
              selected={take === c.id}
              mark={take === c.id ? "take" : undefined}
              label={c.protected ? "보호 중" : take === c.id ? "가져오기" : undefined}
              disabled={c.protected || busy}
              onClick={() => setTake(c.id)}
            />
          ))}
        </div>
      </div>
      <div className="rounded-2xl bg-white/50 p-2">
        <p className="mb-1 font-display text-lg">② 내 카드에서 줄 카드 1장</p>
        <div className="flex flex-wrap justify-center gap-x-2 gap-y-6 pb-3 pt-3">
          {myCards.map((c) => (
            <PotionCard
              key={c.id}
              card={c}
              size="sm"
              selected={give === c.id}
              mark={give === c.id ? "give" : undefined}
              label={c.protected ? "보호 중" : give === c.id ? "주기" : undefined}
              disabled={c.protected || busy}
              onClick={() => setGive(c.id)}
            />
          ))}
        </div>
      </div>
      </div>
      <div className="flex flex-wrap justify-center gap-3">
        <button className="btn btn-green btn-lg" disabled={!take || !give || busy} onClick={() => take && give && onConfirm(take, give)}>
          <ArrowLeftRight /> 카드 바꾸기
        </button>
        <button className="btn btn-paper" disabled={busy} onClick={onSkip}>
          <SkipForward size={20} /> 바꾸지 않기
        </button>
      </div>
    </div>
  );
}
