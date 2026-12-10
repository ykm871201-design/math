"use client";

import { ensureSession, supabase } from "./client";
import { GameError, unwrapOk } from "./errors";

export { GameError };

/** 같은 요청을 두 번 보내도 결과가 바뀌지 않는(읽기·정비) RPC만 네트워크 오류 때 다시 보낸다 */
export function isRetrySafe(fn: string): boolean {
  return fn.startsWith("get_") || fn === "heartbeat" || fn === "tick" || fn === "peek_room" || fn === "list_my_rooms";
}

/** 서버 RPC 호출. 실패하면 GameError(code, friendly)를 던진다. */
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    await ensureSession();
  } catch (e) {
    throw new GameError(e);
  }
  const attempts = isRetrySafe(fn) ? 2 : 1;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 400));
    try {
      const { data, error } = await supabase().rpc(fn, args);
      if (error) throw new GameError(error.message);
      return data as T;
    } catch (e) {
      lastErr = e;
      // 네트워크 오류만 다시 시도 (서버가 거절한 요청은 다시 보내지 않는다)
      if (e instanceof GameError && e.code !== "NETWORK") throw e;
    }
  }
  throw lastErr instanceof GameError ? lastErr : new GameError(lastErr);
}

/** {ok:false, code}로 거절하는 RPC(peek_room·join_room·claim_room 등)를 예외로 바꿔 호출한다. */
export async function rpcOk<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  return unwrapOk(await rpc<T>(fn, args));
}
