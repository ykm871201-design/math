/** 순위 계산 (서버 기록 기준). 같은 조건이면 공동 순위. */

export interface RankPlayer {
  id: string;
  teamId?: string | null;
  missionCompleted: boolean;
  /** 서버 기준 완료 시각 (ISO 또는 ms) */
  completedAt?: string | number | null;
  /** 보유 카드 중 목표와 같은 카드 수 (0~손패 장수) */
  matchingCards: number;
  active?: boolean;
}

export interface RankedPlayer extends RankPlayer {
  rank: number;
}

/** 완료 시각 → ms. 비어 있거나 읽을 수 없으면 가장 늦은 것으로 본다(NaN이 정렬을 깨지 않게) */
function ts(v: string | number | null | undefined): number {
  if (v === null || v === undefined) return Number.POSITIVE_INFINITY;
  const n = typeof v === "number" ? v : Date.parse(v);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

/** 목표 카드 수: 숫자가 아니면 0, 0~max 범위로 자른다 */
function cardsOf(p: RankPlayer, max = Number.POSITIVE_INFINITY): number {
  const n = Math.floor(Number(p.matchingCards));
  return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : 0;
}

/** 손패 장수 (2~5, 잘못된 값이면 2) */
function cleanHandSize(h: unknown): number {
  const n = Math.floor(Number(h));
  return Number.isFinite(n) ? Math.min(5, Math.max(2, n)) : 2;
}

/** 개인전: 1) 완료 여부 2) 완료 시각(빠를수록) 3) 목표 카드 수 */
export function rankIndividuals(players: readonly RankPlayer[]): RankedPlayer[] {
  const key = (p: RankPlayer): [number, number, number] =>
    p.missionCompleted ? [0, ts(p.completedAt), 0] : [1, 0, -cardsOf(p)];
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
 *  handSize: 이번 판 손패 장수(2~5). 목표 카드 비율 = 목표 카드 수 합 / (모둠원 수 × handSize)
 */
export function rankTeams(
  teams: readonly TeamInfo[],
  players: readonly RankPlayer[],
  rule: "all" | "ratio" = "all",
  handSize: number = 2,
): TeamRankRow[] {
  const hs = cleanHandSize(handSize);
  const rows = teams
    .map((t) => {
      const members = players.filter((p) => p.teamId === t.id && p.active !== false);
      const completed = members.filter((p) => p.missionCompleted).length;
      const cards = members.reduce((s, p) => s + cardsOf(p, hs), 0);
      const allDone = members.length > 0 && completed === members.length;
      const allDoneAt = allDone ? Math.max(...members.map((m) => ts(m.completedAt))) : null;
      return {
        row: {
          teamId: t.id,
          name: t.name,
          members: members.length,
          completed,
          completionRatio: members.length ? completed / members.length : 0,
          cardRatio: members.length ? cards / (members.length * hs) : 0,
          allDoneAt,
          rank: 0,
        } as TeamRankRow,
        cards,
      };
    })
    .filter((r) => r.row.members > 0);

  // 비율은 부동소수 대신 분수(곱셈)로 정확히 비교한다: a/b > c/d ⇔ a·d > c·b
  type Item = (typeof rows)[number];
  const byRatio = (an: number, ad: number, bn: number, bd: number) => {
    const l = an * bd;
    const r = bn * ad;
    return l === r ? 0 : l > r ? -1 : 1; // 큰 쪽이 앞
  };
  const byTime = (a: number | null, b: number | null) => {
    const x = a ?? Number.POSITIVE_INFINITY;
    const y = b ?? Number.POSITIVE_INFINITY;
    return x === y ? 0 : x < y ? -1 : 1;
  };
  const cmp = (A: Item, B: Item): number => {
    const a = A.row;
    const b = B.row;
    const completion = byRatio(a.completed, a.members, b.completed, b.members);
    const card = byRatio(A.cards, a.members, B.cards, b.members);
    if (rule === "all") {
      const doneA = a.allDoneAt === null ? 1 : 0;
      const doneB = b.allDoneAt === null ? 1 : 0;
      return doneA - doneB || byTime(a.allDoneAt, b.allDoneAt) || completion || card;
    }
    return completion || card || byTime(a.allDoneAt, b.allDoneAt);
  };
  rows.sort(cmp);
  rows.forEach((it, i) => {
    it.row.rank = i > 0 && cmp(rows[i - 1], it) === 0 ? rows[i - 1].row.rank : i + 1;
  });
  return rows.map((r) => r.row);
}
