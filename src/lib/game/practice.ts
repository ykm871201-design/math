/**
 * 개인 연습 모드 엔진 (네트워크 없이 브라우저에서 동작).
 * 실시간 모드와 같은 규칙: 계산 → 친구(컴퓨터) 만나기 → 가위바위보 → (이기면 교환 문제) → 승자가 카드 1:1 교환 → 같은 양의 카드 모으기.
 * 모든 상태 변경은 새 객체를 돌려주는 순수 함수로 구현한다.
 */
import { cardMatches, createRoundDeal, DEFAULT_HAND_SIZE, isHandComplete, matchCount, targetOf, type Target } from "./deck";
import { classifyAnswer, type ErrorType } from "./errors";
import { generateConvertQuestion, nearMissValues, type CalcQuestion, type ConvertQuestion, type Difficulty, type MeasureSetting, type Step } from "./questions";
import { pick, secureRng, shuffle, type Rng } from "./random";
import { computerChoice, judgeRps, type RpsChoice } from "./rps";
import { bigFormat, smallFormat, type VolumeFormat } from "./volume";

export interface PCard {
  id: string;
  value: number;
  format: VolumeFormat;
  protected?: boolean;
}

export interface PComputer {
  id: string;
  animal: string;
  name: string;
  target: Target;
  hand: PCard[];
  completed: boolean;
}

export type PracticePhase =
  | "question"
  | "ready"
  | "searching"
  | "rps"
  | "won_quiz"
  | "won"
  | "lost"
  | "supply_question"
  | "supply_pick"
  | "complete";

export interface PracticeState {
  difficulty: Difficulty;
  step: Step;
  handSize: number;
  measureSetting: MeasureSetting;
  question: CalcQuestion;
  target: Target;
  wrongAttempts: number;
  attempts: { submitted: number; type: ErrorType }[];
  hintsShown: number;
  hand: PCard[];
  computers: PComputer[];
  supply: PCard[];
  phase: PracticePhase;
  opponentId: string | null;
  rpsRound: number;
  /** 컴퓨터의 선택: 매칭 시점에 미리 무작위로 정하며 플레이어 선택을 보지 않는다. */
  hiddenComputerChoice: RpsChoice | null;
  lastReveal: { player: RpsChoice; computer: RpsChoice; outcome: "win" | "lose" | "draw" } | null;
  lastTrade: { gave: PCard; got: PCard; by: "me" | "computer" } | null;
  wins: number;
  losses: number;
  draws: number;
  loseStreak: number;
  exchanges: number;
  matchesSinceProgress: number;
  supplyUses: number;
  supplyQuestion: ConvertQuestion | null;
  supplyOffer: PCard[];
  /** 가위바위보에서 이겨도 단위 바꾸기 문제를 맞혀야 카드를 가져올 수 있다 */
  exchangeQuiz: boolean;
  exchangeQuestion: ConvertQuestion | null;
  exchangeQuizWrong: number;
  message: string | null;
  startedAt: number;
  completedAt: number | null;
  nextId: number;
}

const COMPUTER_ROSTER = [
  { animal: "redpanda", name: "테오" },
  { animal: "duck", name: "오리 목수" },
  { animal: "squirrel", name: "토리" },
  { animal: "rabbit", name: "래비" },
  { animal: "hedgehog", name: "고슴도치 정원사" },
  { animal: "owl", name: "부엉이 박사" },
];

export interface PracticeOptions {
  step?: Step;
  computerCount?: number;
  handSize?: number;
  measure?: MeasureSetting;
  /** 교환 문제 (기본 켬) */
  exchangeQuiz?: boolean;
  now?: number;
}

