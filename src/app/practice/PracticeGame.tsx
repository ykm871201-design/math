"use client";

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { ArrowLeft, Gift, PartyPopper, RotateCcw, Search, Shield, ShieldOff, Trophy } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { Cabin } from "@/components/art/Scenery";
import { Fighter, RpsPicker, RpsReveal, Sparkles } from "@/components/game/Battle";
import { AnswerInput, HintBox, QuestionCard } from "@/components/game/Calc";
import { ExchangePicker } from "@/components/game/ExchangePicker";
import { PotionCard } from "@/components/game/PotionCard";
import { FullscreenButton, SoundButton, cx, toast } from "@/components/ui/kit";
import { hintsFor, unlockedHintCount } from "@/lib/game/hints";
import { DEFAULT_HAND_SIZE, MAX_HAND_SIZE, MIN_HAND_SIZE } from "@/lib/game/deck";
import {
  answerExchangeQuiz,
  answerSupply,
  canClaimMission,
  canOpenSupply,
  chooseRps,
  claimMission,
  closeSupply,
  continueAfterLoss,
  exchangeCards,
  findOpponent,
  newPracticeGame,
  openSupply,
  pickSupplyCard,
  showNextHint,
  skipExchange,
  submitPracticeAnswer,
  toggleProtect,
  type PCard,
  type PracticeState,
} from "@/lib/game/practice";
import {
  DIFFICULTY_LABEL,
  MEASURE_SETTING_LABEL,
  convertAnswerFormat,
  convertMeasure,
  convertQuestionText,
  type Difficulty,
  type MeasureSetting,
  type Step,
} from "@/lib/game/questions";
import { secureRng } from "@/lib/game/random";
import { MEASURE_LABEL, formatAmount, formatFor, formatVolume, josa, unitFact } from "@/lib/game/volume";
import { play } from "@/lib/sound";
import type { CardView } from "@/lib/types";

const toView = (c: PCard): CardView => ({ id: c.id, text: formatVolume(c.value, c.format), protected: c.protected, value_ml: c.value, format: c.format });

interface Setup {
  difficulty: Difficulty;
  step: Step;
  computers: number;
  handSize: number;
  measure: MeasureSetting;
  exchangeQuiz: boolean;
}

const start = (x: Setup) =>
  newPracticeGame(x.difficulty, secureRng, { step: x.step, computerCount: x.computers, handSize: x.handSize, measure: x.measure, exchangeQuiz: x.exchangeQuiz });

