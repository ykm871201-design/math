"use client";

import { useState } from "react";
import { motion } from "motion/react";
import { Animal } from "@/components/art/Animal";
import { Cabin, Lantern } from "@/components/art/Scenery";
import { AnswerInput } from "@/components/game/Calc";
import { cx } from "@/components/ui/kit";
import { convertAnswerFormat, convertMeasure, convertQuestionText, generateConvertQuestion, pickMeasure, type MeasureSetting } from "@/lib/game/questions";
import { secureRng } from "@/lib/game/random";
import { josa, unitFact } from "@/lib/game/volume";
import { play } from "@/lib/sound";
import type { StudentView } from "@/lib/types";

export function Lobby({ v }: { v: StudentView }) {
  const measure = v.room.settings.measure ?? "volume";
  const size = v.room.settings.handSize ?? 2;
  const quiz = v.room.settings.exchangeQuiz !== false;
  return (
    <main className="mx-auto grid w-full max-w-5xl flex-1 gap-4 p-4 md:grid-cols-2">
      <section className="parchment flex flex-col items-center rounded-3xl p-5 text-center">
        <div className="flex items-end gap-2">
          <Lantern size={28} />
          <motion.div animate={{ y: [0, -6, 0] }} transition={{ repeat: Infinity, duration: 2.4 }}>
            <Animal id={v.me.avatar} size={150} mood="happy" />
          </motion.div>
          <Lantern size={28} />
        </div>
        <h2 className="mt-2 text-3xl">{v.me.name}</h2>
        <p className="mt-1 text-lg">게임방에 잘 들어왔어요!</p>
        <p className="mt-3 rounded-2xl bg-white/60 px-4 py-2 font-display text-xl">선생님이 게임을 시작할 때까지 기다려요.</p>
        {v.team ? (
          <div className="mt-4 w-full rounded-2xl border-[3px] p-3" style={{ borderColor: v.team.color }}>
            <div className="mb-2 flex items-center justify-center gap-2 font-display text-xl">
              <Animal id={v.team.avatar} size={36} /> {v.team.name}
            </div>
            <ul className="flex flex-wrap justify-center gap-2">
              {v.team.members.map((m) => (
                <li key={m.id} className={cx("flex flex-col items-center rounded-xl bg-white/60 px-2 py-1", m.is_me && "ring-2 ring-gold")}>
                  <Animal id={m.avatar} size={44} />
                  <span className="max-w-20 truncate text-sm">{m.name}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          v.room.mode === "team" && <p className="mt-3 text-wood">곧 선생님이 모둠을 정해 줄 거예요.</p>
        )}
      </section>
      <section className="flex flex-col gap-4">
        <div className="parchment rounded-3xl p-4">
          <Cabin className="mx-auto w-48" />
          <h3 className="text-center text-xl">미리 알아 두기</h3>
          <ul className="mt-2 space-y-1 text-[15px]">
            {measure !== "weight" && (
              <>
                <li>• 1 L = 1000 mL · 1 L 800 mL = 1800 mL</li>
                <li>• L는 L끼리, mL는 mL끼리 계산해요.</li>
              </>
            )}
            {measure !== "volume" && (
              <>
                <li>• 1 kg = 1000 g · 1 kg 800 g = 1800 g</li>
                <li>• kg은 kg끼리, g은 g끼리 계산해요.</li>
              </>
            )}
            <li>• 계산 결과와 같은 양의 카드 {size}장을 모으면 미션 완료!</li>
            {quiz && <li>• 가위바위보에서 이기면 단위 바꾸기 문제를 맞혀야 카드를 가져올 수 있어요.</li>}
          </ul>
        </div>
        <WarmUp measure={measure} step={v.room.settings.step} />
      </section>
    </main>
  );
}

/** 기다리는 동안 하는 준비 운동 (기록하지 않음) */
function WarmUp({ measure, step }: { measure: MeasureSetting; step: 100 | 10 }) {
  const next = () => generateConvertQuestion(secureRng, step, pickMeasure(secureRng, measure));
  const [q, setQ] = useState(next);
  const [seq, setSeq] = useState(0); // 같은 문제가 다시 나와도 입력칸을 새로 비우기 위한 번호
  const [score, setScore] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="parchment rounded-3xl p-4 text-center">
      <h3 className="text-xl">준비 운동 · 단위 바꾸기</h3>
      <p className="mb-2 text-sm text-wood">맞힌 문제 {score}개 (기록되지 않아요)</p>
      <p className="mb-2 font-display text-2xl">{convertQuestionText(q)}</p>
      <AnswerInput
        key={seq}
        format={convertAnswerFormat(q.kind)}
        onSubmit={(t) => {
          if (t === q.value) {
            play("correct");
            setScore((s) => s + 1);
            setMsg("정답!");
            setQ(next());
            setSeq((n) => n + 1);
          } else {
            play("wrong");
            setMsg(`다시 해 볼까요? ${unitFact(convertMeasure(q.kind))}${josa(convertMeasure(q.kind), "is")}!`);
          }
        }}
      />
      {msg && <p className="mt-1 font-display text-lg">{msg}</p>}
    </div>
  );
}
