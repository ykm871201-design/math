import { rpc, type OnIssue, type SyncIssue } from "./rpc";

interface Sample {
  fn: string;
  issue: SyncIssue;
  duration: number;
  at: number;
}

/** 학생당 한 건만 대기. 통신이 회복된 뒤 전송하며 게임 요청을 기다리게 하지 않는다. */
export function studentSync(roomId: string) {
  let pending: Sample | null = null;
  let nextSend = 0;
  const record: OnIssue = (fn, issue, duration) => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (!pending || pending.issue === "SLOW") pending = { fn, issue, duration, at: Date.now() };
  };

  function flush() {
    const now = Date.now();
    if (!pending || now < nextSend) return;
    const sample = pending;
    pending = null;
    if (now - sample.at > 300_000) return;
    nextSend = now + 31_000;
    void rpc("report_sync_delay", {
      p_room_id: roomId, p_operation: sample.fn, p_issue: sample.issue,
      p_ms: Math.max(0, Math.min(120_000, Math.round(sample.duration))),
      p_age_ms: Math.max(0, now - sample.at),
    }).catch(() => { pending ??= sample; });
  }

  async function heartbeat() {
    const hb = await rpc<{ room_version: number; player_version: number | null }>("heartbeat", { p_room_id: roomId }, record);
    flush();
    return hb;
  }
  return { record, heartbeat };
}
