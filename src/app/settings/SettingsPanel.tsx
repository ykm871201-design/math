"use client";

import { useState } from "react";
import { Parchment, Toggle, useMounted } from "@/components/ui/kit";
import { resetPrefs, setPrefs, usePrefs } from "@/lib/prefs";
import { play, startMusic, stopMusic } from "@/lib/sound";
import { STORAGE_KEYS, storageRemove } from "@/lib/storage";
import { resetSession } from "@/lib/supabase/client";

/**
 * 공용 기기 정리: 학생 접속 정보(마지막 이름·캐릭터, 익명 로그인 세션, 화면 설정)만 지운다.
 * 교사가 만든 방의 관리 키(potion-admin-keys)는 기본으로 남긴다 — 로그인이 바뀌어도 「선생님 공간」에서 그 키로 바로 다시 가져올 수 있다.
 * 교사 기기를 넘겨줄 때처럼 키까지 지우려면 withAdminKeys를 켠다.
 */
async function clearDevice(withAdminKeys: boolean) {
  if (withAdminKeys) storageRemove("local", STORAGE_KEYS.adminKeys);
  storageRemove("local", STORAGE_KEYS.lastJoin);
  storageRemove("session", STORAGE_KEYS.dismissedMatch);
  storageRemove("session", STORAGE_KEYS.newRoom);
  stopMusic();
  resetPrefs();
  await resetSession();
  // 메모리에 남은 화면 상태(구독·캐시·Supabase 클라이언트)까지 버려야 하므로 router.push가 아니라 전체 새로 고침으로 첫 화면을 연다.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- 의도한 전체 새로 고침
  window.location.assign("/");
}

export function SettingsPanel() {
  const p = usePrefs();
  const mounted = useMounted();
  const [clearing, setClearing] = useState(false);
  const [withKeys, setWithKeys] = useState(false);
  if (!mounted) return null;
  return (
    <Parchment className="p-5">
      <Toggle
        label="효과음"
        hint="버튼, 정답, 가위바위보 소리 (처음에는 꺼져 있어요)"
        checked={p.sound}
        onChange={(v) => {
          setPrefs({ sound: v });
          if (v) setTimeout(() => play("correct"), 50);
        }}
      />
      <Toggle
        label="배경 음악"
        hint="작은 오르골 소리"
        checked={p.music}
        onChange={(v) => {
          setPrefs({ music: v });
          if (v) startMusic();
          else stopMusic();
        }}
      />
      <hr className="my-3 border-gold" />
      <div className="py-1.5">
        <div className="font-display text-lg">움직임</div>
        <div className="mb-2 text-sm text-wood">눈 내림·카드 뒤집기 같은 움직임을 줄일 수 있어요.</div>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["system", "기기 설정 따르기"],
              ["full", "움직임 보기"],
              ["reduce", "움직임 줄이기"],
            ] as const
          ).map(([v, label]) => (
            <button key={v} className={`btn btn-sm ${p.motion === v ? "btn-gold" : "btn-paper"}`} onClick={() => setPrefs({ motion: v })} aria-pressed={p.motion === v}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <Toggle label="글자 크게" hint="화면의 글자를 조금 더 크게 보여 줘요." checked={p.bigText} onChange={(v) => setPrefs({ bigText: v })} />
      <hr className="my-3 border-gold" />
      <div className="py-1.5">
        <div className="font-display text-lg">이 기기의 게임 기록 지우기</div>
        <div className="mb-2 text-sm text-wood">
          공용 기기를 다른 학생이 쓸 때 눌러 주세요. 이 기기에 남은 학생 접속 정보만 지워지고, 선생님 화면의 결과와 선생님의
          게임방 관리 키는 남아 있어요. (선생님은 「선생님 공간 → 이 기기에 저장된 방 다시 가져오기」로 바로 다시 관리할 수 있어요.)
        </div>
        <label className="mb-2 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={withKeys} onChange={(e) => setWithKeys(e.target.checked)} />
          <span>
            선생님 게임방 관리 키도 함께 지우기
            <span className="block text-wood">기기를 다른 선생님께 넘겨줄 때만 켜세요. 관리 키를 따로 적어 두지 않았다면 그 게임방을 다시 관리할 수 없어요.</span>
          </span>
        </label>
        <button
          className="btn btn-red btn-sm"
          disabled={clearing}
          onClick={async () => {
            if (!confirm("이 기기의 접속 정보를 지울까요? 참여 중이던 게임방에는 다시 이름을 적고 들어가야 해요.")) return;
            if (withKeys && !confirm("관리 키도 지우면, 적어 둔 키가 없을 때 이 기기에서 만든 게임방을 다시 관리할 수 없어요. 정말 지울까요?")) return;
            setClearing(true);
            try {
              await clearDevice(withKeys);
            } catch {
              setClearing(false);
            }
          }}
        >
          {clearing ? "지우는 중…" : "접속 정보 지우기"}
        </button>
      </div>
    </Parchment>
  );
}
