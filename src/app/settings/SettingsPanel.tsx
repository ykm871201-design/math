"use client";

import { Parchment, Toggle, toast, useMounted } from "@/components/ui/kit";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { play, startMusic, stopMusic } from "@/lib/sound";

export function SettingsPanel() {
  const p = usePrefs();
  const mounted = useMounted();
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
          공용 기기를 다른 학생이 쓸 때 눌러 주세요. 이 기기에 남은 접속 정보만 지워지고, 선생님 화면의 결과는 남아 있어요.
        </div>
        <button
          className="btn btn-red btn-sm"
          onClick={() => {
            if (!confirm("이 기기의 접속 정보를 지울까요? 참여 중이던 게임방에는 다시 이름을 적고 들어가야 해요.")) return;
            Object.keys(localStorage)
              .filter((k) => k.startsWith("potion-"))
              .forEach((k) => localStorage.removeItem(k));
            toast("지웠어요!", "good");
          }}
        >
          접속 정보 지우기
        </button>
      </div>
    </Parchment>
  );
}
