/** 가위바위보 판정 */
import { pick, secureRng, type Rng } from "./random";

export type RpsChoice = "scissors" | "rock" | "paper";
export const RPS_CHOICES: readonly RpsChoice[] = ["scissors", "rock", "paper"] as const;

export const RPS_LABEL: Record<RpsChoice, string> = {
  scissors: "가위",
  rock: "바위",
  paper: "보",
};

const BEATS: Record<RpsChoice, RpsChoice> = {
  rock: "scissors",
  scissors: "paper",
  paper: "rock",
};

export type RpsOutcome = "a" | "b" | "draw";

export function judgeRps(a: RpsChoice, b: RpsChoice): RpsOutcome {
  if (a === b) return "draw";
  return BEATS[a] === b ? "a" : "b";
}

export function isRpsChoice(v: unknown): v is RpsChoice {
  return v === "scissors" || v === "rock" || v === "paper";
}

/** 컴퓨터의 선택: 플레이어의 선택과 무관하게 안전한 난수로 결정한다. */
export function computerChoice(rng: Rng = secureRng): RpsChoice {
  return pick(rng, RPS_CHOICES);
}
