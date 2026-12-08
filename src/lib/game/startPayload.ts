/** 교사 화면에서 라운드 시작 시 서버(start_round)로 보내는 덱 데이터 생성 */
import { createRoundDeal } from "./deck";
import { secureRng, type Rng } from "./random";
import type { RoomSettings } from "./settings";
import type { VolumeFormat } from "./volume";

export interface StartPayload {
  players: {
    player_id: string;
    question: { kind: "add" | "sub"; a: number; b: number; aFormat: VolumeFormat; bFormat: VolumeFormat; level: string };
    hand: { value: number; format: VolumeFormat }[];
  }[];
  reserve: { value: number; format: VolumeFormat }[];
}

export function buildStartPayload(
  players: { id: string; team_id?: string | null }[],
  settings: Pick<RoomSettings, "difficulty" | "step"> & Partial<Pick<RoomSettings, "handSize" | "measure">>,
  rng: Rng = secureRng,
): StartPayload {
  const deal = createRoundDeal(
    players.map((p) => ({ id: p.id, teamId: p.team_id ?? null })),
    rng,
    { difficulty: settings.difficulty, step: settings.step, handSize: settings.handSize, measure: settings.measure },
  );
  return {
    players: players.map((p) => {
      const q = deal.questions[p.id];
      return {
        player_id: p.id,
        question: { kind: q.kind, a: q.a, b: q.b, aFormat: q.aFormat, bFormat: q.bFormat, level: q.level },
        hand: deal.hands[p.id].map((c) => ({ value: c.value, format: c.format })),
      };
    }),
    reserve: deal.reserve.map((c) => ({ value: c.value, format: c.format })),
  };
}
