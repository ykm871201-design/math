"use client";

import { useEffect, useRef, useState } from "react";
import { Bot, CheckCircle2, FlaskConical, Play, Square, Trash2, WifiOff, Wrench } from "lucide-react";
import { cx, toast } from "@/components/ui/kit";
import { createRoundDeal, isHandComplete, targetOf, validateDeal } from "@/lib/game/deck";
import { mulberry32 } from "@/lib/game/random";
import { rpc } from "@/lib/supabase/rpc";
import type { TeacherView } from "@/lib/types";
import type { TAct } from "./Dashboard";

/** 개발·테스트 도구 (개발 모드로 만든 게임방의 교사 화면에서만 보임) */
export function DevTools({ v, act, realtimeOk }: { v: TeacherView; act: TAct; realtimeOk: boolean }) {
  const [count, setCount] = useState(8);
  const [auto, setAuto] = useState(false);
  const [acc, setAcc] = useState(0.75);
  const [log, setLog] = useState<string[]>([]);
  const running = useRef(false);
  const bots = v.players.filter((p) => p.is_bot);
  const say = (t: string) => setLog((l) => [`${new Date().toLocaleTimeString("ko-KR")} ${t}`, ...l].slice(0, 12));

  useEffect(() => {
    if (!auto) return;
    let stop = false;
    const loop = async () => {
      if (stop) return;
      if (!running.current) {
        running.current = true;
        try {
          const r = await rpc<{ actions: number }>("dev_bot_step", { p_room_id: v.room.id, p_accuracy: acc });
          if (r.actions > 0) say(`가상 학생 행동 ${r.actions}개`);
        } catch (e) {
          say(`오류: ${(e as Error).message}`);
        } finally {
          running.current = false;
        }
      }
      setTimeout(loop, 1300);
    };
    void loop();
    return () => {
      stop = true;
    };
  }, [auto, acc, v.room.id]);

  const deckCheck = () => {
    let ok = 0;
    const problems: string[] = [];
    for (let n = 1; n <= 30; n++) {
      for (let t = 0; t < 20; t++) {
        const players = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, teamId: `t${i % 4}` }));
        const rng = mulberry32(n * 1000 + t);
        const deal = createRoundDeal(players, rng, {
          difficulty: (["easy", "normal", "hard", "mixed"] as const)[t % 4],
          step: t % 5 === 0 ? 10 : 100,
          handSize: 2 + (t % 4),
          measure: (["volume", "weight", "mixed"] as const)[t % 3],
        });
        const val = validateDeal(players, deal);
        const anyComplete = players.some((p) => isHandComplete(deal.hands[p.id], targetOf(deal.questions[p.id]), deal.handSize));
        if (val.ok && !anyComplete) ok++;
        else problems.push(`${n}명 #${t}: ${val.errors.join(", ") || "처음부터 완성된 손패"}`);
      }
    }
    say(`문제·카드 생성 검사: ${ok}/600 통과${problems.length ? ` · 문제 ${problems.slice(0, 2).join(" / ")}` : ""}`);
    toast(problems.length ? "생성 검사에서 문제가 있어요." : "문제·카드 생성 검사 통과!", problems.length ? "bad" : "good");
  };

  const integrity = async () => {
    const r = await act<{ ok: boolean; bad_hands: unknown[]; orphan_computer_cards: number; multi_protect: number; duplicate_matches: number; total_cards: number }>("check_card_integrity");
    if (!r) return;
    say(
      r.ok
        ? `카드 무결성 통과 (전체 ${r.total_cards}장, 모든 학생 손패 수 맞음)`
        : `카드 무결성 문제: 손패 이상 ${r.bad_hands.length}명, 남은 컴퓨터 카드 ${r.orphan_computer_cards}, 보호 중복 ${r.multi_protect}, 중복 대결 ${r.duplicate_matches}`,
    );
    toast(r.ok ? "카드 무결성 검사 통과!" : "카드 무결성 문제가 있어요.", r.ok ? "good" : "bad");
  };

  return (
    <section className="rounded-3xl border-[3px] border-dashed border-night bg-ice/70 p-3">
      <h2 className="mb-2 flex items-center gap-2 font-display text-xl text-night">
        <Wrench /> 개발·테스트 도구 <span className="text-sm">(학생 화면에는 보이지 않아요)</span>
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1 font-display">
          가상 학생
          <input className="field w-20 py-1 text-center" type="number" min={1} max={30} value={count} onChange={(e) => setCount(Math.max(1, Math.min(30, Number(e.target.value) || 1)))} />명
        </label>
        <button className="btn btn-night btn-sm" onClick={() => void act("dev_add_bots", { p_count: count }, `가상 학생 ${count}명을 넣었어요.`)}>
          <Bot size={16} /> 추가
        </button>
        <button className="btn btn-paper btn-sm" disabled={bots.length === 0} onClick={() => void act("dev_remove_bots", {}, "가상 학생을 모두 내보냈어요.")}>
          <Trash2 size={16} /> 모두 빼기 ({bots.length})
        </button>
        <span className="mx-1 h-8 w-px bg-night/30" />
        <button className={cx("btn btn-sm", auto ? "btn-red" : "btn-green")} onClick={() => setAuto((x) => !x)}>
          {auto ? <Square size={16} /> : <Play size={16} />} 가상 학생 자동 진행 {auto ? "멈추기" : "시작"}
        </button>
        <label className="flex items-center gap-1 text-sm">
          정답률
          <input type="range" min={0.2} max={1} step={0.05} value={acc} onChange={(e) => setAcc(Number(e.target.value))} />
          {Math.round(acc * 100)}%
        </label>
        <button
          className="btn btn-paper btn-sm"
          disabled={bots.length === 0}
          onClick={async () => {
            const b = bots.filter((x) => !x.dev_offline)[0];
            if (b) await act("dev_set_offline", { p_player_id: b.id, p_offline: true }, `${b.name} 연결을 끊었어요 (90초 뒤 카드 회수).`);
          }}
        >
          <WifiOff size={16} /> 연결 끊김 시험
        </button>
        <span className="mx-1 h-8 w-px bg-night/30" />
        <button className="btn btn-paper btn-sm" onClick={deckCheck}>
          <FlaskConical size={16} /> 문제·카드 생성 검사
        </button>
        <button className="btn btn-paper btn-sm" onClick={() => void integrity()}>
          <CheckCircle2 size={16} /> 카드 무결성 검사
        </button>
        <span className={cx("chip", realtimeOk ? "bg-leaf text-white" : "bg-gold")}>실시간 {realtimeOk ? "연결됨" : "확인 중"}</span>
      </div>
      {log.length > 0 && (
        <ul className="mt-2 max-h-36 overflow-y-auto rounded-xl bg-white/70 p-2 font-mono text-xs scroll-thin">
          {log.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
