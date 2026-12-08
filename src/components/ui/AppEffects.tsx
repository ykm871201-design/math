"use client";

import { useEffect } from "react";
import { MotionConfig } from "motion/react";
import { applyPrefsToDocument, usePrefs } from "@/lib/prefs";
import { installAudioUnlock } from "@/lib/sound";
import { Toaster } from "./kit";

/** 앱 전체 공통: 설정 적용, 첫 터치 때 오디오 잠금 해제, 알림창 */
export function AppEffects() {
  useEffect(() => {
    applyPrefsToDocument();
    installAudioUnlock();
  }, []);
  return <Toaster />;
}

/** 설정의 '움직임 줄이기'를 motion 애니메이션에도 적용 */
export function MotionPrefs({ children }: { children: React.ReactNode }) {
  const prefs = usePrefs();
  const mode = prefs.motion === "reduce" ? "always" : prefs.motion === "full" ? "never" : "user";
  return <MotionConfig reducedMotion={mode}>{children}</MotionConfig>;
}