export function PracticeGame() {
  const [s, setS] = useState<PracticeState | null>(null);
  const [gen, setGen] = useState(0); // 새 판마다 PracticeBoard를 새로 만들어 이전 판의 상태·타이머를 버린다
  const begin = useCallback((n: PracticeState | null) => {
    setGen((g) => g + 1);
    setS(n);
  }, []);
  const [setup, setSetup] = useState<Setup>({ difficulty: "mixed", step: 100, computers: 3, handSize: DEFAULT_HAND_SIZE, measure: "mixed", exchangeQuiz: true });

  if (!s) {
    return (
      <main className="mx-auto max-w-2xl px-4 py-6">
        <div className="mb-4 flex items-center gap-3">
          <Link href="/" className="btn btn-paper btn-sm">
            <ArrowLeft size={20} /> 처음으로
          </Link>
          <h1 className="wood wood-sign text-2xl sm:text-3xl">혼자 연습하기</h1>
        </div>
        <div className="parchment rounded-3xl p-5">
          <div className="mb-3 flex items-center gap-3">
            <Animal id="owl" size={90} mood="happy" />
            <p className="text-lg">
              숲속 컴퓨터 친구들과 함께 연습해요. 인터넷 연결이 없어도 할 수 있고, 기록은 남지 않아요. 가위바위보는 컴퓨터가 미리 몰래 정해 두어 공평해요!
            </p>
          </div>
          <h2 className="mb-1 text-xl">난이도</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            {(["easy", "normal", "hard", "mixed"] as Difficulty[]).map((d) => (
              <button key={d} className={cx("btn btn-sm", setup.difficulty === d ? "btn-gold" : "btn-paper")} onClick={() => setSetup({ ...setup, difficulty: d })} aria-pressed={setup.difficulty === d}>
                {DIFFICULTY_LABEL[d]}
              </button>
            ))}
          </div>
          <h2 className="mb-1 text-xl">문제 종류</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            {(["volume", "weight", "mixed"] as MeasureSetting[]).map((m) => (
              <button key={m} className={cx("btn btn-sm", setup.measure === m ? "btn-gold" : "btn-paper")} onClick={() => setSetup({ ...setup, measure: m })} aria-pressed={setup.measure === m}>
                {MEASURE_SETTING_LABEL[m]}
              </button>
            ))}
          </div>
          <h2 className="mb-1 text-xl">모을 카드 수</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            {Array.from({ length: MAX_HAND_SIZE - MIN_HAND_SIZE + 1 }, (_, i) => MIN_HAND_SIZE + i).map((n) => (
              <button key={n} className={cx("btn btn-sm w-16", setup.handSize === n ? "btn-gold" : "btn-paper")} onClick={() => setSetup({ ...setup, handSize: n })} aria-pressed={setup.handSize === n}>
                {n}장
              </button>
            ))}
          </div>
          <h2 className="mb-1 text-xl">작은 단위 크기</h2>
          <div className="mb-3 flex gap-2">
            {([100, 10] as Step[]).map((st) => (
              <button key={st} className={cx("btn btn-sm", setup.step === st ? "btn-gold" : "btn-paper")} onClick={() => setSetup({ ...setup, step: st })} aria-pressed={setup.step === st}>
                {st} 단위
              </button>
            ))}
          </div>
          <h2 className="mb-1 text-xl">가위바위보에서 이기면</h2>
          <div className="mb-3 flex flex-wrap gap-2">
            {([true, false] as const).map((on) => (
              <button key={String(on)} className={cx("btn btn-sm", setup.exchangeQuiz === on ? "btn-gold" : "btn-paper")} onClick={() => setSetup({ ...setup, exchangeQuiz: on })} aria-pressed={setup.exchangeQuiz === on}>
                {on ? "문제를 맞혀야 카드 가져가기" : "바로 카드 가져가기"}
              </button>
            ))}
          </div>
          <h2 className="mb-1 text-xl">컴퓨터 친구 수</h2>
          <div className="mb-4 flex gap-2">
            {[2, 3, 4, 5].map((n) => (
              <button key={n} className={cx("btn btn-sm w-14", setup.computers === n ? "btn-gold" : "btn-paper")} onClick={() => setSetup({ ...setup, computers: n })} aria-pressed={setup.computers === n}>
                {n}
              </button>
            ))}
          </div>
          <button className="btn btn-green btn-lg w-full" onClick={() => begin(start(setup))}>
            연습 시작!
          </button>
        </div>
      </main>
    );
  }
  return (
    <PracticeBoard
      key={gen}
      s={s}
      setS={setS}
      restart={() => begin(start({ ...setup, difficulty: s.difficulty, step: s.step, computers: s.computers.length, handSize: s.handSize, measure: s.measureSetting, exchangeQuiz: s.exchangeQuiz }))}
      quit={() => begin(null)}
    />
  );
}

