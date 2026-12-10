/**
 * 실시간 화면의 "다시 불러올지" 판단 (React와 무관한 순수 로직 — 단위 테스트 대상).
 *
 * - received: 신호·하트비트로 알게 된 최신 버전
 * - applied : 실제로 화면 데이터를 성공적으로 받아 반영한 시점의 버전
 * 신호를 받았더라도 불러오기에 실패하면 applied 가 그대로라서 다음 하트비트에서 다시 불러온다.
 * 버전이 바뀌지 않아도(보급 대기 시간처럼 시간이 지나면 달라지는 정보) staleMs 가 지나면 다시 불러온다.
 */
export type SignalKind = "room" | "player";

export interface Versions {
  room: number;
  player: number;
}

export class LiveSync {
  received: Versions = { room: -1, player: -1 };
  applied: Versions = { room: -1, player: -1 };
  /** 마지막으로 성공한 불러오기 시각(ms). 0이면 아직 없음 */
  lastOkAt: number | null = null;
  failed = false;

  /** 구독 대상(방·학생)이 바뀌면 이전 버전 기록은 의미가 없다 */
  reset() {
    this.received = { room: -1, player: -1 };
    this.applied = { room: -1, player: -1 };
  }

  signal(kind: SignalKind, v: number) {
    if (Number.isFinite(v)) this.received[kind] = Math.max(this.received[kind], v);
  }

  heartbeat(hb: { room_version?: number | null; player_version?: number | null }) {
    if (hb.room_version != null) this.signal("room", Number(hb.room_version));
    if (hb.player_version != null) this.signal("player", Number(hb.player_version));
  }

  /** 불러오기 시작 직전에 호출: 이 불러오기가 반영할 버전 */
  beginLoad(): Versions {
    return { ...this.received };
  }

  loadOk(snap: Versions, now: number) {
    this.applied = { room: Math.max(this.applied.room, snap.room), player: Math.max(this.applied.player, snap.player) };
    this.failed = false;
    this.lastOkAt = now;
  }

  loadFailed() {
    this.failed = true;
  }

  needsRefresh(now: number, realtimeOk: boolean, staleMs: number): boolean {
    return (
      this.failed ||
      !realtimeOk ||
      this.received.room > this.applied.room ||
      this.received.player > this.applied.player ||
      this.lastOkAt === null ||
      now - this.lastOkAt >= staleMs
    );
  }
}