export function newPracticeGame(difficulty: Difficulty, rng: Rng = Math.random, opts: PracticeOptions = {}): PracticeState {
  const step = opts.step ?? 100;
  const now = opts.now ?? Date.now();
  const measureSetting = opts.measure ?? "mixed";
  const roster = shuffle(rng, COMPUTER_ROSTER).slice(0, opts.computerCount ?? 3);
  const ids = ["me", ...roster.map((_, i) => `c${i}`)];
  const deal = createRoundDeal(
    ids.map((id) => ({ id })),
    rng,
    { difficulty, step, handSize: opts.handSize ?? DEFAULT_HAND_SIZE, measure: measureSetting },
  );
  let n = 0;
  const card = (c: { value: number; format: VolumeFormat }): PCard => ({ id: `k${n++}`, value: c.value, format: c.format });
  const computers: PComputer[] = roster.map((r, i) => ({
    id: `c${i}`,
    animal: r.animal,
    name: r.name,
    target: targetOf(deal.questions[`c${i}`]),
    hand: deal.hands[`c${i}`].map(card),
    completed: false,
  }));
  return {
    difficulty,
    step,
    handSize: deal.handSize,
    measureSetting,
    question: deal.questions.me,
    target: targetOf(deal.questions.me),
    wrongAttempts: 0,
    attempts: [],
    hintsShown: 0,
    hand: deal.hands.me.map(card),
    computers,
    supply: deal.reserve.map(card),
    phase: "question",
    opponentId: null,
    rpsRound: 0,
    hiddenComputerChoice: null,
    lastReveal: null,
    lastTrade: null,
    wins: 0,
    losses: 0,
    draws: 0,
    loseStreak: 0,
    exchanges: 0,
    matchesSinceProgress: 0,
    supplyUses: 0,
    supplyQuestion: null,
    supplyOffer: [],
    exchangeQuiz: opts.exchangeQuiz ?? true,
    exchangeQuestion: null,
    exchangeQuizWrong: 0,
    message: null,
    startedAt: now,
    completedAt: null,
    nextId: n,
  };
}

export function allCards(s: PracticeState): PCard[] {
  return [...s.hand, ...s.computers.flatMap((c) => c.hand), ...s.supply];
}

export function submitPracticeAnswer(s: PracticeState, totalMl: number): PracticeState {
  if (s.phase !== "question") return s;
  const type = classifyAnswer(s.question, totalMl);
  const attempts = [...s.attempts, { submitted: totalMl, type }];
  if (type === "correct") {
    return { ...s, attempts, phase: "ready", message: "정답이에요! 이제 친구를 만나 카드를 모아 봐요." };
  }
  return { ...s, attempts, wrongAttempts: s.wrongAttempts + 1, message: "다시 한번 계산해 볼까요?" };
}

export function showNextHint(s: PracticeState): PracticeState {
  return { ...s, hintsShown: Math.min(3, s.hintsShown + 1) };
}

export function findOpponent(s: PracticeState, rng: Rng = secureRng): PracticeState {
  if (s.phase !== "ready") return s;
  const open = s.computers.filter((c) => !c.completed);
  if (open.length === 0) return { ...s, message: "만날 친구가 없어요. 보급 상자를 열어 보세요!" };
  const opp = pick(rng, open);
  return {
    ...s,
    phase: "rps",
    opponentId: opp.id,
    rpsRound: 1,
    hiddenComputerChoice: computerChoice(rng),
    lastReveal: null,
    lastTrade: null,
    message: null,
  };
}

function bestGive(hand: PCard[], target: Target, rng: Rng): PCard {
  const free = hand.filter((c) => !c.protected);
  const useless = free.filter((c) => !cardMatches(c, target));
  return pick(rng, useless.length ? useless : free);
}

function bestTake(theirHand: PCard[], myTarget: Target, rng: Rng): PCard {
  const free = theirHand.filter((c) => !c.protected);
  const useful = free.filter((c) => cardMatches(c, myTarget));
  return pick(rng, useful.length ? useful : free);
}

export function chooseRps(s: PracticeState, choice: RpsChoice, rng: Rng = secureRng): PracticeState {
  if (s.phase !== "rps" || !s.opponentId || !s.hiddenComputerChoice) return s;
  const comp = s.hiddenComputerChoice;
  const outcome = judgeRps(choice, comp);
  if (outcome === "draw") {
    return {
      ...s,
      draws: s.draws + 1,
      rpsRound: s.rpsRound + 1,
      hiddenComputerChoice: computerChoice(rng),
      lastReveal: { player: choice, computer: comp, outcome: "draw" },
    };
  }
  if (outcome === "a") {
    return {
      ...s,
      phase: s.exchangeQuiz ? "won_quiz" : "won",
      exchangeQuestion: s.exchangeQuiz ? generateConvertQuestion(rng, s.step, s.target.measure) : null,
      exchangeQuizWrong: 0,
      wins: s.wins + 1,
      loseStreak: 0,
      hiddenComputerChoice: null,
      lastReveal: { player: choice, computer: comp, outcome: "win" },
    };
  }
  // 컴퓨터가 이김: 컴퓨터가 필요한 카드를 가져가고 필요 없는 카드를 준다.
  const opp = s.computers.find((c) => c.id === s.opponentId)!;
  const take = bestTake(s.hand, opp.target, rng);
  const give = bestGive(opp.hand, opp.target, rng);
  const before = matchCount(s.hand, s.target);
  const hand = s.hand.map((c) => (c.id === take.id ? { ...give, protected: false } : c));
  const computers = s.computers.map((c) =>
    c.id === opp.id ? updateComputer({ ...c, hand: c.hand.map((h) => (h.id === give.id ? { ...take, protected: false } : h)) }) : c,
  );
  const progressed = matchCount(hand, s.target) > before;
  return simulateComputers(
    {
      ...s,
      hand,
      computers,
      phase: "lost",
      losses: s.losses + 1,
      loseStreak: s.loseStreak + 1,
      exchanges: s.exchanges + 1,
      matchesSinceProgress: progressed ? 0 : s.matchesSinceProgress + 1,
      hiddenComputerChoice: null,
      lastReveal: { player: choice, computer: comp, outcome: "lose" },
      lastTrade: { gave: take, got: give, by: "computer" },
    },
    rng,
  );
}

