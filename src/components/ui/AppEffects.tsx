"use client";

import { useEffect } from "react";
import { applyPrefsToDocument } from "@/lib/prefs";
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
