"use client";

import { useEffect, useRef, useState } from "react";
import { Gift } from "lucide-react";
import { AnswerInput } from "@/components/game/Calc";
import { PotionCard } from "@/components/game/PotionCard";
import { Modal, toast } from "@/components/ui/kit";
import { convertAnswerFormat, convertMeasure } from "@/lib/game/questions";
import { josa, MEASURE_LABEL, measureOf, UNITS, unitFact } from "@/lib/game/volume";
import { play } from "@/lib/sound";
import type { StudentView } from "@/lib/types";
import type { Act } from "./StudentGame";

const REASON: Record<string, string> = {
  lose_streak: "여러 번 아쉽게 졌지요? 보급 상자가 도와줄게요.",
  idle: "오랫동안 카드를 못 바꿨지요? 보급 상자가 도와줄게요.",
  no_opponent: "대결할 친구가 없어서 보급 상자가 열렸어요.",
  teacher: "선생님이 보급 상자를 보내 주셨어요!",
  stall: "모두 카드를 찾기 어려워해서 보급 상자가 열렸어요.",
};

export function SupplyFlow({ v, act, open, onClose }: { v: StudentView; act: Act; open: boolean; onClose: () => void }) {
  const s = v.state!;
  const offer = s.offer;
  const unit = s.target_unit ?? (s.question ? measureOf(s.question.a_format) : "volume");
  const [pick, setPick] = useState<string | null>(null);
  const [give, setGive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hadOffer = useRef(false);

  useEffect(() => {
    if (offer) hadOffer.current = true;
    else if (hadOffer.current) {
      hadOffer.current = false;
      setPick(null);
      setGive(null);
      onClose();
    }
  }, [offer, onClose]);

  const close = async () => {
    if (offer) await act("close_supply", { p_offer_id: offer.id });
    onClose();
  };

  return (
    <Modal
      open={open && !s.mission_completed}
      onClose={() => void close()}
      title={
        <span className="flex items-center gap-2">
          <Gift className="text-gold-dark" /> 보급 상자
        </span>
      }
      wide={offer?.status === "choosing"}
    >
      {!offer && (
        <div className="text-center">
          <p className="mb-2 text-lg">{REASON[s.supply.reason ?? ""] ?? "보급 상자를 열 수 있어요."}</p>
          <p className="mb-4 text-wood">단위 바꾸기 문제를 맞히면, 카드 3장 중 하나를 골라 내 카드와 바꿀 수 있어요.</p>
          <button
            className="btn btn-gold btn-lg"
            disabled={busy || !s.supply.eligible}
            onClick={async () => {
              setBusy(true);
              play("supply");
              await act("open_supply");
              setBusy(false);
            }}
          >
            <Gift /> 상자 열기
          </button>
        </div>
      )}
      {offer?.status === "question" && (
        <div className="flex flex-col items-center gap-3 text-center">
          <p className="rounded-2xl bg-white/80 px-4 py-3 font-display text-2xl">{offer.question_text}</p>
          <AnswerInput
            format={convertAnswerFormat(offer.question_type)}
            onSubmit={async (total) => {
              const r = await act<{ correct: boolean }>("answer_supply", { p_offer_id: offer.id, p_answer: total });
              if (r?.correct) play("correct");
              else if (r) {
                play("wrong");
                toast(`다시 생각해 봐요. ${unitFact(convertMeasure(offer.question_type))}예요!`, "bad");
              }
            }}
          />
          {offer.wrong_answers > 0 && <p className="text-sm text-wood">틀린 횟수 {offer.wrong_answers}번 · 천천히 다시 해 봐요.</p>}
        </div>
      )}
      {offer?.status === "choosing" && (
        <div className="flex flex-col items-center gap-3">
          <p className="text-center font-display text-xl">정답! 세 카드 중 내 계산 결과와 {MEASURE_LABEL[unit]}가 같은 카드를 골라요.</p>
          <div className="flex flex-wrap justify-center gap-3 pb-3">
            {offer.cards.map((c) => (
              <PotionCard key={c.id} card={c} size="sm" selected={pick === c.id} mark={pick === c.id ? "take" : undefined} label={pick === c.id ? "가져오기" : undefined} onClick={() => setPick(c.id)} />
            ))}
          </div>
          <p className="font-display text-lg">내 카드 중 상자에 넣을 카드</p>
          <div className="flex flex-wrap justify-center gap-x-2 gap-y-4 pb-3">
            {s.hand.map((c) => (
              <PotionCard
                key={c.id}
                card={c}
                size="sm"
                selected={give === c.id}
                mark={give === c.id ? "give" : undefined}
                label={c.protected ? "보호 중" : give === c.id ? "넣기" : undefined}
                disabled={c.protected}
                onClick={() => setGive(c.id)}
              />
            ))}
          </div>
          {offer.wrong_picks > 0 && (
            <p className="text-sm text-wood">
              다른 카드를 골라 봐요. {UNITS[unit].big}{josa(unit, "and")} {UNITS[unit].small}{josa(unit, "obj")} 같은 단위로 바꿔 비교해요.
            </p>
          )}
          <button
            className="btn btn-green btn-lg"
            disabled={!pick || !give || busy}
            onClick={async () => {
              setBusy(true);
              const r = await act<{ ok: boolean; code?: string }>("pick_supply", { p_offer_id: offer.id, p_card_id: pick, p_give_card_id: give });
              if (r && !r.ok) {
                play("wrong");
                toast(`그 카드는 내 목표와 ${MEASURE_LABEL[unit]}가 달라요. 다시 골라 봐요!`, "bad");
                setPick(null);
              } else if (r?.ok) play("swap");
              setBusy(false);
            }}
          >
            이 카드로 바꾸기
          </button>
        </div>
      )}
    </Modal>
  );
}
