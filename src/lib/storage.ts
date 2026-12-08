"use client";

/**
 * localStorage / sessionStorage 를 안전하게 쓰는 도우미.
 * 사파리 개인정보 보호 모드, 저장 공간 가득 참, 관리 정책으로 막힌 기기 등에서는
 * 접근만 해도 예외가 날 수 있으므로 모든 접근을 try/catch 로 감싼다.
 */
type Kind = "local" | "session";

function store(kind: Kind): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

export function storageGet(kind: Kind, key: string): string | null {
  try {
    return store(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function storageSet(kind: Kind, key: string, value: string): boolean {
  try {
    const s = store(kind);
    if (!s) return false;
    s.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function storageRemove(kind: Kind, key: string) {
  try {
    store(kind)?.removeItem(key);
  } catch {
    /* 저장 불가 환경 */
  }
}

export function storageKeys(kind: Kind): string[] {
  try {
    const s = store(kind);
    if (!s) return [];
    const out: string[] = [];
    for (let i = 0; i < s.length; i++) {
      const k = s.key(i);
      if (k) out.push(k);
    }
    return out;
  } catch {
    return [];
  }
}

export function storageGetJson<T>(kind: Kind, key: string, fallback: T): T {
  const raw = storageGet(kind, key);
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 앱이 쓰는 저장소 키 (한곳에서 관리) */
export const STORAGE_KEYS = {
  /** 학생: 마지막으로 입력한 이름·번호·캐릭터 */
  lastJoin: "potion-last-join",
  /** 교사: 이 기기에서 만든 방의 관리 키 — 공용 기기 정리 때도 지우지 않는다 */
  adminKeys: "potion-admin-keys",
  /** 효과음·움직임·글자 크기 */
  prefs: "potion-prefs",
  /** Supabase 익명 로그인 세션 (접두어) */
  authPrefix: "potion-game-auth",
  /** (session) 방금 끝난 대결 알림을 닫음 */
  dismissedMatch: "potion-dismissed-match",
  /** (session) 방금 만든 방: 관리 키 안내 한 번 보여 주기 */
  newRoom: "potion-new-room",
} as const;
