"use client";

import { useSyncExternalStore } from "react";

export interface Prefs {
  sound: boolean; // 효과음 (기본: 꺼짐)
  music: boolean; // 배경음악 (기본: 꺼짐)
  motion: "system" | "reduce" | "full"; // 움직임 줄이기
  bigText: boolean;
}

const KEY = "potion-prefs";
const DEFAULT: Prefs = { sound: false, music: false, motion: "system", bigText: false };
const listeners = new Set<() => void>();
let cache: Prefs | null = null;

function read(): Prefs {
  if (cache) return cache;
  try {
    cache = { ...DEFAULT, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    cache = DEFAULT;
  }
  return cache;
}

export function getPrefs(): Prefs {
  if (typeof window === "undefined") return DEFAULT;
  return read();
}

export function setPrefs(patch: Partial<Prefs>) {
  cache = { ...read(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* 저장 불가 환경 */
  }
  applyPrefsToDocument(cache);
  listeners.forEach((l) => l());
}

export function applyPrefsToDocument(p: Prefs = getPrefs()) {
  if (typeof document === "undefined") return;
  const reduce = p.motion === "reduce" || (p.motion === "system" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  document.documentElement.dataset.motion = reduce ? "reduce" : "full";
  document.documentElement.dataset.bigtext = p.bigText ? "1" : "0";
}

/** 저장된 설정을 지우고 기본값으로 되돌린다 (공용 기기 정리). 메모리 캐시도 비우고 화면에 알린다. */
export function resetPrefs() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* 저장 불가 환경 */
  }
  cache = null;
  applyPrefsToDocument(getPrefs());
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, getPrefs, () => DEFAULT);
}

export function useReducedMotion(): boolean {
  const p = usePrefs();
  const sys = useSyncExternalStore(
    (l) => {
      // 오래된 브라우저·내장 웹뷰에는 matchMedia나 addEventListener가 없을 수 있다
      const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
      if (!mq) return () => {};
      if (typeof mq.addEventListener === "function") {
        mq.addEventListener("change", l);
        return () => mq.removeEventListener("change", l);
      }
      mq.addListener?.(l);
      return () => mq.removeListener?.(l);
    },
    () => (typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false),
    () => false,
  );
  return p.motion === "reduce" || (p.motion === "system" && sys);
}
