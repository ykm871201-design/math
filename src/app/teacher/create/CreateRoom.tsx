"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { ConfigMissing, Parchment, Toggle, toast } from "@/components/ui/kit";
import { SettingsForm } from "@/components/teacher/SettingsForm";
import { saveAdminKey } from "@/lib/adminKeys";
import { STORAGE_KEYS, storageSet } from "@/lib/storage";
import { DEFAULT_SETTINGS, clampSettings, type GameMode, type RoomSettings } from "@/lib/game/settings";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { GameError, rpc } from "@/lib/supabase/rpc";

export function CreateRoom() {
  const router = useRouter();
  const [name, setName] = useState(() => `${new Date().getMonth() + 1}월 ${new Date().getDate()}일 물약 대작전`);
  const [mode, setMode] = useState<GameMode>("team");
  const [s, setS] = useState<RoomSettings>(DEFAULT_SETTINGS);
  const [dev, setDev] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!isSupabaseConfigured) return <ConfigMissing />;

  const create = async () => {
    setBusy(true);
    try {
      const r = await rpc<{ room_id: string; room_code: string; admin_key: string }>("create_room", {
        p_name: name.trim(),
        p_mode: mode,
        p_settings: clampSettings(s),
        p_dev: dev,
      });
      saveAdminKey(r.room_id, r.room_code, r.admin_key);
      storageSet("session", STORAGE_KEYS.newRoom, r.room_id);
      router.push(`/teacher/room/${r.room_id}`);
    } catch (e) {
      toast(e instanceof GameError ? e.friendly : "만들지 못했어요.", "bad");
      setBusy(false);
    }
  };

  return (
    <Parchment className="p-5">
      <label className="mb-1 block font-display text-lg" htmlFor="rn">
        게임방 이름
      </label>
      <input id="rn" className="field mb-3 w-full" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      <SettingsForm mode={mode} setMode={setMode} s={s} set={(p) => setS((x) => ({ ...x, ...p }))} />
      <div className="mt-2 rounded-2xl bg-ice/40 p-3">
        <Toggle
          label="개발·테스트 도구 켜기"
          hint="가상 학생 추가, 자동 진행, 연결 끊김 시험 같은 도구를 선생님 화면에서 쓸 수 있어요. 학생에게는 보이지 않아요."
          checked={dev}
          onChange={setDev}
        />
      </div>
      <button className="btn btn-gold btn-lg mt-4 w-full" disabled={busy || !name.trim()} onClick={create}>
        <Sparkles /> 게임방 만들기
      </button>
    </Parchment>
  );
}
