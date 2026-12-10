"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Heart, Sparkle } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { Cabin } from "@/components/art/Scenery";
import { AnswerInput, QuestionCard } from "@/components/game/Calc";
import { PotionCard } from "@/components/game/PotionCard";
import { cx, toast } from "@/components/ui/kit";
import { CHEERS } from "@/lib/game/characters";
import { convertAnswerFormat, convertQuestionText, generateExtraMission, type ExtraMission } from "@/lib/game/questions";
import { secureRng } from "@/lib/game/random";
import { MEASURE_LABEL, bigFormat, formatVolume, josa, measureOf } from "@/lib/game/volume";
import { play } from "@/lib/sound";
import type { StudentView } from "@/lib/types";
import type { Act } from "./StudentGame";

export function AfterMission({ v, act }: { v: StudentView; act: Act }) {
  const s = v.state!;
  const [cool, setCool] = useState(false);
  const [extra, setExtraState] = useState<ExtraMission | null>(null);
  const [extraSeq, setExtraSeq] = useState(0); // 문제마다 고유한 번호(같은 문제가 다시 나와도 입력칸을 새로 만든다)
  const setExtra = (m: ExtraMission | null) => {
    setExtraState(m);
    setExtraSeq((n) => n + 1);
  };
  const rank = v.board?.finishers.findIndex((f) => f.id === v.me.id);

  // 화면을 떠난 뒤에 쿨다운 타이머가 상태를 바꾸지 않도록 정리한다
  const coolTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (coolTimer.current) clearTimeout(coolTimer.current);
  }, []);
  const cheer = async (id: string) => {
    if (cool) return;
    setCool(true);
    const r = await act("send_cheer", { p_cheer: id });
    if (r) {
      play("cheer");
      toast("응원을 보냈어요!", "good");
    }
    if (coolTimer.current) clearTimeout(coolTimer.current);
    coolTimer.current = setTimeout(() => setCool(false), r ? 8000 : 1500);
  };

  const answering = useRef(false);
  const answer = async (correct: boolean) => {
    if (answering.current) return;
    answering.current = true;
    try {
      await act("record_extra", { p_correct: correct }, { quiet: true });
    } finally {
      answering.current = false;
    }
    if (correct) {
      play("correct");
      toast("정답! 멋져요!", "good");
      setExtra(generateExtraMission(secureRng, "mixed", v.room.settings.step, v.room.settings.measure ?? "volume"));
    } else {
      play("wrong");
      toast("다시 해 볼까요?", "bad");
    }
  };

  return (
    <div className="flex w-full flex-col items-center gap-3 text-center">
      <div className="relative w-56">
        <Cabin className="w-full" />
        <motion.div className="absolute -bottom-2 left-1/2 -translate-x-1/2" initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }}>
          <Animal id={v.me.avatar} size={90} mood="happy" />
        </motion.div>
      </div>
      <h3 className="font-display text-3xl text-leaf-dark">산장에 도착했어요!</h3>
      {rank != null && rank >= 0 && v.room.settings.showRanking !== "none" && <p className="font-display text-xl">{rank + 1}번째로 미션을 완료했어요.</p>}
      <div className="w-full max-w-lg rounded-2xl bg-white/60 p-3">
        <p className="mb-2 flex items-center justify-center gap-1 font-display text-lg">
          <Heart className="text-berry" size={20} /> {v.room.mode === "team" ? "모둠 친구들에게 응원 보내기" : "친구들에게 응원 보내기"}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {CHEERS.map((c) => (
            <button key={c.id} className="btn btn-paper btn-sm" disabled={cool} onClick={() => void cheer(c.id)}>
              {c.text}
            </button>
          ))}
        </div>
      </div>
      <div className="w-full max-w-lg rounded-2xl bg-white/60 p-3">
        <p className="mb-2 flex items-center justify-center gap-1 font-display text-lg">
          <Sparkle className="text-gold-dark" size={20} /> 추가 미션 (순위와 상관없어요) · 맞힌 문제 {s.extra_solved}
        </p>
        {!extra ? (
          <button className="btn btn-gold" onClick={() => setExtra(generateExtraMission(secureRng, "mixed", v.room.settings.step, v.room.settings.measure ?? "volume"))}>
            추가 미션 도전!
          </button>
        ) : (
          <ExtraView key={extraSeq} m={extra} onAnswer={answer} />
        )}
      </div>
    </div>
  );
}

export function ExtraView({ m, onAnswer }: { m: ExtraMission; onAnswer: (correct: boolean) => void }) {
  if (m.type === "convert") {
    return (
      <div className="flex flex-col items-center gap-2">
        <p className="font-display text-xl">{convertQuestionText(m.q)}</p>
        <AnswerInput key="convert" format={convertAnswerFormat(m.q.kind)} onSubmit={(t) => onAnswer(t === m.answer)} />
      </div>
    );
  }
  if (m.type === "calc") {
    return (
      <div className="@container mx-auto flex w-full max-w-[320px] flex-col items-center gap-2">
        <QuestionCard q={m.q} compact />
        <AnswerInput key="calc" format={bigFormat(measureOf(m.q.aFormat))} onSubmit={(t) => onAnswer(t === m.answer)} />
      </div>
    );
  }
  const unit = measureOf(m.targetFormat);
  return (
    <div className="flex flex-col items-center gap-2">
      <p className="font-display text-xl">
        <b>{formatVolume(m.target, m.targetFormat)}</b>
        {josa(unit, "and")} {MEASURE_LABEL[unit]}가 같은 카드를 골라요.
      </p>
      <div className={cx("flex flex-wrap justify-center gap-2")}>
        {m.options.map((o, i) => (
          <PotionCard key={i + "-" + o.value} card={{ id: `x${o.value}-${i}`, text: formatVolume(o.value, o.format) }} size="sm" onClick={() => onAnswer(o.value === m.answer)} />
        ))}
      </div>
    </div>
  );
}