function updateComputer(c: PComputer): PComputer {
  return { ...c, completed: isHandComplete(c.hand, c.target, c.hand.length) };
}

export function exchangeCards(s: PracticeState, takeId: string, giveId: string, rng: Rng = secureRng): PracticeState {
  if (s.phase !== "won" || !s.opponentId) return s;
  const opp = s.computers.find((c) => c.id === s.opponentId)!;
  const take = opp.hand.find((c) => c.id === takeId);
  const give = s.hand.find((c) => c.id === giveId);
  if (!take || !give) return { ...s, message: "카드를 다시 골라 주세요." };
  if (give.protected) return { ...s, message: "보호한 카드는 줄 수 없어요." };
  const before = matchCount(s.hand, s.target);
  const hand = s.hand.map((c) => (c.id === give.id ? { ...take, protected: false } : c));
  const computers = s.computers.map((c) =>
    c.id === opp.id ? updateComputer({ ...c, hand: c.hand.map((h) => (h.id === take.id ? { ...give, protected: false } : h)) }) : c,
  );
  const progressed = matchCount(hand, s.target) > before;
  return simulateComputers(
    {
      ...s,
      hand,
      computers,
      phase: "ready",
      opponentId: null,
      exchanges: s.exchanges + 1,
      matchesSinceProgress: progressed ? 0 : s.matchesSinceProgress + 1,
      lastTrade: { gave: give, got: take, by: "me" },
      message: progressed ? "필요한 물약을 얻었어요!" : "카드를 바꾸었어요.",
    },
    rng,
  );
}

/** 교환 문제 답하기: 맞히면 상대 카드가 공개되고 교환할 수 있다. */
export function answerExchangeQuiz(s: PracticeState, total: number): PracticeState {
  if (s.phase !== "won_quiz" || !s.exchangeQuestion) return s;
  if (total !== s.exchangeQuestion.value) {
    return { ...s, exchangeQuizWrong: s.exchangeQuizWrong + 1, message: "아쉬워요. 다시 생각해 볼까요?" };
  }
  return { ...s, phase: "won", exchangeQuestion: null, message: "정답! 이제 가져올 카드를 골라요." };
}

export function skipExchange(s: PracticeState, rng: Rng = secureRng): PracticeState {
  if (s.phase !== "won" && s.phase !== "won_quiz") return s;
  return simulateComputers({ ...s, phase: "ready", opponentId: null, exchangeQuestion: null, matchesSinceProgress: s.matchesSinceProgress + 1, message: "교환하지 않고 넘어갔어요." }, rng);
}

export function continueAfterLoss(s: PracticeState): PracticeState {
  if (s.phase !== "lost") return s;
  return { ...s, phase: "ready", opponentId: null };
}

/** 컴퓨터 친구들끼리도 한 번 대결해 카드를 바꾼다 (서로 필요한 카드를 찾아감). */
export function simulateComputers(s: PracticeState, rng: Rng): PracticeState {
  const open = s.computers.filter((c) => !c.completed);
  if (open.length < 2) return s;
  const [a, b] = shuffle(rng, open).slice(0, 2);
  const [winner, loser] = rng() < 0.5 ? [a, b] : [b, a];
  const take = bestTake(loser.hand, winner.target, rng);
  const give = bestGive(winner.hand, winner.target, rng);
  if (!cardMatches(take, winner.target)) return s; // 필요한 카드가 없으면 교환 포기
  const computers = s.computers.map((c) => {
    if (c.id === winner.id) return updateComputer({ ...c, hand: c.hand.map((h) => (h.id === give.id ? take : h)) });
    if (c.id === loser.id) return updateComputer({ ...c, hand: c.hand.map((h) => (h.id === take.id ? give : h)) });
    return c;
  });
  return { ...s, computers };
}

