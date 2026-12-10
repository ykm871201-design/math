"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeftRight, Gift, PartyPopper, Search, Shield, ShieldOff, X } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { CountdownRing, Fighter, RpsPicker, RpsReveal } from "@/components/game/Battle";
import { ExchangePicker } from "@/components/game/ExchangePicker";
import { PotionCard } from "@/components/game/PotionCard";
import { cx, toast } from "@/components/ui/kit";
import { useCountdown, useDeadlineTick } from "@/lib/live";
import { AnswerInput } from "@/components/game/Calc";
import { convertAnswerFormat, convertMeasure } from "@/lib/game/questions";
import { josa, measureOf, unitFact } from "@/lib/game/volume";
import { uuidv4 } from "@/lib/uuid";
import { play } from "@/lib/sound";
import { STORAGE_KEYS, storageGet, storageSet } from "@/lib/storage";
import { supplyButtonState } from "@/lib/game/supply";
import { ERROR_TEXT } from "@/lib/supabase/errors";
import type { RpsChoice } from "@/lib/game/rps";
import type { StudentView } from "@/lib/types";
import type { Act } from "./StudentGame";
import { SupplyFlow } from "./SupplyFlow";
import { AfterMission } from "./AfterMission";

const RESULT_TEXT: Record<string, string> = {
  timeout: "시간이 지나서 이번 대결은 취소됐어요.",
  disconnected: "상대 친구의 연결이 끊겨서 대결이 끝났어요.",
  teacher: "선생님이 대결을 정리했어요.",
  kicked: "상대 친구가 게임에서 나갔어요.",
  left: "상대 친구가 게임에서 나갔어요.",
  round_end: "게임 시간이 끝났어요.",
  skipped: "이번에는 카드를 바꾸지 않았어요.",
  exchange_timeout: "카드를 고르는 시간이 지나 바꾸지 않았어요.",
};

export function CenterStage({ v, act, serverNow, refresh }: { v: StudentView; act: Act; serverNow: () => number; refresh: () => void }) {
  const s = v.state!;
  const m = v.match;
  const [supplyOpen, setSupplyOpen] = useState(false);
  // 확인한 대결 결과는 새로고침해도 다시 띄우지 않는다
  const [dismissed, setDismissedState] = useState<string | null>(() => storageGet("session", STORAGE_KEYS.dismissedMatch));
  const setDismissed = (id: string) => {
    setDismissedState(id);
    storageSet("session", STORAGE_KEYS.dismissedMatch, id);
  };
  const playing = v.round?.status === "playing";

  // 마감 시각 지나면 서버 정비
  // (일시정지 중에는 마감 시각이 멈춰 있으므로 요청하지 않는다)
  useDeadlineTick(
    v.room.id,
    !playing ? null : m?.status === "choosing" ? m.selection_deadline : m?.status === "exchange" ? m.exchange_deadline : null,
    serverNow,
    refresh,
  );

  const showMatch = m && !(m.status !== "choosing" && m.status !== "exchange" && dismissed === m.id);

  // "친구 만나기"를 누르면 서버 응답을 기다리지 않고 바로 찾는 화면으로 바꾼다.
  // 응답 뒤 새 화면 데이터가 도착하면 서버 상태를 그대로 따른다. 실패하면 원래 화면으로 돌아간다.
  const vRef = useRef(v);
  useEffect(() => {
    vRef.current = v;
  }, [v]);
  const [search, setSearch] = useState<{ after: StudentView | null } | null>(null);
  const optimisticSearch = !!search && s.phase === "idle" && !showMatch && (search.after === null || search.after === v);
  // 늦게 도착한 「찾기」 응답이 그 사이 누른 「그만 찾기」를 덮어쓰지 않도록 요청마다 번호를 붙인다
  const searchSeqRef = useRef(0);
  const cancelBusyRef = useRef(false);
  const startSearch = async () => {
    const seq = ++searchSeqRef.current;
    setSearch({ after: null });
    play("search");
    const r = await act("request_match");
    if (seq !== searchSeqRef.current) return;
    setSearch(r ? { after: vRef.current } : null);
  };
  const cancelSearch = async () => {
    if (cancelBusyRef.current) return;
    cancelBusyRef.current = true;
    searchSeqRef.current++;
    setSearch(null);
    try {
      await act("cancel_search");
    } finally {
      cancelBusyRef.current = false;
    }
  };

  return (
    <section className="flex min-h-[400px] flex-col gap-3" aria-label="대결 공간">
      <div className="parchment relative flex flex-1 flex-col items-center justify-center rounded-3xl p-3">
        <ExchangeBanner v={v} />
        {s.mission_completed ? (
          <AfterMission v={v} act={act} />
        ) : showMatch ? (
          <MatchView key={m!.id} v={v} act={act} serverNow={serverNow} onDismiss={() => setDismissed(m!.id)} />
        ) : s.phase === "searching" || optimisticSearch ? (
          <Searching v={v} serverNow={serverNow} onCancel={() => void cancelSearch()} />
        ) : s.phase === "away" ? (
          <p className="font-display text-2xl">다시 연결하는 중이에요…</p>
        ) : !s.question_completed ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <Animal id={v.me.avatar} size={120} mood="normal" />
            <p className="font-display text-2xl">먼저 계산 카드를 풀어 볼까요?</p>
            <p className="text-wood">답을 맞히면 친구를 만나 카드를 바꿀 수 있어요.</p>
          </div>
        ) : (
          <Idle v={v} act={act} onFind={startSearch} onSupply={() => setSupplyOpen(true)} disabled={!playing} />
        )}
      </div>
      <HandArea v={v} act={act} />
      <SupplyFlow v={v} act={act} open={supplyOpen || !!s.offer} onClose={() => setSupplyOpen(false)} />
    </section>
  );
}

