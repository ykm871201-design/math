"use client";

import { useEffect } from "react";
import { motion } from "motion/react";
import { QRCodeSVG } from "qrcode.react";
import { Clock, Crown, Megaphone, PauseCircle } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { Cabin, Lantern, Pine } from "@/components/art/Scenery";
import { ErrorBox, FullscreenButton, Spinner, cx } from "@/components/ui/kit";
import { useCountdown, useDeadlineTick, useLiveView } from "@/lib/live";
import { rankTeams } from "@/lib/game/ranking";
import { rpc } from "@/lib/supabase/rpc";
import type { DisplayView } from "@/lib/types";

/** 전자칠판(교실 TV)용 화면: 오답 수 같은 개인 학습 정보는 보여 주지 않는다. */
export function DisplayBoard({ roomId }: { roomId: string }) {
  const live = useLiveView<DisplayView>({
    load: () => rpc<DisplayView>("get_display_view", { p_room_id: roomId }),
    topics: [`room:${roomId}`],
    pollMs: 8000,
  });
  const v = live.data;
  const r = v?.round ?? null;
  const playing = r?.status === "playing";
  // 전자칠판만 켜져 있어도 종료 시각 도달 및 연결 끊김 정비가 멈추지 않도록 tick 호출
  useDeadlineTick(roomId, playing ? r.ends_at : null, live.serverNow, live.refresh);
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      void rpc("tick", { p_room_id: roomId }).catch(() => {});
    }, 15_000);
    return () => clearInterval(t);
  }, [playing, roomId]);
  if (!v) return live.error ? <div className="p-6"><ErrorBox text={live.error.friendly} onRetry={live.refresh} /></div> : <Spinner />;
  const lobby = !r || v.room.status === "lobby";
  return (
    <div className="flex min-h-dvh flex-col p-4">
      <header className="mb-3 flex items-center gap-3">
        <h1 className="wood wood-sign truncate text-3xl">{v.room.name}</h1>
        {!lobby && <Timer v={v} serverNow={live.serverNow} />}
        <div className="ml-auto flex items-center gap-2">
          <span className="rounded-xl bg-parchment px-3 py-1 font-display text-2xl tracking-widest text-wood-dark">코드 {v.room.code}</span>
          <FullscreenButton label="전체 화면" />
        </div>
      </header>
      {v.room.announcement && (
        <motion.div initial={{ y: -10, opacity: 0 }} animate={{ y: 0, opacity: 1 }} className="mb-3 flex items-center gap-3 rounded-3xl border-4 border-gold-dark bg-gold px-6 py-3 font-display text-4xl text-wood-dark">
          <Megaphone size={40} /> {v.room.announcement}
        </motion.div>
      )}
      {lobby ? <LobbyBoard v={v} /> : v.room.mode === "team" ? <TeamRace v={v} /> : <IndividualBoard v={v} />}
      {r?.status === "paused" && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-night-dark/70">
          <div className="parchment flex items-center gap-4 rounded-3xl px-10 py-8">
            <PauseCircle size={80} className="text-wood" />
            <div className="font-display text-6xl">잠깐 멈춤</div>
          </div>
        </div>
      )}
    </div>
  );
}

function Timer({ v, serverNow }: { v: DisplayView; serverNow: () => number }) {
  const r = v.round!;
  const left = useCountdown(r.status !== "finished" ? r.ends_at : null, serverNow, r.status === "paused" ? r.paused_at : null);
  const text = r.status === "finished" ? "게임 끝" : left != null ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "";
  return (
    <div className={cx("flex items-center gap-2 rounded-2xl border-[3px] border-wood-dark px-4 py-1 font-display text-4xl tabular-nums", left != null && left <= 60 && r.status !== "finished" ? "bg-berry text-white" : "bg-parchment text-wood-dark")}>
      <Clock size={32} /> {text}
    </div>
  );
}