export function toggleProtect(s: PracticeState, cardId: string): PracticeState {
  if (s.phase === "rps" || s.phase === "won" || s.phase === "won_quiz") return { ...s, message: "대결 중에는 보호를 바꿀 수 없어요." };
  const card = s.hand.find((c) => c.id === cardId);
  if (!card) return s;
  if (!card.protected && !cardMatches(card, s.target)) return { ...s, message: "내 목표와 같은 양의 카드만 보호할 수 있어요." };
  const hand = s.hand.map((c) => (c.id === cardId ? { ...c, protected: !c.protected } : { ...c, protected: false }));
  return { ...s, hand, message: null };
}

export function canOpenSupply(s: PracticeState): boolean {
  if (s.phase !== "ready") return false;
  if (s.supplyUses >= 3 && s.computers.some((c) => !c.completed)) return false;
  return s.loseStreak >= 3 || s.matchesSinceProgress >= 5 || s.computers.every((c) => c.completed);
}

export function openSupply(s: PracticeState, rng: Rng = Math.random): PracticeState {
  if (!canOpenSupply(s)) return s;
  return { ...s, phase: "supply_question", supplyQuestion: generateConvertQuestion(rng, s.step, s.target.measure), message: null };
}

export function answerSupply(s: PracticeState, totalMl: number, rng: Rng = Math.random): PracticeState {
  if (s.phase !== "supply_question" || !s.supplyQuestion) return s;
  if (totalMl !== s.supplyQuestion.value) return { ...s, message: "아쉬워요. 다시 생각해 볼까요?" };
  let supply = s.supply.slice();
  let nextId = s.nextId;
  const m = s.target.measure;
  const anyFormat = (): VolumeFormat => (rng() < 0.5 ? bigFormat(m) : smallFormat(m));
  let match = supply.find((c) => cardMatches(c, s.target));
  if (!match) {
    match = { id: `k${nextId++}`, value: s.target.value, format: anyFormat() };
    supply.push(match);
  }
  const decoys: PCard[] = [];
  for (const v of nearMissValues(s.target.value, s.step, rng)) {
    if (decoys.length >= 2) break;
    const existing = supply.find((c) => cardMatches(c, { value: v, measure: m }) && !decoys.includes(c));
    if (existing) decoys.push(existing);
    else {
      const c: PCard = { id: `k${nextId++}`, value: v, format: anyFormat() };
      supply = [...supply, c];
      decoys.push(c);
    }
  }
  return { ...s, supply, nextId, phase: "supply_pick", supplyOffer: shuffle(rng, [match, ...decoys]), message: "정답! 보급 상자가 열렸어요." };
}

export function pickSupplyCard(s: PracticeState, offerId: string, giveId: string): PracticeState {
  if (s.phase !== "supply_pick") return s;
  const chosen = s.supplyOffer.find((c) => c.id === offerId);
  const give = s.hand.find((c) => c.id === giveId);
  if (!chosen || !give) return { ...s, message: "카드를 다시 골라 주세요." };
  if (give.protected) return { ...s, message: "보호한 카드는 줄 수 없어요." };
  if (!cardMatches(chosen, s.target)) return { ...s, message: "이 물약은 나의 목표와 양이 달라요. 다시 비교해 볼까요?" };
  const hand = s.hand.map((c) => (c.id === give.id ? { ...chosen, protected: false } : c));
  const supply = [...s.supply.filter((c) => c.id !== chosen.id), { ...give, protected: false }];
  return {
    ...s,
    hand,
    supply,
    phase: "ready",
    supplyOffer: [],
    supplyQuestion: null,
    supplyUses: s.supplyUses + 1,
    loseStreak: 0,
    matchesSinceProgress: 0,
    message: "보급 상자에서 물약을 얻었어요!",
  };
}

export function closeSupply(s: PracticeState): PracticeState {
  if (s.phase !== "supply_question" && s.phase !== "supply_pick") return s;
  return { ...s, phase: "ready", supplyOffer: [], supplyQuestion: null, message: null };
}

export function canClaimMission(s: PracticeState): boolean {
  return (s.phase === "ready" || s.phase === "lost") && isHandComplete(s.hand, s.target, s.handSize);
}

export function claimMission(s: PracticeState, now = Date.now()): PracticeState {
  if (!isHandComplete(s.hand, s.target, s.handSize)) return { ...s, message: `아직 목표와 같은 카드가 ${s.handSize}장이 아니에요.` };
  return { ...s, phase: "complete", completedAt: now, message: null };
}
