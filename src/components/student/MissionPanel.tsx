"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { Target, Trophy } from "lucide-react";
import { AnswerInput, HintBox, QuestionCard, type QView } from "@/components/game/Calc";
import { cx, toast } from "@/components/ui/kit";
import { classifyAnswer } from "@/lib/game/errors";
import { hintsFor, unlockedHintCount } from "@/lib/game/hints";
import { bigFormat, formatFor, formatVolume, josa, measureOf, MEASURE_LABEL, UNITS, type Measure } from "@/lib/game/volume";
import { play } from "@/lib/sound";
import type { StudentView } from "@/lib/types";
import type { Act } from "./StudentGame";

function nudges(m: Measure): Record<string, string> {
  const { big: B, small: S } = UNITS[m];
  return {
    unit: `${B}${josa(m, "and")} ${S}${josa(m, "obj")} 바꿀 때는 1 ${B} = 1000 ${S}${josa(m, "obj")} 기억해요.`,
    regroup: `${S}끼리 계산할 때 1000 ${S}${josa(m, "obj")} 넘거나 모자라면 1 ${B}${josa(m, "obj")} 올리거나 빌려 와요.`,
    operation: "더하기(+)인지 빼기(−)인지 다시 한번 살펴봐요.",
    calc: `${B}${josa(m, "topic")} ${B}끼리, ${S}${josa(m, "topic")} ${S}끼리 천천히 다시 계산해 봐요.`,
  };
}

export function toQView(q: NonNullable<StudentView["state"]>["question"]): QView {
  return { kind: q.kind, a: q.a, b: q.b, aFormat: q.a_format, bFormat: q.b_format };
}

export function MissionPanel({ v, act }: { v: StudentView; act: Act }) {
  const s = v.state!;
  const q = toQView(s.question);
  const [nudge, setNudge] = useState<string | null>(null);
  const hints = hintsFor(q);
  const hintsEnabled = v.room.settings.hintsEnabled;
  const hintsAllowed = hintsEnabled || s.hint_granted > 0;
  const unlocked = Math.min(hints.length, unlockedHintCount(s.wrong_attempts, s.hint_granted, hintsEnabled));
  const m: Measure = s.target_unit ?? measureOf(q.aFormat);
  const size = s.hand_size ?? 2;
  const matching = s.target_ml != null ? s.hand.filter((c) => c.value_ml === s.target_ml && measureOf(c.format) === m).length : 0;
  const NUDGE = nudges(m);

  const submit = async (total: number, l: number | null, ml: number | null) => {
    const args = v.room.settings.answerFormat === "lml" ? { p_l: l, p_ml: ml } : { p_total: total };
    const r = await act<{ correct: boolean }>("submit_answer", args);
    if (!r) return;
    if (r.correct) {
      play("correct");
      setNudge(null);
      toast(`정답이에요! 이제 ${MEASURE_LABEL[m]}가 같은 카드 ${size}장을 모아요.`, "good");
    } else {
      play("wrong");
      setNudge(NUDGE[classifyAnswer(q, total)] ?? NUDGE.calc);
    }
  };

  return (
    <section className="parchment @container flex flex-col gap-3 rounded-3xl p-3" aria-label="내 미션">
      <h2 className="flex items-center gap-2 text-xl">
        <Target className="text-berry" /> 내 미션
      </h2>
      <QuestionCard q={q} solved={s.question_completed} target={s.target_ml} />
      {!s.question_completed ? (
        <>
          <p className="text-center text-[15px]">계산한 답을 써 주세요.</p>
          <AnswerInput format={formatFor(m, v.room.settings.answerFormat === "ml")} onSubmit={submit} disabled={v.round?.status !== "playing"} />
          {s.wrong_attempts > 0 && (
            <motion.div key={s.wrong_attempts} initial={{ x: -6 }} animate={{ x: [6, -4, 0] }} className="rounded-xl bg-berry/10 p-2 text-center">
              <div className="font-display text-berry-dark">아쉬워요! 다시 해 볼까요? (틀린 횟수 {s.wrong_attempts})</div>
              {nudge && <div className="mt-1 text-sm">{nudge}</div>}
            </motion.div>
          )}
          {hintsAllowed && (
            <HintBox
              hints={hints}
              shown={s.hints_used}
              canMore={s.hints_used < unlocked}
              onMore={() => void act("use_hint")}
              note={
                hintsEnabled && s.hints_used >= unlocked && unlocked < hints.length
                  ? s.wrong_attempts < 2
                    ? "두 번 틀리면 힌트가 열려요."
                    : "한 번 더 해 보면 다음 힌트가 열려요."
                  : undefined
              }
            />
          )}
        </>
      ) : (
        <div className="rounded-2xl bg-white/60 p-3 text-center">
          <p className="font-display text-lg">
            <b className="whitespace-nowrap text-leaf-dark">{formatVolume(s.target_ml!, bigFormat(m))}</b>
            {josa(m, "and")} {MEASURE_LABEL[m]}가 같은 물약 카드 <b>{size}장</b>을 모으면 미션 완료!
          </p>
          {v.room.settings.showMatchHints && !s.mission_completed && (
            <div className="mt-2 flex items-center justify-center gap-1.5" aria-label={`같은 카드 ${matching}장 / ${size}장`}>
              {Array.from({ length: size }, (_, i) => (
                <span key={i} className={cx("h-5 rounded-full border-2 border-wood-dark", size > 3 ? "w-7" : "w-10", i < matching ? "bg-leaf" : "bg-parchment-dark")} />
              ))}
              <span className="ml-1 font-display">
                {matching}/{size}
              </span>
            </div>
          )}
          {s.mission_completed && (
            <p className="mt-2 flex items-center justify-center gap-1 font-display text-xl text-leaf-dark">
              <Trophy /> 미션 완료!
            </p>
          )}
        </div>
      )}
      <dl className="grid grid-cols-3 gap-1 text-center text-sm">
        <div className="rounded-xl bg-white/50 py-1">
          <dt>이김</dt>
          <dd className="font-display text-lg">{s.wins}</dd>
        </div>
        <div className="rounded-xl bg-white/50 py-1">
          <dt>짐</dt>
          <dd className="font-display text-lg">{s.losses}</dd>
        </div>
        <div className="rounded-xl bg-white/50 py-1">
          <dt>바꾼 횟수</dt>
          <dd className="font-display text-lg">{s.exchange_count}</dd>
        </div>
      </dl>
    </section>
  );
}
