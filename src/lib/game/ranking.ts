/** 순위 계산 (서버 기록 기준). 같은 조건이면 공동 순위. */

export interface RankPlayer {
  id: string;
  teamId?: string | null;
  missionCompleted: boolean;
  /** 서버 기준 완료 시각 (ISO 또는 ms) */
  completedAt?: string | number | null;
  /** 보유 카드 중 목표와 같은 카드 수 (0~2) */
  matchingCards: number;
  active?: boolean;
}

export interface RankedPlayer extends RankPlayer {
  rank: number;
}

function ts(v: string | number | null | undefined): number {
  if (v === null || v === undefined) return Number.POSITIVE_INFINITY;
  return typeof v === "number" ? v : Date.parse(v);
}

/** 개인전: 1) 완료 여부 2) 완료 시각(빠를수록) 3) 목표 카드 수 */
export function rankIndividuals(players: readonly RankPlayer[]): RankedPlayer[] {
  const key = (p: RankPlayer): [number, number, number] =>
    p.missionCompleted ? [0, ts(p.completedAt), 0] : [1, 0, -p.matchingCards];
  const sorted = players.slice().sort((x, y) => {
    const a = key(x);
    const b = key(y);
    return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  });
  const out: RankedPlayer[] = [];
  sorted.forEach((p, i) => {
    const prev = out[i - 1];
    const same = prev && key(prev).every((v, k) => v === key(p)[k]);
    out.push({ ...p, rank: same ? prev.rank : i + 1 });
  });
  return out;
}

export interface TeamInfo {
  id: string;
  name: string;
}

export interface TeamRankRow {
  teamId: string;
  name: string;
  members: number;
  completed: number;
  completionRatio: number;
  cardRatio: number;
  /** 모든 모둠원이 완료한 경우 마지막 완료 시각 */
  allDoneAt: number | null;
  rank: number;
}

/**
 * 모둠전 순위
 *  - rule "all"  : 모두 완료한 모둠이 먼저(완료 시각 순), 그다음 완료 비율, 목표 카드 비율
 *  - rule "ratio": 완료 비율, 목표 카드 비율, (동률 시) 모두 완료 시각
 */
export function rankTeams(teams: readonly TeamInfo[], players: readonly RankPlayer[], rule: "all" | "ratio" = "all"): TeamRankRow[] {
  const rows = teams
    .map((t) => {
      const members = players.filter((p) => p.teamId === t.id && p.active !== false);
      const completed = members.filter((p) => p.missionCompleted).length;
      const cards = members.reduce((s, p) => s + Math.min(2, p.matchingCards), 0);
      const allDone = members.length > 0 && completed === members.length;
      const allDoneAt = allDone ? Math.max(...members.map((m) => ts(m.completedAt))) : null;
      return {
        teamId: t.id,
        name: t.name,
        members: members.length,
        completed,
        completionRatio: members.length ? completed / members.length : 0,
        cardRatio: members.length ? cards / (members.length * 2) : 0,
        allDoneAt,
        rank: 0,
      };
    })
    .filter((r) => r.members > 0);

  const key = (r: TeamRankRow): number[] =>
    rule === "all"
      ? [r.allDoneAt === null ? 1 : 0, r.allDoneAt ?? 0, -r.completed * 1e6 / Math.max(1, r.members), -r.cardRatio]
      : [-r.completed * 1e6 / Math.max(1, r.members), -r.cardRatio, r.allDoneAt ?? Number.POSITIVE_INFINITY];
  // 정수 비교를 위해 비율은 분수 비교로 정확히 처리
  const cmp = (a: TeamRankRow, b: TeamRankRow) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
    }
    return 0;
  };
  rows.sort(cmp);
  rows.forEach((r, i) => {
    r.rank = i > 0 && cmp(rows[i - 1], r) === 0 ? rows[i - 1].rank : i + 1;
  });
  return rows;
}