function Idle({ v, act, onFind, onSupply, disabled }: { v: StudentView; act: Act; onFind: () => Promise<void>; onSupply: () => void; disabled: boolean }) {
  const s = v.state!;
  const [busy, setBusy] = useState(false);
  const size = s.hand_size ?? 2;
  const unit = s.target_unit ?? measureOf(s.question.a_format);
  const supplyBtn = supplyButtonState(v.room.settings, s.supply);
  const complete = s.target_ml != null && s.hand.length === size && s.hand.every((c) => c.value_ml === s.target_ml && measureOf(c.format) === unit);
  const findFriend = async () => {
    setBusy(true);
    try {
      await onFind();
    } finally {
      setBusy(false);
    }
  };
  const claim = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await act<{ ok: boolean; code?: string; matching?: number; need?: number }>("claim_mission");
      if (r && !r.ok) {
        play("wrong");
        toast(`아직이에요! 내 목표와 같은 카드가 ${r.matching ?? 0}장이에요. ${r.need ?? size}장을 모두 모아야 해요.`, "bad");
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      <Animal id={v.me.avatar} size={110} mood="happy" className="animate-float" />
      <button className="btn btn-gold btn-lg min-w-64" onClick={findFriend} disabled={busy || disabled}>
        <Search /> 친구 만나기
      </button>
      <div className="flex flex-wrap justify-center gap-3">
        <button className={cx("btn btn-green", complete && v.room.settings.showMatchHints && "animate-glow")} onClick={claim} disabled={busy || disabled}>
          <PartyPopper size={22} /> 미션 완료!
        </button>
        {supplyBtn.show && (
          <button className={cx("btn btn-blue", supplyBtn.enabled && "animate-glow")} onClick={onSupply} disabled={!supplyBtn.enabled || disabled} data-testid="supply-button">
            <Gift size={22} /> 보급 상자 {supplyBtn.enabled ? "열기" : ""}
          </button>
        )}
      </div>
      {supplyBtn.showWaitHint && (
        <p className="text-sm text-wood">여러 번 지거나 오래 카드를 못 바꾸면 보급 상자가 열려요. (남은 횟수 {s.supply.remaining})</p>
      )}
    </div>
  );
}

