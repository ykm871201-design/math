/** 게임방 설정 (교사가 조정) — 서버 SQL의 기본값과 같아야 한다. */
import type { Difficulty, Step } from "./questions";

export type GameMode = "team" | "individual";
export type AnswerFormat = "lml" | "ml";

export interface RoomSettings {
  maxPlayers: number;
  teamSize: number;
  timeLimitSec: number;
  difficulty: Difficulty;
  step: Step;
  answerFormat: AnswerFormat;
  rpsSeconds: number;
  exchangeSeconds: number;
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
  difficulty: "mixed",
  step: 100,
  answerFormat: "lml",
  rpsSeconds: 10,
  exchangeSeconds: 15,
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
  return out;
}
