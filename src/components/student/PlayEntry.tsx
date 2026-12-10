"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { motion } from "motion/react";
import { ArrowLeft, LogIn } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { ClientOnly, ConfigMissing, ErrorBox, Parchment, Spinner, cx } from "@/components/ui/kit";
import { ANIMALS, type AnimalId } from "@/lib/game/characters";
import { play } from "@/lib/sound";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { STORAGE_KEYS, storageGetJson, storageSet } from "@/lib/storage";
import { GameError, rpcOk } from "@/lib/supabase/rpc";
import type { PeekRoom } from "@/lib/types";
import { StudentGame } from "./StudentGame";

const LAST = STORAGE_KEYS.lastJoin;

export function PlayEntry({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return (
    <ClientOnly fallback={<Spinner />}>
      {isSupabaseConfigured ? <Entry code={code} /> : <div className="p-6"><ConfigMissing /></div>}
    </ClientOnly>
  );
}

function Entry({ code }: { code: string }) {
  const [room, setRoom] = useState<PeekRoom | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [joinedId, setJoinedId] = useState<string | null>(null);
  const [kicked, setKicked] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let alive = true;
    rpcOk<PeekRoom>("peek_room", { p_code: code })
      .then((r) => {
        if (!alive) return;
        setRoom(r);
        setErr(null);
        if (r.my_player) setJoinedId(r.room_id);
      })
      .catch((e) => alive && setErr(e instanceof GameError ? e.friendly : "다시 시도해 주세요."));
    return () => {
      alive = false;
    };
  }, [code, reload]);

  if (kicked) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-4">
        <ErrorBox text={kicked} />
        <Link href="/" className="btn btn-paper fixed left-4 top-4">
          처음으로
        </Link>
      </div>
    );
  }
  if (err) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4">
        <ErrorBox text={err} onRetry={() => setReload((x) => x + 1)} />
        <Link href="/join" className="btn btn-paper">
          참여 코드 다시 넣기
        </Link>
      </div>
    );
  }
  if (joinedId) {
    return (
      <StudentGame
        roomId={joinedId}
        onLeft={(why) => {
          setJoinedId(null);
          if (why === "KICKED") setKicked("선생님이 게임방에서 내보냈어요. 선생님께 여쭤봐요.");
          else setReload((x) => x + 1);
        }}
      />
    );
  }
  if (!room) return <Spinner label="게임방을 찾는 중…" />;
  return <JoinForm code={code} room={room} onJoined={(id) => setJoinedId(id)} />;
}

function JoinForm({ code, room, onJoined }: { code: string; room: PeekRoom; onJoined: (roomId: string) => void }) {
  const saved = storageGetJson<{ name?: string; number?: string; avatar?: AnimalId }>("local", LAST, {}) ?? {};
  const [name, setName] = useState(saved.name ?? "");
  const [num, setNum] = useState(saved.number ?? "");
  const [avatar, setAvatar] = useState<AnimalId | null>(saved.avatar ?? null);
  const [step, setStep] = useState<1 | 2>(1);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const next = () => {
    if (!name.trim() && !num.trim()) return setErr("이름이나 번호 중 하나는 꼭 적어 주세요.");
    if (num && (Number(num) < 1 || Number(num) > 99)) return setErr("번호는 1부터 99까지 적을 수 있어요.");
    setErr(null);
    setStep(2);
  };

  const join = async () => {
    if (!avatar || busy) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await rpcOk<{ room_id: string }>("join_room", {
        p_code: code,
        p_name: name.trim(),
        p_number: num ? Number(num) : null,
        p_avatar: avatar,
      });
      storageSet("local", LAST, JSON.stringify({ name: name.trim(), number: num, avatar }));
      play("correct");
      onJoined(r.room_id);
    } catch (e) {
      setErr(e instanceof GameError ? e.friendly : "다시 시도해 주세요.");
      if (e instanceof GameError && (e.code === "NAME_TAKEN" || e.code === "TAKEOVER_WAIT")) setStep(1);
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col items-center px-4 py-6">
      <div className="mb-4 flex w-full items-center gap-3">
        <Link href="/join" className="btn btn-paper btn-sm">
          <ArrowLeft size={20} />
        </Link>
        <h1 className="wood wood-sign truncate text-xl sm:text-2xl">{room.room_name}</h1>
        <span className="chip ml-auto border-parchment/50 text-parchment">
          {room.game_mode === "team" ? "모둠 대결" : "개인 대결"} · {room.player_count}/{room.max_players}명
        </span>
      </div>
      {step === 1 ? (
        <Parchment className="w-full max-w-md p-5">
          <h2 className="mb-1 text-2xl">내 이름을 알려 주세요</h2>
          <p className="mb-4 text-sm text-wood">이름 대신 번호만 적어도 괜찮아요. 이메일이나 비밀번호는 필요 없어요.</p>
          <label className="mb-1 block font-display text-lg" htmlFor="nm">
            이름 (또는 별명)
          </label>
          <input id="nm" className="field mb-3 w-full" maxLength={12} value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 김하늘" autoComplete="off" />
          <label className="mb-1 block font-display text-lg" htmlFor="no">
            번호 (선택)
          </label>
          <input
            id="no"
            className="field mb-3 w-32"
            inputMode="numeric"
            maxLength={2}
            value={num}
            onChange={(e) => setNum(e.target.value.replace(/\D/g, "").slice(0, 2))}
            placeholder="예: 7"
            onKeyDown={(e) => e.key === "Enter" && next()}
          />
          {err && <p className="mb-3 rounded-xl bg-berry/10 p-2 font-display text-berry-dark">{err}</p>}
          <button className="btn btn-gold btn-lg w-full" onClick={next}>
            다음: 동물 친구 고르기
          </button>
        </Parchment>
      ) : (
        <Parchment className="w-full p-5">
          <h2 className="mb-3 text-center text-2xl">함께할 동물 친구를 골라요</h2>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6" role="radiogroup" aria-label="동물 친구">
            {ANIMALS.map((a) => (
              <motion.button
                key={a.id}
                role="radio"
                aria-checked={avatar === a.id}
                whileTap={{ scale: 0.94 }}
                onClick={() => {
                  setAvatar(a.id);
                  play("tap");
                }}
                className={cx(
                  "flex flex-col items-center rounded-2xl border-[3px] p-1 transition-colors",
                  avatar === a.id ? "border-gold-dark bg-gold/40" : "border-transparent bg-white/60 hover:bg-white",
                )}
              >
                <Animal id={a.id} size={86} mood={avatar === a.id ? "happy" : "normal"} />
                <span className="font-display">{a.name}</span>
              </motion.button>
            ))}
          </div>
          {err && <p className="mt-3 rounded-xl bg-berry/10 p-2 text-center font-display text-berry-dark">{err}</p>}
          <div className="mt-4 flex justify-center gap-3">
            <button className="btn btn-paper" onClick={() => setStep(1)}>
              <ArrowLeft size={20} /> 이름 고치기
            </button>
            <button className="btn btn-green btn-lg" disabled={!avatar || busy} onClick={join}>
              <LogIn /> 산장으로 들어가기
            </button>
          </div>
        </Parchment>
      )}
    </main>
  );
}
