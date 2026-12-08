"use client";

import { ensureSession, supabase } from "./client";
import { errorCode, friendlyError } from "./errors";

export class GameError extends Error {
  code: string;
  friendly: string;
  constructor(raw: unknown) {
    const code = errorCode(raw);
    super(code);
    this.code = code;
    this.friendly = friendlyError(raw);
  }
}

/** 서버 RPC 호출. 실패하면 GameError(code, friendly)를 던진다. */
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    await ensureSession();
  } catch (e) {
    throw new GameError(e);
  }
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data, error } = await supabase().rpc(fn, args);
      if (error) throw new GameError(error.message);
      return data as T;
    } catch (e) {
      lastErr = e;
      // 네트워크 오류만 한 번 더 시도 (서버가 거절한 요청은 다시 보내지 않는다)
      if (e instanceof GameError && e.code !== "NETWORK") throw e;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw lastErr instanceof GameError ? lastErr : new GameError(lastErr);
}