function LobbyBoard({ v }: { v: DisplayView }) {
  const url = `${window.location.origin}/play/${v.room.code}`;
  return (
    <div className="grid flex-1 items-center gap-6 lg:grid-cols-[auto_1fr]">
      <div className="parchment flex flex-col items-center rounded-3xl p-6">
        <QRCodeSVG value={url} size={340} marginSize={2} fgColor="#233d5b" />
        <div className="mt-2 font-display text-2xl">참여 코드</div>
        <div className="font-display text-8xl tracking-[0.2em]">{v.room.code}</div>
      </div>
      <div className="parchment h-full rounded-3xl p-6">
        <h2 className="mb-4 text-4xl">산장에 모인 친구들 ({v.players.length}명)</h2>
        <ul className="flex flex-wrap gap-4">
          {v.players.map((p) => (
            <motion.li key={p.id} initial={{ scale: 0 }} animate={{ scale: 1 }} className="flex w-24 flex-col items-center">
              <Animal id={p.avatar} size={80} mood="happy" />
              <span className="w-full truncate text-center font-display text-lg">{p.name}</span>
            </motion.li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** 모둠 대결: 눈길을 따라 산장으로 가는 경주판 */
function TeamRace({ v }: { v: DisplayView }) {
  const size = v.room.handSize ?? 2;
  const rule = v.room.teamWinRule === "ratio" ? "ratio" : "all";
  const winner = rule === "all" ? v.round?.winner_team_id : null;
  const finished = v.round?.status === "finished";
  const rows = v.teams.map((t) => {
    const activeMembers = t.members.filter((m) => !m.away);
    const total = activeMembers.length;
    const done = activeMembers.filter((m) => m.completed).length;
    const progress = total > 0 ? activeMembers.reduce((a, m) => a + (m.completed ? 1 : (m.matching / size) * 0.6), 0) / total : 0;
    return { ...t, activeMembers, done, total, progress: Math.min(1, progress) };
  });
  // 결과 리포트와 같은 규칙(rankTeams)으로 순위를 매기고, '모두 완료' 규칙일 때만 서버가 정한 우승 모둠을 1위로 둔다
  const order = rankTeams(
    v.teams,
    v.teams.flatMap((t) =>
      t.members.map((m) => ({
        id: m.id,
        teamId: t.id,
        missionCompleted: m.completed,
        completedAt: m.completed_at,
        matchingCards: m.matching,
        active: !m.away,
      })),
    ),
    rule,
    size,
  );
  const byId = new Map(rows.map((t) => [t.id, t]));
  const sorted = [...order].sort((a, b) => (a.teamId === winner ? -1 : b.teamId === winner ? 1 : 0));
  const ranked: ((typeof rows)[number] & { rank: number })[] = [];
  sorted.forEach((o, i) => {
    const prev = ranked[i - 1];
    const tie = prev && prev.id !== winner && o.teamId !== winner && order.find((x) => x.teamId === prev.id)?.rank === o.rank;
    ranked.push({ ...byId.get(o.teamId)!, rank: tie ? prev.rank : i + 1 });
  });
  return (
    <div className="flex flex-1 gap-4">
      <div className="parchment relative flex flex-1 flex-col justify-around overflow-hidden rounded-3xl px-4 py-3">
        {rows.map((t) => (
          <div key={t.id} className="relative flex h-24 items-center">
            <div className="w-40 shrink-0 pr-2">
              <div className="flex items-center gap-2 font-display text-2xl" style={{ color: t.color }}>
                <Animal id={t.avatar} size={44} /> {t.name}
              </div>
              <div className="font-display text-xl">
                {t.done}/{t.total}명 도착
              </div>
            </div>
            {/* 눈길 */}
            <div className="relative h-14 flex-1">
              <div className="absolute inset-x-0 top-1/2 h-8 -translate-y-1/2 rounded-full bg-white shadow-inner" style={{ backgroundImage: "repeating-linear-gradient(90deg, transparent 0 28px, #dbe9f3 28px 36px)" }} />
              <svg className="absolute -top-6 left-[30%] h-10 w-10" viewBox="-30 -72 60 82" aria-hidden>
                <Pine x={0} y={0} s={0.9} />
              </svg>
              <svg className="absolute -top-6 left-[62%] h-10 w-10" viewBox="-30 -72 60 82" aria-hidden>
                <Pine x={0} y={0} s={0.9} />
              </svg>
              <motion.div
                className="absolute top-1/2 -translate-y-1/2"
                // 동물 무리의 실제 너비만큼 빼야 도착했을 때 오른쪽 끝을 넘지 않는다 (58px, 겹쳐서 1마리당 38px)
                animate={{ left: `calc(${t.progress * 100}% - ${t.progress * (58 + 38 * (Math.min(6, t.activeMembers.length) - 1 > 0 ? Math.min(6, t.activeMembers.length) - 1 : 0))}px)` }} transition={{ type: "spring", stiffness: 60, damping: 14 }}>
                <div className="flex -space-x-5">
                  {t.activeMembers.slice(0, 6).map((m) => (
                    <Animal key={m.id} id={m.avatar} size={58} mood={m.completed ? "happy" : "normal"} />
                  ))}
                </div>
              </motion.div>
            </div>
            <div className="relative w-28 shrink-0">
              <Cabin className="w-full" lit={t.total > 0 && t.done === t.total} />
              {winner === t.id && <Crown className="absolute -top-2 left-1/2 -translate-x-1/2 text-gold" size={40} fill="#e5b65a" />}
            </div>
          </div>
        ))}
      </div>
      <aside className="parchment w-72 shrink-0 rounded-3xl p-4">
        <h2 className="mb-3 flex items-center gap-2 text-3xl">
          <Lantern size={24} /> {finished ? "결과" : "현재 순위"}
        </h2>
        <ol className="space-y-2">
          {ranked.map((t) => (
            <li key={t.id} className={cx("flex items-center gap-2 rounded-2xl bg-white/60 p-2", winner === t.id && "ring-4 ring-gold")}>
              <span className="w-8 text-center font-display text-3xl">{t.rank}</span>
              <Animal id={t.avatar} size={40} />
              <span className="flex-1 truncate font-display text-xl">{t.name}</span>
              <span className="font-display text-xl">{t.total > 0 ? Math.round((t.done / t.total) * 100) : 0}%</span>
            </li>
          ))}
        </ol>
      </aside>
    </div>
  );
}

function IndividualBoard({ v }: { v: DisplayView }) {
  const showRank = v.room.showRanking !== "none";
  const finishers = v.players.filter((p) => p.completed).sort((a, b) => Date.parse(a.completed_at!) - Date.parse(b.completed_at!));
  const shown = v.room.showRanking === "top3" ? finishers.slice(0, 3) : finishers;
  const walking = v.players.filter((p) => !p.completed);
  return (
    <div className="flex flex-1 gap-4">
      <div className="parchment flex flex-1 flex-col rounded-3xl p-4">
        <h2 className="mb-2 text-3xl">눈길을 걷는 친구들 ({walking.length}명)</h2>
        <ul className="grid flex-1 content-start gap-x-3 gap-y-5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${walking.length > 20 ? 120 : 150}px, 1fr))` }}>
          {walking.map((p) => (
            <li key={p.id} className="flex flex-col items-center">
              <motion.div animate={{ y: [0, -5, 0] }} transition={{ repeat: Infinity, duration: 2 + (p.name.length % 3) * 0.3 }}>
                <Animal id={p.avatar} size={walking.length > 20 ? 88 : 112} />
              </motion.div>
              <span className="w-full truncate text-center font-display text-2xl">{p.name}</span>
              <span className="mt-1 flex gap-1.5" aria-label={`같은 카드 ${p.matching}장`}>
                {Array.from({ length: v.room.handSize ?? 2 }, (_, i) => (
                  <span key={i} className={cx("h-3.5 rounded-full", (v.room.handSize ?? 2) > 3 ? "w-5" : "w-9", i < p.matching ? "bg-leaf" : "bg-parchment-dark")} />
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <aside className="parchment flex w-80 shrink-0 flex-col items-center rounded-3xl p-4">
        <Cabin className="w-48" />
        <h2 className="text-3xl">산장 도착 {finishers.length}명</h2>
        {showRank && (
          <ol className="mt-2 w-full space-y-1">
            {shown.map((p, i) => (
              <motion.li key={p.id} initial={{ x: 30, opacity: 0 }} animate={{ x: 0, opacity: 1 }} className="flex items-center gap-2 rounded-2xl bg-white/60 px-2 py-1">
                <span className="w-8 text-center font-display text-2xl">{i + 1}</span>
                <Animal id={p.avatar} size={40} mood="happy" />
                <span className="truncate font-display text-xl">{p.name}</span>
              </motion.li>
            ))}
          </ol>
        )}
      </aside>
    </div>
  );
}
