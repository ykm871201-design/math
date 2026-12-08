"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DoorOpen, KeyRound, Plus, Trash2 } from "lucide-react";
import { ConfigMissing, Parchment, Spinner, toast } from "@/components/ui/kit";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { GameError, rpc } from "@/lib/supabase/rpc";

interface MyRoom {
  id: string;
  code: string;
  name: string;
  mode: "team" | "individual";
  status: string;
  created_at: string;
  expires_at: string;
  players: number;
}

const STATUS: Record<string, string> = { lobby: "대기 중", playing: "진행 중", paused: "멈춤", finished: "끝남" };

export function TeacherHome() {
  const router = useRouter();
  const [rooms, setRooms] = useState<MyRoom[] | null>(null);
  const [code, setCode] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    rpc<MyRoom[]>("list_my_rooms")
      .then(setRooms)
      .catch((e) => {
        toast(e instanceof GameError ? e.friendly : "불러오지 못했어요.", "bad");
        setRooms([]);
      });
  }, [reload]);

  if (!isSupabaseConfigured) return <ConfigMissing />;

  const claim = async () => {
    setBusy(true);
    try {
      const r = await rpc<{ room_id: string }>("claim_room", { p_code: code.trim(), p_admin_key: key.trim() });
      router.push(`/teacher/room/${r.room_id}`);
    } catch (e) {
      toast(e instanceof GameError ? e.friendly : "다시 시도해 주세요.", "bad");
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-4 md:grid-cols-[1fr_320px]">
      <Parchment className="p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-2xl">내 게임방</h2>
          <Link href="/teacher/create" className="btn btn-gold">
            <Plus /> 새 게임방 만들기
          </Link>
        </div>
        {!rooms ? (
          <Spinner />
        ) : rooms.length === 0 ? (
          <p className="rounded-2xl bg-white/60 p-4 text-center">
            아직 만든 게임방이 없어요. 「새 게임방 만들기」를 눌러 시작해요.
            <br />
            <span className="text-sm text-wood">게임방은 이 기기(브라우저)에 연결되어 있어요. 다른 기기에서는 관리 키로 가져올 수 있어요.</span>
          </p>
        ) : (
          <ul className="space-y-2">
            {rooms.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-2xl bg-white/60 p-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-display text-xl">{r.name}</div>
                  <div className="text-sm text-wood">
                    코드 {r.code} · {r.mode === "team" ? "모둠" : "개인"} · {STATUS[r.status] ?? r.status} · 학생 {r.players}명 · {new Date(r.created_at).toLocaleDateString("ko-KR")}
                  </div>
                </div>
                <Link href={`/teacher/room/${r.id}`} className="btn btn-green btn-sm">
                  <DoorOpen size={18} /> 열기
                </Link>
                <button
                  className="btn btn-red btn-sm"
                  aria-label="게임방 삭제"
                  onClick={async () => {
                    if (!confirm(`「${r.name}」 게임방과 학생 기록을 모두 지울까요? 되돌릴 수 없어요.`)) return;
                    try {
                      await rpc("delete_room", { p_room_id: r.id });
                      toast("지웠어요.", "good");
                      setReload((x) => x + 1);
                    } catch (e) {
                      toast(e instanceof GameError ? e.friendly : "지우지 못했어요.", "bad");
                    }
                  }}
                >
                  <Trash2 size={18} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-sm text-wood">게임방과 학생 기록은 만든 지 14일이 지나면 자동으로 지워져요.</p>
      </Parchment>
      <Parchment className="h-fit p-5">
        <h2 className="mb-1 flex items-center gap-2 text-xl">
          <KeyRound /> 다른 기기에서 가져오기
        </h2>
        <p className="mb-3 text-sm text-wood">게임방을 만들 때 받은 관리 키를 넣으면 이 기기에서도 관리할 수 있어요. 참여 코드만으로는 관리할 수 없어요.</p>
        <input className="field mb-2 w-full" placeholder="참여 코드 6자리" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        <input className="field mb-3 w-full" placeholder="관리 키" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
        <button className="btn btn-blue w-full" disabled={busy || code.length !== 6 || !key.trim()} onClick={claim}>
          관리 권한 가져오기
        </button>
      </Parchment>
    </div>
  );
}
