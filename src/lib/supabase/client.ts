"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { withDeadline } from "./deadline";
import { STORAGE_KEYS, storageKeys, storageRemove } from "@/lib/storage";

/**
 * 브라우저 전용 Supabase 클라이언트.
 * 공개 가능한 URL·publishable(anon) 키만 사용한다. service role 키는 절대 클라이언트에 두지 않는다.
 */
const URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

export const isSupabaseConfigured = URL.length > 0 && KEY.length > 0;

let client: SupabaseClient | null = null;

export function supabase(): SupabaseClient {
  if (!isSupabaseConfigured) throw new Error("SUPABASE_NOT_CONFIGURED");
  client ??= createClient(URL, KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: STORAGE_KEYS.authPrefix },
    realtime: { params: { eventsPerSecond: 20 } },
  });
  return client;
}

let sessionPromise: Promise<string> | null = null;
let authSub: { unsubscribe: () => void } | null = null;

/** 익명 로그인 세션을 보장한다. 새로고침해도 같은 사용자로 유지된다. */
export function ensureSession(): Promise<string> {
  sessionPromise ??= withDeadline(15_000, async (signal) => {
    const sb = supabase();
    const { data } = await sb.auth.getSession();
    let session = data.session;
    if (signal.aborted) throw new Error("REQUEST_TIMEOUT");
    if (!session) {
      const res = await sb.auth.signInAnonymously();
      if (res.error) throw res.error;
      session = res.data.session;
    }
    if (!session) throw new Error("NOT_SIGNED_IN");
    if (signal.aborted) throw new Error("REQUEST_TIMEOUT");
    // 실시간 채널 인증이 끝난 뒤에 구독이 시작되도록 기다린다
    await sb.realtime.setAuth(session.access_token);
    if (signal.aborted) throw new Error("REQUEST_TIMEOUT");
    authSub?.unsubscribe();
    authSub = sb.auth.onAuthStateChange((e, s) => {
      if (s?.access_token) void sb.realtime.setAuth(s.access_token);
      // 로그아웃되거나 세션이 사라지면 다음 호출에서 새로 로그인하도록 캐시를 버린다
      if (e === "SIGNED_OUT" || !s) sessionPromise = null;
    }).data.subscription;
    return session.user.id;
  }).catch((e) => {
    sessionPromise = null;
    throw e;
  });
  return sessionPromise;
}

/**
 * 이 기기의 로그인 세션을 지운다 (공용 기기 정리). 다음 접속 때 새 익명 사용자로 시작한다.
 * 네트워크 없이도 동작하도록 scope: "local" 로 로그아웃하고, 저장소에 남은 세션 키도 직접 지운다.
 */
export async function resetSession(): Promise<void> {
  sessionPromise = null;
  authSub?.unsubscribe();
  authSub = null;
  if (isSupabaseConfigured) {
    try {
      const sb = supabase();
      sb.removeAllChannels();
      await sb.auth.signOut({ scope: "local" });
    } catch {
      /* 오프라인 등: 아래에서 저장소를 직접 정리 */
    }
  }
  storageKeys("local")
    .filter((k) => k.startsWith(STORAGE_KEYS.authPrefix))
    .forEach((k) => storageRemove("local", k));
}