function Searching({ v, serverNow, onCancel }: { v: StudentView; serverNow: () => number; onCancel: () => void }) {
  const since = v.state!.searching_since;
  const [, setT] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setT((x) => x + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const secs = since ? Math.max(0, Math.floor((serverNow() - Date.parse(since)) / 1000)) : 0;
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <div className="relative h-36 w-36">
        <motion.div className="absolute inset-0 rounded-full border-4 border-dashed border-gold" animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 6, ease: "linear" }} />
        <div className="absolute inset-3 flex items-center justify-center">
          <Animal id={v.me.avatar} size={100} mood="wow" />
        </div>
      </div>
      <p className="font-display text-2xl">함께 대결할 친구를 찾고 있어요…</p>
      <p className="text-wood">{secs < 8 ? "잠깐만 기다려요!" : "친구가 없으면 컴퓨터 동물 친구가 와요."}</p>
      <button className="btn btn-paper" onClick={onCancel}>
        <X size={20} /> 그만 찾기
      </button>
    </div>
  );
}

function MatchView({ v, act, serverNow, onDismiss }: { v: StudentView; act: Act; serverNow: () => number; onDismiss: () => void }) {
  const m = v.match!;
  const s = v.state!;
  const [busy, setBusy] = useState(false);
  // 교환 문제를 맞힌 대결: 화면이 새 상태(카드 고르기)로 바뀔 때까지 다시 제출하지 못하게
  const [quizSolvedFor, setQuizSolvedFor] = useState<string | null>(null);
  const playing = v.round?.status === "playing";
  const selLeft = useCountdown(m.status === "choosing" ? m.selection_deadline : null, serverNow, v.round?.status === "paused" ? v.round.paused_at : null);
  const exLeft = useCountdown(m.status === "exchange" ? m.exchange_deadline : null, serverNow, v.round?.status === "paused" ? v.round.paused_at : null);
  const lastTick = useRef<number | null>(null);
  // 같은 교환(대결·가져올 카드·줄 카드)을 다시 보낼 때는 같은 요청 번호를 쓴다.
  // 서버가 처리했는데 응답만 끊긴 경우, 다시 눌러도 서버가 「이미 처리됨」으로 성공을 돌려준다.
  const exchangeReq = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    if (selLeft != null && selLeft <= 3 && selLeft > 0 && lastTick.current !== selLeft) play("tick");
    lastTick.current = selLeft;
  }, [selLeft]);

  const opp = m.opponent;
  const reveal = m.last_reveal;
  const revealOutcome = reveal ? (reveal.outcome === "draw" ? "draw" : (reveal.outcome === m.side) ? "win" : "lose") : null;
  const myMood = m.status === "exchange" || m.status === "finished" ? (m.i_won ? "happy" : "sad") : "normal";
  const oppMood = m.status === "exchange" || m.status === "finished" ? (m.i_won ? "sad" : "happy") : "normal";

  // 고른 손은 서버 응답을 기다리지 않고 바로 보여 준다 (실패하면 되돌림)
  const roundKey = `${m.id}:${m.rps_round}`;
  const [picked, setPicked] = useState<{ key: string; choice: RpsChoice } | null>(null);
  const myChoice = m.my_choice ?? (picked?.key === roundKey ? picked.choice : null);
  const choose = async (c: RpsChoice) => {
    if (busy || myChoice) return;
    setBusy(true);
    setPicked({ key: roundKey, choice: c });
    play("rps");
    try {
      const r = await act<{ ok: boolean; code?: string; expired?: boolean }>("submit_choice", { p_match_id: m.id, p_rps_round: m.rps_round, p_choice: c });
      // 오류뿐 아니라 서버가 받아 주지 않은 경우(마감 지남·이미 다음 판)에도 고른 손을 되돌린다
      if (!r?.ok) {
        setPicked((p) => (p?.key === roundKey ? null : p));
        if (r?.expired) toast("고르는 시간이 끝났어요.", "bad");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex w-full flex-col items-center gap-3">
      <div className={cx("w-full items-center justify-center gap-4 sm:gap-8", m.status === "exchange" && m.i_won ? "hidden" : "flex")}>
        <Fighter avatar={v.me.avatar} name="나" side="left" mood={myMood} />
        <div className="font-display text-4xl text-berry">VS</div>
        <Fighter
          avatar={opp.avatar}
          name={opp.name}
          sub={opp.is_computer ? "컴퓨터 친구" : opp.team?.name}
          side="right"
          mood={oppMood}
          badge={!opp.is_computer && opp.online === false ? <span className="chip bg-parchment text-xs">연결 끊김</span> : undefined}
        />
      </div>
      {m.status === "choosing" && opp.cards.length > 0 && (
        // 카드가 5장이어도 대결 줄이 넘치지 않도록 별도 줄에 (좁으면 줄바꿈)
        <div className="flex max-w-full flex-wrap justify-center gap-1" aria-label={`${opp.name}의 뒤집힌 카드 ${opp.cards.length}장`}>
          {opp.cards.map((c, i) => (
            <PotionCard key={i} card={{ hidden: true, protected: c.protected }} size="xs" />
          ))}
        </div>
      )}

      {m.status === "choosing" && (
        <>
          {reveal && reveal.outcome === "draw" && reveal.round === m.rps_round - 1 && (
            <RpsReveal mine={reveal.mine} theirs={reveal.theirs} outcome="draw" auto={reveal.my_auto} />
          )}
          <div className="flex items-center gap-3">
            <CountdownRing seconds={selLeft} total={v.room.settings.rpsSeconds} />
            <p className="font-display text-xl">
              {myChoice ? (m.opponent_chosen ? "결과를 확인하는 중…" : "상대가 고르기를 기다리는 중…") : "가위·바위·보 중 하나를 골라요!"}
            </p>
          </div>
          <RpsPicker value={myChoice} onPick={choose} disabled={!!myChoice || busy || !playing} />
          {!myChoice && <p className="text-sm text-wood">시간 안에 고르지 않으면 자동으로 골라져요.</p>}
        </>
      )}

      {m.status === "exchange" && reveal && revealOutcome && <RpsReveal mine={reveal.mine} theirs={reveal.theirs} outcome={revealOutcome} auto={reveal.my_auto} compact={m.i_won} />}

      {m.status === "exchange" && m.i_won && m.quiz_pending && m.quiz && (
        <ExchangeQuiz
          key={m.id}
          quiz={m.quiz}
          oppName={opp.name}
          oppCards={opp.cards.length}
          seconds={exLeft}
          total={v.room.settings.exchangeSeconds + QUIZ_EXTRA_SEC}
          busy={busy || quizSolvedFor === m.id || !playing}
          onAnswer={async (total) => {
            if (busy || quizSolvedFor === m.id) return;
            setBusy(true);
            try {
              const r = await act<{ ok?: boolean; correct: boolean; code?: string }>("answer_exchange_quiz", { p_match_id: m.id, p_answer: total });
              if (r && r.ok === false) {
                play("wrong");
                toast(ERROR_TEXT[r.code ?? ""] ?? "카드 교환 시간이 끝났어요.", "bad");
              } else if (r?.correct) {
                setQuizSolvedFor(m.id);
                play("correct");
                toast("정답! 이제 가져올 카드를 골라요.", "good");
              } else if (r) {
                play("wrong");
                const qm = convertMeasure(m.quiz!.kind);
                toast(`다시 생각해 봐요. ${unitFact(qm)}${josa(qm, "is")}!`, "bad");
              }
            } finally {
              setBusy(false);
            }
          }}
          onSkip={async () => {
            if (busy) return;
            setBusy(true);
            try {
              await act("skip_exchange", { p_match_id: m.id });
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
      {m.status === "exchange" && m.i_won && !m.quiz_pending && (
        <ExchangePicker
          key={m.id}
          oppName={opp.name}
          oppCards={opp.cards}
          myCards={s.hand}
          seconds={exLeft}
          total={v.room.settings.exchangeSeconds}
          busy={busy || !playing}
          onConfirm={async (take, give) => {
            if (busy) return;
            setBusy(true);
            const key = `${m.id}:${take}:${give}`;
            if (exchangeReq.current?.key !== key) exchangeReq.current = { key, id: uuidv4() };
            try {
              const r = await act<{ ok: boolean; code?: string }>("exchange_cards", { p_match_id: m.id, p_take_card: take, p_give_card: give, p_request_id: exchangeReq.current.id });
              if (r && r.ok === false) {
                play("wrong");
                toast(ERROR_TEXT[r.code ?? ""] ?? "카드 교환 시간이 끝났어요.", "bad");
              }
            } finally {
              setBusy(false);
            }
          }}
          onSkip={async () => {
            if (busy) return;
            setBusy(true);
            try {
              await act("skip_exchange", { p_match_id: m.id });
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
      {m.status === "exchange" && !m.i_won && (
        <div className="flex items-center gap-3 rounded-2xl bg-white/60 p-3">
          <CountdownRing seconds={exLeft} total={v.room.settings.exchangeSeconds + (m.quiz_pending ? QUIZ_EXTRA_SEC : 0)} />
          <p className="font-display text-xl">
            {m.quiz_pending
              ? `${opp.name}가 문제를 풀고 있어요. 맞히면 내 카드 1장을 가져가요. 보호한 카드는 가져갈 수 없어요!`
              : `${opp.name}가 카드를 고르고 있어요. 보호한 카드는 가져갈 수 없어요!`}
          </p>
        </div>
      )}

      {(m.status === "finished" || m.status === "cancelled") && (
        <div className="flex flex-col items-center gap-2 text-center">
          {reveal && revealOutcome && revealOutcome !== "draw" && m.status === "finished" && (
            <RpsReveal mine={reveal.mine} theirs={reveal.theirs} outcome={revealOutcome} auto={reveal.my_auto} />
          )}
          <p className="font-display text-xl">
            {m.result === "exchanged" || m.result === "computer_exchanged"
              ? "카드를 바꿨어요! 아래에서 내 카드를 확인해요."
              : RESULT_TEXT[m.result ?? ""] ?? "대결이 끝났어요."}
          </p>
          <button className="btn btn-gold" onClick={onDismiss}>
            확인
          </button>
        </div>
      )}
    </div>
  );
}

/** 교환 문제를 푸는 시간 = 교환 시간 + 이만큼 (서버와 같아야 함) */
const QUIZ_EXTRA_SEC = 20;

function ExchangeQuiz({
  quiz,
  oppName,
  oppCards,
  seconds,
  total,
  busy,
  onAnswer,
  onSkip,
}: {
  quiz: NonNullable<NonNullable<StudentView["match"]>["quiz"]>;
  oppName: string;
  oppCards: number;
  seconds: number | null;
  total: number;
  busy: boolean;
  onAnswer: (total: number) => Promise<void>;
  onSkip: () => void;
}) {
  return (
    <div className="panel flex w-full max-w-xl flex-col items-center gap-3 p-4 text-center" data-testid="exchange-quiz">
      <div className="flex items-center gap-3">
        <CountdownRing seconds={seconds} total={total} />
        <p className="font-display text-xl">이겼어요! 문제를 맞히면 {oppName}의 카드 1장을 가져올 수 있어요.</p>
      </div>
      <div className="flex flex-wrap justify-center gap-1" aria-label="아직 뒤집혀 있는 상대 카드">
        {Array.from({ length: oppCards }, (_, i) => (
          <PotionCard key={i} card={{ hidden: true }} size="xs" />
        ))}
      </div>
      <p className="rounded-2xl bg-white/70 px-4 py-2 font-display text-2xl" data-testid="exchange-quiz-text">
        {quiz.text}
      </p>
      <AnswerInput key={quiz.text} format={convertAnswerFormat(quiz.kind)} onSubmit={onAnswer} disabled={busy} />
      {quiz.wrong > 0 && (
        <p className="text-sm text-wood">
          틀린 횟수 {quiz.wrong}번 · {unitFact(convertMeasure(quiz.kind))}
          {josa(convertMeasure(quiz.kind), "is")}.
        </p>
      )}
      <button className="btn btn-paper btn-sm" onClick={onSkip} disabled={busy}>
        이번에는 카드를 바꾸지 않을래요
      </button>
    </div>
  );
}

function HandArea({ v, act }: { v: StudentView; act: Act }) {
  const s = v.state!;
  const canProtect = v.room.settings.protectEnabled && s.question_completed && !s.mission_completed && s.phase !== "in_match";
  const many = s.hand.length > 3;
  return (
    <section className="wood rounded-3xl px-3 pb-4 pt-2" aria-label="내 카드">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="font-display text-lg text-parchment">내 물약 카드</h2>
        {v.room.settings.protectEnabled && <span className="text-sm text-parchment/80">내 목표와 같은 카드 1장을 보호할 수 있어요</span>}
      </div>
      <div className={cx("flex flex-wrap items-end justify-center", many ? "gap-x-2 gap-y-3 sm:gap-x-3" : "gap-6")}>
        <AnimatePresence initial={false}>
          {s.hand.map((c) => (
            <motion.div key={c.id} initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -40, opacity: 0 }} className="flex flex-col items-center gap-2">
              <PotionCard card={c} size={many ? "sm" : "md"} />
              {canProtect && (
                <button
                  className={cx("btn btn-sm", c.protected ? "btn-gold" : "btn-paper")}
                  onClick={() => void act("set_protect", { p_card_id: c.id, p_protect: !c.protected })}
                  aria-pressed={c.protected}
                >
                  {c.protected ? <ShieldOff size={16} /> : <Shield size={16} />}
                  {c.protected ? "보호 풀기" : "보호하기"}
                </button>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </section>
  );
}

/** 카드를 주고받은 직후 알려 주기 */
function ExchangeBanner({ v }: { v: StudentView }) {
  const ex = v.state?.last_exchange;
  const [shownId, setShownId] = useState<string | null>(null);
  const fresh = ex && Date.parse(v.server_now) - Date.parse(ex.at) < 9000 && shownId !== ex.id;
  useEffect(() => {
    if (!fresh || !ex) return;
    const t = setTimeout(() => setShownId(ex.id), 5000);
    return () => clearTimeout(t);
  }, [fresh, ex]);
  return (
    <AnimatePresence>
      {fresh && ex && (
        <motion.div
          className="absolute inset-x-3 top-3 z-10 flex items-center justify-center gap-3 rounded-2xl border-[3px] border-leaf-dark bg-[#eaf6ee] p-2 shadow-lg"
          initial={{ y: -30, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -30, opacity: 0 }}
          onClick={() => setShownId(ex.id)}
        >
          <div className="text-center">
            <div className="text-xs font-bold text-berry-dark">보낸 카드</div>
            <PotionCard card={ex.gave} size="sm" />
          </div>
          <motion.div animate={{ x: [0, 6, -6, 0] }} transition={{ repeat: 2, duration: 0.6 }}>
            <ArrowLeftRight className="text-leaf-dark" size={32} />
          </motion.div>
          <div className="text-center">
            <div className="text-xs font-bold text-leaf-dark">받은 카드</div>
            <PotionCard card={ex.got} size="sm" />
          </div>
          <div className="hidden font-display text-lg sm:block">{ex.kind === "supply" ? "보급 상자에서 바꿨어요!" : "카드를 바꿨어요!"}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
