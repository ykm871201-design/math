"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Delete, LogIn } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { ConfigMissing, Parchment, cx } from "@/components/ui/kit";
import { isSupabaseConfigured } from "@/lib/supabase/client";
import { rpcOk, GameError } from "@/lib/supabase/rpc";
import type { PeekRoom } from "@/lib/types";

export function JoinCode() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!isSupabaseConfigured) return <ConfigMissing />;

  const go = async (c = code) => {
    if (c.length !== 6 || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await rpcOk<PeekRoom>("peek_room", { p_code: c });
      router.push(`/play/${c}`);
    } catch (e) {
      setErr(e instanceof GameError ? e.friendly : "다시 시도해 주세요.");
      setBusy(false);
    }
  };
  const press = (d: string) => {
    if (code.length >= 6) return;
    const n = code + d;
    setCode(n);
    setErr(null);
    if (n.length === 6) void go(n);
  };

  return (
    <Parchment className="w-full p-5 text-center">
      <div className="mb-2 flex justify-center">
        <Animal id="owl" size={84} mood="happy" />
      </div>
      <p className="mb-3 font-display text-xl">선생님이 알려 준 참여 코드 6자리를 넣어 주세요.</p>
      <label className="sr-only" htmlFor="code">
        참여 코드
      </label>
      <input
        id="code"
        className="field mb-3 w-full text-center text-4xl tracking-[0.4em]"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={code}
        placeholder="······"
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, "").slice(0, 6);
          setCode(v);
          setErr(null);
        }}
        onKeyDown={(e) => e.key === "Enter" && void go()}
      />
      {err && <p className="mb-3 rounded-xl bg-berry/10 p-2 font-display text-berry-dark">{err}</p>}
      <div className="mx-auto grid max-w-xs grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} className="btn btn-paper text-2xl" onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button className="btn btn-wood" onClick={() => setCode(code.slice(0, -1))} aria-label="지우기">
          <Delete />
        </button>
        <button className="btn btn-paper text-2xl" onClick={() => press("0")}>
          0
        </button>
        <button className={cx("btn btn-green")} onClick={() => void go()} disabled={code.length !== 6 || busy} aria-label="들어가기">
          <LogIn />
        </button>
      </div>
    </Parchment>
  );
}