function PracticeBoard({
  s,
  setS,
  restart: restartGame,
  quit: quitGame,
}: {
  s: PracticeState;
  setS: Dispatch<SetStateAction<PracticeState | null>>;
  restart: () => void;
  quit: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const lastMsg = useRef<string | null>(null);
  const findTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearFind = () => {
    if (findTimer.current) clearTimeout(findTimer.current);
    findTimer.current = null;
  };
  useEffect(() => clearFind, []);
  const restart = () => {
    clearFind();
    restartGame();
  };
  const quit = () => {
    clearFind();
    quitGame();
  };
  useEffect(() => {
    if (s.message && s.message !== lastMsg.current) toast(s.message, s.message.includes("정답") || s.message.includes("얻었") ? "good" : "info");
    lastMsg.current = s.message;
  }, [s.message]);

  const q = s.question;
  const hints = hintsFor(q);
  const unlocked = Math.min(hints.length, unlockedHintCount(s.wrongAttempts, 0));
  const opp = s.computers.find((c) => c.id === s.opponentId) ?? null;
  const solved = s.phase !== "question";
  const update = (n: PracticeState) => setS(n);
  /** 이전 상태를 기준으로 바꾼다(타이머처럼 나중에 실행되는 곳에서 오래된 s를 쓰지 않도록). */
  const updateWith = (f: (prev: PracticeState) => PracticeState) => setS((prev) => (prev ? f(prev) : prev));
  const elapsed = s.completedAt ? Math.round((s.completedAt - s.startedAt) / 1000) : null;

  const find = () => {
    if (findTimer.current) return;
    setSearching(true);
    play("search");
    findTimer.current = setTimeout(() => {
      findTimer.current = null;
      setSearching(false);
      play("found");
      updateWith((prev) => findOpponent(prev, secureRng));
    }, 1100);
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="wood flex items-center gap-2 rounded-b-3xl border-t-0 px-3 py-2">
        <button className="btn btn-paper btn-sm" onClick={quit} aria-label="연습 그만하기">
          <ArrowLeft size={18} />
        </button>
        <h1 className="truncate font-display text-lg sm:text-xl">혼자 연습하기 · {DIFFICULTY_LABEL[s.difficulty]}</h1>
        <div className="ml-auto flex gap-2">
          <button className="btn btn-paper btn-sm" onClick={restart} aria-label="새 문제">
            <RotateCcw size={18} /> <span className="hidden sm:inline">새 문제</span>
          </button>
          <SoundButton />
          <FullscreenButton />
        </div>
      </header>
      <main className="grid flex-1 grid-cols-1 gap-3 p-3 md:grid-cols-[minmax(270px,310px)_1fr] xl:grid-cols-[310px_1fr_240px]">
        <section className="parchment @container flex flex-col gap-3 rounded-3xl p-3">
          <h2 className="text-xl">내 미션</h2>
          <QuestionCard q={q} solved={solved} target={solved ? s.target.value : null} />
          {!solved ? (
            <>
              <AnswerInput
                format={formatFor(s.target.measure, false)}
                onSubmit={(t) => {
                  const n = submitPracticeAnswer(s, t);
                  play(n.phase === "ready" ? "correct" : "wrong");
                  update(n);
                }}
              />
              {s.wrongAttempts > 0 && <p className="rounded-xl bg-berry/10 p-2 text-center font-display text-berry-dark">틀린 횟수 {s.wrongAttempts} · 천천히 다시 해 봐요!</p>}
              <HintBox
                hints={hints}
                shown={s.hintsShown}
                canMore={s.hintsShown < unlocked}
                onMore={() => update(showNextHint(s))}
                note={s.hintsShown >= unlocked && unlocked < hints.length ? (s.wrongAttempts < 2 ? "두 번 틀리면 힌트가 열려요." : "한 번 더 해 보면 다음 힌트가 열려요.") : undefined}
              />
            </>
          ) : (
            <p className="rounded-2xl bg-white/60 p-3 text-center font-display text-lg">
              {formatAmount(s.target.value, s.target.measure)}
              {josa(s.target.measure, "and")} {MEASURE_LABEL[s.target.measure]}가 같은 카드 {s.handSize}장을 모아요!
            </p>
          )}
          <dl className="grid grid-cols-3 gap-1 text-center text-sm">
            <div className="rounded-xl bg-white/50 py-1"><dt>이김</dt><dd className="font-display text-lg">{s.wins}</dd></div>
            <div className="rounded-xl bg-white/50 py-1"><dt>짐</dt><dd className="font-display text-lg">{s.losses}</dd></div>
            <div className="rounded-xl bg-white/50 py-1"><dt>바꾼 횟수</dt><dd className="font-display text-lg">{s.exchanges}</dd></div>
          </dl>
        </section>

        <section className="flex flex-col gap-3">
          <div className="parchment flex min-h-[380px] flex-1 flex-col items-center justify-center rounded-3xl p-4 text-center">
            {s.phase === "question" && (
              <div className="flex flex-col items-center gap-2">
                <Animal id="fox" size={120} />
                <p className="font-display text-2xl">먼저 계산 카드를 풀어 볼까요?</p>
              </div>
            )}
            {s.phase === "ready" && searching && (
              <div className="flex flex-col items-center gap-2">
                <motion.div animate={{ rotate: [0, -8, 8, 0] }} transition={{ repeat: Infinity, duration: 0.8 }}>
                  <Search size={64} className="text-wood" />
                </motion.div>
                <p className="font-display text-2xl">친구를 찾고 있어요…</p>
              </div>
            )}
            {s.phase === "ready" && !searching && (
              <div className="flex flex-col items-center gap-4">
                <Animal id="fox" size={110} mood="happy" className="animate-float" />
                <button className="btn btn-gold btn-lg min-w-64" onClick={find}>
                  <Search /> 친구 만나기
                </button>
                <div className="flex flex-wrap justify-center gap-3">
                  <button
                    className="btn btn-green"
                    onClick={() => {
                      const n = claimMission(s);
                      play(n.phase === "complete" ? "complete" : "wrong");
                      update(n);
                    }}
                  >
                    <PartyPopper size={22} /> 미션 완료!
                  </button>
                  <button className={cx("btn btn-blue", canOpenSupply(s) && "animate-glow")} disabled={!canOpenSupply(s)} onClick={() => { play("supply"); update(openSupply(s, secureRng)); }}>
                    <Gift size={22} /> 보급 상자
                  </button>
                </div>
                {!canOpenSupply(s) && <p className="text-sm text-wood">3번 연속 지거나 5번 넘게 원하는 카드를 못 얻으면 보급 상자가 열려요.</p>}
              </div>
            )}
            {s.phase === "rps" && opp && (
              <div className="flex w-full flex-col items-center gap-3">
                <div className="flex items-center gap-8">
                  <Fighter avatar="fox" name="나" side="left" />
                  <span className="font-display text-4xl text-berry">VS</span>
                  <Fighter avatar={opp.animal} name={opp.name} sub="컴퓨터 친구" side="right" />
                </div>
                <div className="flex gap-1" aria-label="상대의 뒤집힌 카드">
                  {opp.hand.map((c) => (
                    <PotionCard key={c.id} card={{ hidden: true, protected: c.protected }} size="xs" />
                  ))}
                </div>
                {s.lastReveal?.outcome === "draw" && <RpsReveal mine={s.lastReveal.player} theirs={s.lastReveal.computer} outcome="draw" />}
                <p className="font-display text-xl">가위·바위·보 중 하나를 골라요!</p>
                <RpsPicker
                  value={null}
                  onPick={(c) => {
                    play("rps");
                    const n = chooseRps(s, c, secureRng);
                    play(n.phase === "won" || n.phase === "won_quiz" ? "win" : n.phase === "lost" ? "lose" : "draw");
                    update(n);
                  }}
                />
              </div>
            )}
            {s.phase === "won_quiz" && opp && s.exchangeQuestion && (
              <div className="flex w-full max-w-xl flex-col items-center gap-3" data-testid="exchange-quiz">
                {s.lastReveal && <RpsReveal mine={s.lastReveal.player} theirs={s.lastReveal.computer} outcome="win" compact />}
                <p className="font-display text-xl">이겼어요! 문제를 맞히면 {opp.name}의 카드 1장을 가져올 수 있어요.</p>
                <div className="flex max-w-full flex-wrap justify-center gap-1" aria-label="아직 뒤집혀 있는 상대 카드">
                  {opp.hand.map((c) => (
                    <PotionCard key={c.id} card={{ hidden: true }} size="xs" />
                  ))}
                </div>
                <p className="rounded-2xl bg-white/80 px-4 py-2 font-display text-2xl" data-testid="exchange-quiz-text">
                  {convertQuestionText(s.exchangeQuestion)}
                </p>
                <AnswerInput
                  key={"exq-" + convertQuestionText(s.exchangeQuestion)}
                  format={convertAnswerFormat(s.exchangeQuestion.kind)}
                  onSubmit={(t) => {
                    const n = answerExchangeQuiz(s, t);
                    play(n.phase === "won" ? "correct" : "wrong");
                    update(n);
                  }}
                />
                {s.exchangeQuizWrong > 0 && (
                  <p className="text-sm text-wood">
                    틀린 횟수 {s.exchangeQuizWrong}번 · {unitFact(convertMeasure(s.exchangeQuestion.kind))}
                    {josa(convertMeasure(s.exchangeQuestion.kind), "is")}.
                  </p>
                )}
                <button className="btn btn-paper btn-sm" onClick={() => update(skipExchange(s, secureRng))}>
                  이번에는 카드를 바꾸지 않을래요
                </button>
              </div>
            )}
            {s.phase === "won" && opp && (
              <div className="flex w-full flex-col items-center gap-2">
                {s.lastReveal && <RpsReveal mine={s.lastReveal.player} theirs={s.lastReveal.computer} outcome="win" compact />}
                <ExchangePicker
                  oppName={opp.name}
                  oppCards={opp.hand.map(toView)}
                  myCards={s.hand.map(toView)}
                  seconds={null}
                  total={15}
                  onConfirm={(take, give) => {
                    play("swap");
                    update(exchangeCards(s, take, give, secureRng));
                  }}
                  onSkip={() => update(skipExchange(s, secureRng))}
                />
              </div>
            )}
            {s.phase === "lost" && opp && (
              <div className="flex flex-col items-center gap-3">
                {s.lastReveal && <RpsReveal mine={s.lastReveal.player} theirs={s.lastReveal.computer} outcome="lose" />}
                {s.lastTrade && (
                  <div className="flex items-center gap-3 rounded-2xl bg-white/60 p-2">
                    <div className="text-center"><div className="text-xs font-bold text-berry-dark">{opp.name}가 가져간 카드</div><PotionCard card={toView(s.lastTrade.gave)} size="sm" /></div>
                    <div className="text-center"><div className="text-xs font-bold text-leaf-dark">대신 받은 카드</div><PotionCard card={toView(s.lastTrade.got)} size="sm" /></div>
                  </div>
                )}
                <button className="btn btn-gold" onClick={() => update(continueAfterLoss(s))}>
                  다시 도전!
                </button>
              </div>
            )}
            {s.phase === "supply_question" && s.supplyQuestion && (
              <div className="flex flex-col items-center gap-3">
                <h3 className="flex items-center gap-2 font-display text-2xl"><Gift className="text-gold-dark" /> 보급 상자</h3>
                <p className="rounded-2xl bg-white/80 px-4 py-2 font-display text-2xl">{convertQuestionText(s.supplyQuestion)}</p>
                <AnswerInput
                  key={"supq-" + convertQuestionText(s.supplyQuestion)}
                  format={convertAnswerFormat(s.supplyQuestion.kind)}
                  onSubmit={(t) => {
                    const n = answerSupply(s, t, secureRng);
                    play(n.phase === "supply_pick" ? "correct" : "wrong");
                    update(n);
                  }}
                />
                <button className="btn btn-paper btn-sm" onClick={() => update(closeSupply(s))}>
                  닫기
                </button>
              </div>
            )}
            {s.phase === "supply_pick" && <SupplyPick s={s} update={update} />}
            {s.phase === "complete" && (
              <div className="flex flex-col items-center gap-3">
                <div className="relative w-56">
                  <Cabin className="w-full" />
                  <Animal id="fox" size={90} mood="happy" className="absolute -bottom-2 left-1/2 -translate-x-1/2" />
                </div>
                <h3 className="flex items-center gap-2 font-display text-3xl text-leaf-dark"><Trophy /> 미션 완료!</h3>
                <p className="text-lg">
                  걸린 시간 {elapsed != null ? `${Math.floor(elapsed / 60)}분 ${elapsed % 60}초` : "-"} · 오답 {s.wrongAttempts}번 · {s.wins}승 {s.losses}패 · 교환 {s.exchanges}번
                </p>
                <button className="btn btn-green btn-lg" onClick={restart}>
                  <RotateCcw /> 새 문제로 다시 하기
                </button>
              </div>
            )}
          </div>
          <section className="wood rounded-3xl px-3 pb-4 pt-2" aria-label="내 카드">
            <h2 className="mb-1 font-display text-lg text-parchment">내 물약 카드</h2>
            <div className={cx("flex flex-wrap justify-center", s.hand.length > 3 ? "gap-x-2 gap-y-3" : "gap-6")}>
              <AnimatePresence initial={false}>
                {s.hand.map((c) => (
                  <motion.div key={c.id} initial={{ y: 30, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -30, opacity: 0 }} className="flex flex-col items-center gap-2">
                    <PotionCard card={toView(c)} size={s.hand.length > 3 ? "sm" : undefined} />
                    {solved && s.phase !== "complete" && (
                      <button className={cx("btn btn-sm", c.protected ? "btn-gold" : "btn-paper")} onClick={() => update(toggleProtect(s, c.id))}>
                        {c.protected ? <ShieldOff size={16} /> : <Shield size={16} />} {c.protected ? "보호 풀기" : "보호하기"}
                      </button>
                    )}
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
            {canClaimMission(s) && <p className="mt-2 text-center text-sm text-parchment/80">같은 카드 {s.handSize}장이 모였는지 확인하고 「미션 완료!」를 눌러요.</p>}
          </section>
        </section>

        <aside className="parchment h-fit rounded-3xl p-3 md:col-span-2 xl:col-span-1">
          <h2 className="mb-2 text-lg">숲속 친구들</h2>
          <ul className="space-y-1">
            {s.computers.map((c) => (
              <li key={c.id} className="flex items-center gap-2 rounded-xl bg-white/60 px-2 py-1">
                <Animal id={c.animal} size={34} mood={c.completed ? "happy" : "normal"} />
                <span className="flex-1 font-display">{c.name}</span>
                <span className={cx("chip", c.completed ? "bg-leaf text-white" : "bg-parchment-dark")}>{c.completed ? "산장 도착" : "모으는 중"}</span>
              </li>
            ))}
          </ul>
        </aside>
      </main>
      <Sparkles show={s.phase === "complete"} />
    </div>
  );
}

function SupplyPick({ s, update }: { s: PracticeState; update: (n: PracticeState) => void }) {
  const [pick, setPick] = useState<string | null>(null);
  const [give, setGive] = useState<string | null>(null);
  return (
    <div className="flex flex-col items-center gap-3">
      <p className="font-display text-xl">세 카드 중 내 계산 결과와 {MEASURE_LABEL[s.target.measure]}가 같은 카드를 골라요.</p>
      <div className="flex flex-wrap justify-center gap-x-3 gap-y-6 pb-3 pt-3">
        {s.supplyOffer.map((c) => (
          <PotionCard key={c.id} card={toView(c)} size="sm" selected={pick === c.id} mark={pick === c.id ? "take" : undefined} onClick={() => setPick(c.id)} />
        ))}
      </div>
      <p className="font-display">상자에 넣을 내 카드</p>
      <div className="flex flex-wrap justify-center gap-x-3 gap-y-6 pb-3 pt-3">
        {s.hand.map((c) => (
          <PotionCard key={c.id} card={toView(c)} size="sm" selected={give === c.id} mark={give === c.id ? "give" : undefined} disabled={c.protected} onClick={() => setGive(c.id)} />
        ))}
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <button
          className="btn btn-green"
          disabled={!pick || !give}
          onClick={() => {
            const n = pickSupplyCard(s, pick!, give!);
            play(n.phase === "ready" ? "swap" : "wrong");
            if (n.phase !== "ready") setPick(null);
            update(n);
          }}
        >
          이 카드로 바꾸기
        </button>
        <button className="btn btn-paper" onClick={() => update(closeSupply(s))}>
          닫기
        </button>
      </div>
    </div>
  );
}
