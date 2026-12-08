"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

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
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "potion-game-auth" },
    realtime: { params: { eventsPerSecond: 20 } },
  });
  return client;
}

let sessionPromise: Promise<string> | null = null;

/** 익명 로그인 세션을 보장한다. 새로고침해도 같은 사용자로 유지된다. */
export function ensureSession(): Promise<string> {
  sessionPromise ??= (async () => {
    const sb = supabase();
    const { data } = await sb.auth.getSession();
    let session = data.session;
    if (!session) {
      const res = await sb.auth.signInAnonymously();
      if (res.error) throw res.error;
      session = res.data.session;
    }
    if (!session) throw new Error("NOT_SIGNED_IN");
    sb.realtime.setAuth(session.access_token);
    sb.auth.onAuthStateChange((_e, s) => {
      if (s?.access_token) sb.realtime.setAuth(s.access_token);
    });
    return session.user.id;
  })().catch((e) => {
    sessionPromise = null;
    throw e;
  });
  return sessionPromise;
}
