/** 게임방 설정 (교사가 조정) — 서버 SQL의 기본값과 같아야 한다. */
import { clampHandSize, DEFAULT_HAND_SIZE } from "./deck";
import type { Difficulty, MeasureSetting, Step } from "./questions";

export type GameMode = "team" | "individual";
export type AnswerFormat = "lml" | "ml";

export interface RoomSettings {
  maxPlayers: number;
  teamSize: number;
  timeLimitSec: number;
  /** 모아야 하는 같은 카드 수 (= 손패 수, 2~5) */
  handSize: number;
  /** 문제·카드 종류: 들이 / 무게 / 섞기 */
  measure: MeasureSetting;
  difficulty: Difficulty;
  step: Step;
  answerFormat: AnswerFormat;
  rpsSeconds: number;
  exchangeSeconds: number;
  /** 가위바위보에서 이긴 학생이 단위 바꾸기 문제를 맞혀야 카드를 가져올 수 있다 */
  exchangeQuiz: boolean;
  hintsEnabled: boolean;
  protectEnabled: boolean;
  supplyEnabled: boolean;
  supplyMaxUses: number;
  supplyIdleSec: number;
  computerFill: boolean;
  endOnFirstWin: boolean;
  showRanking: "all" | "top3" | "none";
  teamWinRule: "all" | "ratio";
  showMatchHints: boolean;
  soundLocked: boolean;
  reconnectGraceSec: number;
}

export const DEFAULT_SETTINGS: RoomSettings = {
  maxPlayers: 30,
  teamSize: 4,
  timeLimitSec: 600,
  handSize: DEFAULT_HAND_SIZE,
  measure: "mixed",
  difficulty: "mixed",
  step: 100,
  answerFormat: "lml",
  rpsSeconds: 10,
  exchangeSeconds: 15,
  exchangeQuiz: true,
  hintsEnabled: true,
  protectEnabled: true,
  supplyEnabled: true,
  supplyMaxUses: 2,
  supplyIdleSec: 90,
  computerFill: true,
  endOnFirstWin: false,
  showRanking: "all",
  teamWinRule: "all",
  showMatchHints: true,
  soundLocked: false,
  reconnectGraceSec: 90,
};

export const SETTING_LIMITS = {
  maxPlayers: [2, 40],
  teamSize: [2, 6],
  timeLimitSec: [120, 1800],
  rpsSeconds: [5, 30],
  exchangeSeconds: [8, 40],
  supplyMaxUses: [0, 10],
  supplyIdleSec: [30, 300],
  reconnectGraceSec: [30, 300],
} as const;

export function clampSettings(s: Partial<RoomSettings>): RoomSettings {
  const out: RoomSettings = { ...DEFAULT_SETTINGS, ...s };
  for (const [k, [min, max]] of Object.entries(SETTING_LIMITS) as [keyof typeof SETTING_LIMITS, readonly [number, number]][]) {
    const v = Number(out[k]);
    (out[k] as number) = Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : (DEFAULT_SETTINGS[k] as number);
  }
  if (out.step !== 10) out.step = 100;
  out.handSize = clampHandSize(out.handSize);
  out.exchangeQuiz = out.exchangeQuiz !== false;
  if (out.measure !== "volume" && out.measure !== "weight") out.measure = "mixed";
  return out;
}
