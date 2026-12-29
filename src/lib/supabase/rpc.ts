"use client";

import { ensureSession, supabase } from "./client";
import { withDeadline } from "./deadline";
import { GameError, unwrapOk } from "./errors";

export { GameError };

/** 같은 요청을 두 번 보내도 결과가 바뀌지 않는(읽기·정비) RPC만 네트워크 오류 때 다시 보낸다 */
export function isRetrySafe(fn: string): boolean {
  return fn.startsWith("get_") || fn === "heartbeat" || fn === "tick" || fn === "peek_room" || fn === "list_my_rooms";
}

export type SyncIssue = "SLOW" | "REQUEST_TIMEOUT" | "SERVER_TIMEOUT" | "NETWORK";
export type OnIssue = (fn: string, issue: SyncIssue, duration: number) => void;

const liveCalls = new Set(["get_student_view", "get_teacher_view", "get_display_view", "heartbeat", "tick"]);

/** 시도별 제한. 쓰기 응답이 유실되면 호출자가 상태를 조회한다. 쓰기 자체는 반복하지 않는다. */
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}, onIssue?: OnIssue): Promise<T> {
  const timeout = liveCalls.has(fn) ? 5000 : 15_000;
  for (let attempt = 0; ; attempt++) {
    const start = Date.now();
    try {
      const value = await withDeadline(timeout, async (signal) => {
        await ensureSession();
        // 로그인 도중 제한 시간이 지난 쓰기가 나중에 전송되지 않게 한다.
        if (signal.aborted) throw new GameError("REQUEST_TIMEOUT");
        const sb = supabase();
        const api = process.env.NEXT_PUBLIC_MATH_SCHEMA === "math_game" ? sb.schema("math_game") : sb;
        const { data, error } = await api.rpc(fn, args).abortSignal(signal);
        if (error) {
          if (["57014", "55P03", "PGRST003"].includes(error.code)) throw new GameError("SERVER_TIMEOUT");
          throw new GameError(error.message);
        }
        return data as T;
      });
      const elapsed = Date.now() - start;
      if (elapsed >= 2000) onIssue?.(fn, "SLOW", elapsed);
      return value;
    } catch (e) {
      const err = e instanceof GameError ? e : new GameError(e);
      const code = err.code;
      if (code === "NETWORK" || code === "REQUEST_TIMEOUT" || code === "SERVER_TIMEOUT") {
        onIssue?.(fn, code, Date.now() - start);
      }
      if (attempt || !isRetrySafe(fn) || (code !== "NETWORK" && code !== "REQUEST_TIMEOUT")) throw err;
      await new Promise((resolve) => setTimeout(resolve, 300 + Math.floor(Math.random() * 400)));
    }
  }
}

/** {ok:false, code}로 거절하는 RPC(peek_room·join_room·claim_room 등)를 예외로 바꿔 호출한다. */
export async function rpcOk<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  return unwrapOk(await rpc<T>(fn, args));
}
