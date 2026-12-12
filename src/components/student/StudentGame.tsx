"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Clock, Megaphone, PauseCircle, Wifi, WifiOff } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { FullscreenButton, Modal, SoundButton, Spinner, ErrorBox, cx, toast } from "@/components/ui/kit";
import { Sparkles } from "@/components/game/Battle";
import { useCountdown, useDeadlineTick, useLiveView } from "@/lib/live";
import { play, setSoundLocked } from "@/lib/sound";
import { GameError, rpc } from "@/lib/supabase/rpc";
import { studentSync } from "@/lib/supabase/studentSync";
import type { StudentView } from "@/lib/types";
import { MissionPanel } from "./MissionPanel";
import { CenterStage } from "./CenterStage";
import { SidePanel } from "./SidePanel";
import { Lobby } from "./Lobby";
import { RoundOver } from "./RoundOver";

export type Act = <T = unknown>(fn: string, args?: Record<string, unknown>, opts?: { quiet?: boolean }) => Promise<T | null>;

export function StudentGame({ roomId, onLeft }: { roomId: string; onLeft: (why: string) => void }) {
  const sync = useMemo(() => studentSync(roomId), [roomId]);
  const live = useLiveView<StudentView>({
    load: () => rpc<StudentView>("get_student_view", { p_room_id: roomId }, sync.record),
    topics: (d) => [`room:${roomId}`, ...(d?.me.id ? [`player:${d.me.id}` as const] : [])],
    pollMs: 6000,
    heartbeat: sync.heartbeat,
  });
  const v = live.data;

  useEffect(() => {
    const code = live.error?.code;
    if (code === "KICKED" || code === "NOT_IN_ROOM") onLeft(code);
  }, [live.error, onLeft]);

  useEffect(() => {
    setSoundLocked(!!v?.room.settings.soundLocked);
  }, [v?.room.settings.soundLocked]);
  // 게임 화면을 떠나면 교사 소리 잠금을 풀어 연습·설정 화면에 남지 않게 한다.
  useEffect(() => () => setSoundLocked(false), []);

  const { refresh } = live;
  const act: Act = useCallback(
    async (fn, args = {}, opts) => {
      try {
        const r = await rpc(fn, { p_room_id: roomId, ...args }, sync.record);
        return r as never;
      } catch (e) {
        if (!opts?.quiet) {
          toast(e instanceof GameError ? e.friendly : "다시 시도해 주세요.", "bad");
          play("wrong");
        }
        return null;
      } finally {
        refresh();
      }
    },
    [roomId, refresh, sync],
  );

  useSoundCues(v);

  // 라운드 마감 시각에 서버 정비 요청
  const roundDeadline = v?.round?.status === "playing" ? v.round.ends_at : null;
  useDeadlineTick(roomId, roundDeadline, live.serverNow, refresh);

  if (!v) {
    if (live.error && live.error.code !== "KICKED" && live.error.code !== "NOT_IN_ROOM")
      return (
        <div className="flex min-h-dvh items-center justify-center p-4">
          <ErrorBox text={live.error.friendly} onRetry={refresh} />
        </div>
      );
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner label="산장에 들어가는 중…" />
      </div>
    );
  }

  const round = v.round;
  const inLobby = !round || v.room.status === "lobby";
  const finished = round && (round.status === "finished" || v.room.status === "finished");

  return (
    <div className="flex min-h-dvh flex-col">
      <TopBar v={v} serverNow={live.serverNow} realtimeOk={live.realtimeOk && !live.delayed} />
      {live.delayed && (
        <div role="status" className="bg-gold px-3 py-1 text-center font-display text-wood-dark">
          응답이 늦어지고 있어요. 자동으로 다시 확인하고 있어요.
        </div>
      )}
      {v.room.announcement && (
        <div className="mx-3 mt-2 flex items-center gap-2 rounded-2xl border-[3px] border-gold-dark bg-gold px-4 py-2 font-display text-lg text-wood-dark shadow" role="status">
          <Megaphone className="shrink-0" /> {v.room.announcement}
        </div>
      )}
      {inLobby ? (
        <Lobby v={v} />
      ) : finished ? (
        <RoundOver v={v} />
      ) : !v.state ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner label="카드를 받는 중…" />
        </div>
      ) : (
        <main className="grid flex-1 grid-cols-1 gap-3 p-3 md:grid-cols-[minmax(270px,300px)_1fr] tab:grid-cols-[300px_1fr_220px]">
          <MissionPanel v={v} act={act} />
          <CenterStage v={v} act={act} serverNow={live.serverNow} refresh={refresh} />
          <div className="md:col-span-2 tab:col-span-1">
            <SidePanel v={v} />
          </div>
        </main>
      )}

      <AnimatePresence>
        {round?.status === "paused" && (
          <motion.div
            className="fixed inset-0 z-[55] flex items-center justify-center bg-night-dark/70 p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <div className="parchment flex flex-col items-center rounded-3xl p-6 text-center">
              <PauseCircle size={56} className="text-wood" />
              <h2 className="mt-2 text-3xl">잠깐 멈춤!</h2>
              <p className="mt-1 text-lg">선생님 이야기를 들어요. 시간도 함께 멈춰 있어요.</p>
              <Animal id={v.me.avatar} size={110} className="mt-2" />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Modal open={!!v.me.teacher_message} title="선생님의 메시지">
        <p className="mb-4 font-display text-2xl">{v.me.teacher_message}</p>
        <button className="btn btn-gold w-full" onClick={() => void act("dismiss_message")}>
          확인했어요
        </button>
      </Modal>
      <Sparkles show={!!v.state?.mission_completed && justCompleted(v)} />
    </div>
  );
}

