/** 모둠 편성 알고리즘: 모둠별 인원 차이를 최소화한다. */
import { shuffle, type Rng } from "./random";

/** 한 방의 최대 모둠 수. 서버 set_teams 상한과 같다 (최대 40명이 2인 모둠이어도, 가상 학생이 있어도 들어가게). */
export const MAX_TEAMS = 40;

export const TEAM_PRESETS = [
  { name: "여우 모둠", avatar: "fox", color: "#E0793A" },
  { name: "토끼 모둠", avatar: "rabbit", color: "#E88FA8" },
  { name: "곰 모둠", avatar: "bear", color: "#9A6A45" },
  { name: "다람쥐 모둠", avatar: "squirrel", color: "#C9853F" },
  { name: "펭귄 모둠", avatar: "penguin", color: "#3E6C9A" },
  { name: "고슴도치 모둠", avatar: "hedgehog", color: "#8C7A5B" },
  { name: "레서판다 모둠", avatar: "redpanda", color: "#C8553D" },
  { name: "늑대 모둠", avatar: "wolf", color: "#6F7D8C" },
  { name: "부엉이 모둠", avatar: "owl", color: "#8E6E9E" },
  { name: "사슴 모둠", avatar: "deer", color: "#B07D4F" },
] as const;

/**
 * n명을 최대 size명 모둠으로 나눌 때 각 모둠 인원.
 * 예) 19명, 4명 → [4,4,4,4,3] / 10명, 4명 → [4,3,3]
 */
export function balancedTeamSizes(n: number, size: number): number[] {
  if (n <= 0) return [];
  const s = Math.max(1, Math.floor(size));
  const k = Math.ceil(n / s);
  const base = Math.floor(n / k);
  const extra = n % k;
  return Array.from({ length: k }, (_, i) => base + (i < extra ? 1 : 0));
}

export type TeamMethod = "random" | "join_order";

/** 학생 ID 목록을 모둠 인덱스 배열로 나눈다. */
export function assignTeams<T>(players: readonly T[], size: number, method: TeamMethod, rng: Rng): T[][] {
  const ordered = method === "random" ? shuffle(rng, players) : players.slice();
  const sizes = balancedTeamSizes(ordered.length, size);
  const out: T[][] = [];
  let i = 0;
  for (const sz of sizes) {
    out.push(ordered.slice(i, i + sz));
    i += sz;
  }
  return out;
}