function justCompleted(v: StudentView) {
  const at = v.state?.completed_at;
  return !!at && Date.parse(v.server_now) - Date.parse(at) < 6000;
}

function TopBar({ v, serverNow, realtimeOk }: { v: StudentView; serverNow: () => number; realtimeOk: boolean }) {
  const r = v.round;
  const left = useCountdown(r && r.status !== "finished" ? r.ends_at : null, serverNow, r?.status === "paused" ? r.paused_at : null);
  const mm = left != null ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : null;
  return (
    <header className="wood flex flex-wrap items-center gap-2 rounded-b-3xl border-t-0 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <Animal id={v.me.avatar} size={44} />
        <div className="min-w-0">
          <div className="truncate font-display text-lg leading-tight">{v.me.name}</div>
          {v.team && (
            <div className="flex items-center gap-1 text-sm text-parchment/90">
              <span className="inline-block h-3 w-3 rounded-full border border-parchment" style={{ background: v.team.color }} />
              {v.team.name}
            </div>
          )}
        </div>
      </div>
      <div className="mx-auto truncate px-2 text-center font-display text-lg text-gold">
        {v.room.name}
        {r && <span className="ml-2 text-parchment/80">{r.no}번째 게임</span>}
      </div>
      <div className="flex items-center gap-2">
        {mm && (
          <div
            className={cx(
              "flex items-center gap-1 rounded-xl border-2 border-wood-dark px-3 py-1 font-display text-xl",
              left! <= 60 ? "bg-berry text-white" : "bg-parchment text-wood-dark",
            )}
            aria-label={`남은 시간 ${mm}`}
          >
            <Clock size={18} /> {mm}
          </div>
        )}
        <span title={realtimeOk ? "실시간 연결됨" : "연결 확인 중"} className={realtimeOk ? "text-leaf" : "text-gold"}>
          {realtimeOk ? <Wifi size={20} /> : <WifiOff size={20} />}
        </span>
        <SoundButton locked={v.room.settings.soundLocked} />
        <FullscreenButton />
      </div>
    </header>
  );
}

/** 화면 변화에 맞춰 효과음 */
function useSoundCues(v: StudentView | null) {
  const prev = useRef<StudentView | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = v;
    if (!p || !v) return;
    if (!p.match && v.match && v.match.status === "choosing") play("found");
    const pr = p.match?.last_reveal?.at;
    const nr = v.match?.last_reveal;
    if (nr && nr.at !== pr) play(nr.outcome === "draw" ? "draw" : v.match?.i_won ? "win" : "lose");
    if (v.state?.last_exchange && v.state.last_exchange.id !== p.state?.last_exchange?.id) play("swap");
    if (v.state?.mission_completed && !p.state?.mission_completed) play("complete");
    if (v.round?.status === "paused" && p.round?.status !== "paused") play("pause");
    if (v.round?.status === "finished" && p.round?.status !== "finished") play("fanfare");
    if (v.round && !p.round) play("fanfare");
    if ((v.cheers[0]?.id ?? 0) > (p.cheers[0]?.id ?? 0)) play("cheer");
  }, [v]);
}
