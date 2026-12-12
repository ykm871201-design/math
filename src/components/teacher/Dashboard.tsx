"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, BarChart3, Clock, KeyRound, Megaphone, MonitorPlay, Pause, Play, RotateCcw, Settings, Square, Users, Wifi, WifiOff } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { ErrorBox, FullscreenButton, Modal, Spinner, cx, toast } from "@/components/ui/kit";
import { loadAdminKeys } from "@/lib/adminKeys";
import { STORAGE_KEYS, storageGet, storageRemove } from "@/lib/storage";
import { buildStartPayload } from "@/lib/game/startPayload";
import { useCountdown, useDeadlineTick, useLiveView } from "@/lib/live";
import { GameError, rpc } from "@/lib/supabase/rpc";
import type { TeacherView } from "@/lib/types";
import type { GameMode, RoomSettings } from "@/lib/game/settings";
import { SettingsForm } from "./SettingsForm";
import { JoinPanel } from "./JoinPanel";
import { TeamBuilder } from "./TeamBuilder";
import { StudentBoard } from "./StudentBoard";
import { DevTools } from "./DevTools";
import { EventLog } from "./EventLog";

export type TAct = <T = unknown>(fn: string, args?: Record<string, unknown>, okText?: string) => Promise<T | null>;

const STATUS_TEXT: Record<string, string> = { lobby: "학생 모으는 중", playing: "게임 진행 중", paused: "잠깐 멈춤", finished: "게임 끝" };

export function Dashboard({ roomId }: { roomId: string }) {
  const live = useLiveView<TeacherView>({
    load: () => rpc<TeacherView>("get_teacher_view", { p_room_id: roomId }),
    topics: [`act:${roomId}`],
    pollMs: 5000,
    batchMs: 600,
  });
  const v = live.data;
  const { refresh } = live;

  const act: TAct = useCallback(
    async (fn, args = {}, okText) => {
      try {
        const r = await rpc(fn, { p_room_id: roomId, ...args });
        if (okText) toast(okText, "good");
        return r as never;
      } catch (e) {
        toast(e instanceof GameError ? e.friendly : "다시 시도해 주세요.", "bad");
        return null;
      } finally {
        refresh();
      }
    },
    [roomId, refresh],
  );

  // 방금 만든 게임방이면 관리 키를 한 번 보여 준다
  const [showKey, setShowKey] = useState(() => storageGet("session", STORAGE_KEYS.newRoom) === roomId);
  const [showSettings, setShowSettings] = useState(false);
  useEffect(() => {
    storageRemove("session", STORAGE_KEYS.newRoom);
  }, []);

  useDeadlineTick(roomId, v?.round?.status === "playing" ? v.round.ends_at : null, live.serverNow, refresh);

  // 학생 기기가 모두 잠들어도 조회와 별도로 정비한다.
  const playing = v?.round?.status === "playing";
  useEffect(() => {
    if (!playing) return;
    let busy = false;
    const id = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        await rpc("tick", { p_room_id: roomId });
      } catch {
        // 다음 주기나 학생 하트비트에서 복구한다.
      } finally {
        busy = false;
      }
    }, 5000);
    return () => clearInterval(id);
  }, [playing, roomId]);

  if (!v) {
    if (live.error)
      return (
        <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-4">
          <ErrorBox text={live.error.friendly} onRetry={refresh} />
          <Link className="btn btn-paper" href="/teacher">
            선생님 공간으로
          </Link>
        </div>
      );
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <Spinner label="게임방을 여는 중…" />
      </div>
    );
  }

  const connected = live.realtimeOk && !live.delayed;
  const status = v.room.status;
  const inGame = status === "playing" || status === "paused";

  return (
    <div className="min-h-dvh pb-10">
      <header className="wood flex flex-wrap items-center gap-2 rounded-b-3xl border-t-0 px-3 py-2">
        <Link href="/teacher" className="btn btn-paper btn-sm" aria-label="선생님 공간으로">
          <ArrowLeft size={18} />
        </Link>
        <div className="min-w-0">
          <h1 className="truncate font-display text-xl">{v.room.name}</h1>
          <div className="text-sm text-parchment/85">
            {v.room.mode === "team" ? "모둠 대결" : "개인 대결"} · {STATUS_TEXT[status]}
            {v.round ? ` · ${v.round.round_no}번째 게임` : ""}
          </div>
        </div>
        <div className="mx-2 rounded-xl border-2 border-wood-dark bg-parchment px-3 py-1 font-display text-2xl tracking-widest text-wood-dark" aria-label="참여 코드">
          {v.room.code}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span title={connected ? "실시간 연결됨" : "연결 확인 중"} className={connected ? "text-leaf" : "text-gold"}>
            {connected ? <Wifi size={20} /> : <WifiOff size={20} />}
          </span>
          <button className="btn btn-blue btn-sm" onClick={() => {
              const w = window.open(`/teacher/room/${roomId}/display`, "potion-display", "popup,width=1280,height=800");
              if (!w) toast("팝업이 막혔어요. 주소창 오른쪽의 팝업 허용을 누르거나, 결과 화면 주소 끝에 /display를 붙여 열어 주세요.", "bad");
            }}>
            <MonitorPlay size={18} /> 전자칠판 화면
          </button>
          <Link className="btn btn-paper btn-sm" href={`/teacher/room/${roomId}/results`}>
            <BarChart3 size={18} /> 결과
          </Link>
          <button className="btn btn-paper btn-sm" onClick={() => setShowSettings(true)}>
            <Settings size={18} /> 설정
          </button>
          <button className="btn btn-paper btn-sm" onClick={() => setShowKey(true)} aria-label="관리 키">
            <KeyRound size={18} />
          </button>
          <FullscreenButton />
        </div>
      </header>

      <main className="mx-auto flex max-w-[1500px] flex-col gap-3 p-3">
        {live.delayed && <p role="status" className="rounded-xl bg-gold p-2">교사 화면 갱신이 늦어지고 있어요. 자동으로 다시 확인합니다.</p>}
        <SyncDelays v={v} />
        {inGame || status === "finished" ? (
          <GameControls v={v} act={act} serverNow={live.serverNow} />
        ) : (
          <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
            <JoinPanel v={v} />
            <div className="flex flex-col gap-3">
              {v.room.mode === "team" ? <TeamBuilder v={v} act={act} /> : <IndividualList v={v} act={act} />}
              <StartBox v={v} act={act} />
            </div>
          </div>
        )}
        {(inGame || status === "finished") && <StudentBoard v={v} act={act} />}
        {v.room.dev_mode && <DevTools v={v} act={act} realtimeOk={live.realtimeOk} />}
        <EventLog v={v} />
      </main>

      <Modal open={showKey} onClose={() => setShowKey(false)} title="관리 키">
        <AdminKey roomId={roomId} code={v.room.code} />
      </Modal>
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} v={v} act={act} />}
    </div>
  );
}

const ISSUE = { SLOW: "느린 응답", NETWORK: "통신 오류", SERVER_TIMEOUT: "서버 시간 초과", REQUEST_TIMEOUT: "응답 시간 초과" };
const OPERATION: Record<string, string> = {
  get_student_view: "화면 조회", heartbeat: "접속 확인", request_match: "친구 찾기", submit_choice: "가위바위보",
  submit_answer: "정답 제출", exchange_cards: "카드 교환", answer_exchange_quiz: "교환 문제", claim_mission: "미션 완료",
};

function SyncDelays({ v }: { v: TeacherView }) {
  const samples = v.sync_delays;
  if (!samples) return null;
  const recent = samples.filter((s) => Date.parse(v.server_now) - Date.parse(s.at) <= 60_000);
  const affected = new Set(recent.map((s) => s.player_id)).size;
  return (
    <details className="parchment rounded-xl px-4 py-2 text-sm">
      <summary className="cursor-pointer font-display text-lg">학생 연결 기록 · 최근 1분 지연 {affected}명</summary>
      <p>이 방의 최근 지연 최대 60건입니다. 2초 이상 걸린 요청과 통신 오류를 학생별 약 30초에 한 번, 연결이 회복된 뒤 기록합니다.</p>
      <ul className="mt-2 max-h-48 overflow-y-auto">
        {samples.map((s) => (
          <li key={s.player_id + s.at} className="border-t border-wood/20 py-1">
            {new Date(s.at).toLocaleTimeString("ko-KR")} · {v.players.find((p) => p.id === s.player_id)?.name ?? "퇴장한 학생"}
            {" · "}{OPERATION[s.operation] ?? s.operation} · {ISSUE[s.issue]} ({(s.ms / 1000).toFixed(1)}초)
          </li>
        ))}
        {!samples.length && <li>아직 기록된 지연이 없습니다.</li>}
      </ul>
    </details>
  );
}

function AdminKey({ roomId, code }: { roomId: string; code: string }) {
  const k = loadAdminKeys()[roomId];
  // 교실 화면에 띄워 둔 채 열려도 학생에게 보이지 않도록 기본은 가린다
  const [reveal, setReveal] = useState(false);
  const copy = async () => {
    if (!k) return;
    try {
      await navigator.clipboard.writeText(k.key);
      toast("관리 키를 복사했어요.", "good");
    } catch {
      setReveal(true);
      toast("복사하지 못했어요. 키를 직접 적어 두세요.", "bad");
    }
  };
  return (
    <div>
      <p className="mb-2">다른 기기(예: 교실 컴퓨터 ↔ 태블릿)에서 이 게임방을 관리하려면 「선생님 공간 → 다른 기기에서 가져오기」에 아래 두 값을 넣어요.</p>
      <div className="rounded-2xl bg-white/70 p-3 font-display text-xl">
        참여 코드: {code}
        <br />
        관리 키:{" "}
        {!k ? (
          <span className="text-base text-wood">이 기기에는 저장되어 있지 않아요 (게임방을 만든 기기에서 확인하세요)</span>
        ) : reveal ? (
          <span className="select-all" data-testid="admin-key">
            {k.key}
          </span>
        ) : (
          <span className="tracking-widest text-wood">••••••••</span>
        )}
      </div>
      {k && (
        <div className="mt-2 flex flex-wrap gap-2">
          <button className="btn btn-paper btn-sm" onClick={() => setReveal((x) => !x)}>
            {reveal ? "관리 키 가리기" : "관리 키 보기"}
          </button>
          <button className="btn btn-paper btn-sm" onClick={() => void copy()}>
            관리 키 복사
          </button>
        </div>
      )}
      <p className="mt-2 text-sm text-berry-dark">관리 키는 학생에게 보여 주지 마세요. 참여 코드만으로는 게임방을 관리할 수 없어요.</p>
    </div>
  );
}

function SettingsModal({ onClose, v, act }: { onClose: () => void; v: TeacherView; act: TAct }) {
  const [name, setName] = useState(v.room.name);
  const [mode, setMode] = useState<GameMode>(v.room.mode);
  const [s, setS] = useState<RoomSettings>(v.room.settings);
  const locked = v.room.status === "playing" || v.room.status === "paused";
  return (
    <Modal open onClose={onClose} title="게임방 설정" wide>
      <label className="mb-1 block font-display text-lg" htmlFor="rn2">
        게임방 이름
      </label>
      <input id="rn2" className="field mb-2 w-full" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      {locked && <p className="mb-2 rounded-xl bg-gold/30 p-2 text-sm">게임 중에는 시간·난이도·답 형식·모둠 인원은 바꿀 수 없어요. 켜고 끄는 항목은 바로 적용돼요.</p>}
      <SettingsForm mode={mode} setMode={setMode} s={s} set={(p) => setS((x) => ({ ...x, ...p }))} locked={locked} />
      <button
        className="btn btn-gold mt-3 w-full"
        onClick={async () => {
          const r = await act("update_room", { p_name: name, p_mode: mode, p_settings: s }, "설정을 저장했어요.");
          if (r) onClose();
        }}
      >
        저장하기
      </button>
    </Modal>
  );
}

function IndividualList({ v, act }: { v: TeacherView; act: TAct }) {
  return (
    <section className="parchment rounded-3xl p-4">
      <h2 className="mb-2 flex items-center gap-2 text-xl">
        <Users /> 들어온 학생 {v.players.length}명
      </h2>
      <PlayerChips v={v} act={act} />
    </section>
  );
}

export function PlayerChips({ v, act }: { v: TeacherView; act: TAct }) {
  if (v.players.length === 0) return <p className="rounded-2xl bg-white/60 p-3 text-center text-wood">아직 들어온 학생이 없어요. 참여 코드나 QR 코드를 보여 주세요.</p>;
  return (
    <ul className="flex flex-wrap gap-2">
      {v.players.map((p) => (
        <li key={p.id} className={cx("flex items-center gap-1 rounded-full border-2 border-wood/40 bg-white/70 py-0.5 pl-1 pr-2", !p.online && "opacity-50")}>
          <AnimalMini id={p.avatar} />
          <span className="font-display">{p.name}</span>
          {p.is_bot && <span className="chip bg-ice text-xs">가상</span>}
          <button
            className="ml-1 rounded-full px-1 text-berry hover:bg-berry/10"
            aria-label={`${p.name} 내보내기`}
            onClick={() => confirm(`${p.name} 학생을 내보낼까요?`) && void act("kick_player", { p_player_id: p.id }, "내보냈어요.")}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

function AnimalMini({ id }: { id: string }) {
  return <Animal id={id} size={28} />;
}

function StartBox({ v, act }: { v: TeacherView; act: TAct }) {
  const [busy, setBusy] = useState(false);
  const n = v.players.length;
  const noTeam = v.room.mode === "team" && v.teams.length === 0;
  const canStart = n >= 2 || (n >= 1 && v.room.settings.computerFill);
  const start = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await startRound(v, act);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="parchment flex flex-wrap items-center gap-3 rounded-3xl p-4">
      <div className="flex-1">
        <h2 className="text-xl">게임 시작</h2>
        <p className="text-sm text-wood">
          학생 {n}명 · {Math.round(v.room.settings.timeLimitSec / 60)}분 · 시작하면 학생마다 계산 카드 1장과 물약 카드 {v.room.settings.handSize}장을 나눠 줘요.
          {noTeam && " 모둠 대결은 먼저 모둠을 만들어 주세요."}
        </p>
      </div>
      <button className="btn btn-green btn-lg" disabled={busy || !canStart || noTeam} onClick={start}>
        <Play /> 게임 시작!
      </button>
    </section>
  );
}

/** 카드 배부 엔진으로 덱을 만들어 서버에 보낸다. 그 사이 학생이 바뀌면 한 번 더 시도. */
export async function startRound(v: TeacherView, act: TAct, retried = false): Promise<boolean> {
  // 덱 만들기는 학생이 없거나 설정이 맞지 않으면 바로 오류를 던진다 (예: 모두 나간 뒤 「새 게임」)
  let payload: ReturnType<typeof buildStartPayload>;
  try {
    payload = buildStartPayload(v.players, v.room.settings);
  } catch (e) {
    toast(e instanceof Error && e.message ? e.message : "시작하지 못했어요.", "bad");
    return false;
  }
  try {
    await rpc("start_round", { p_room_id: v.room.id, p_payload: payload });
    toast("게임을 시작했어요!", "good");
    return true;
  } catch (e) {
    if (e instanceof GameError && e.code === "PLAYERS_CHANGED" && !retried) {
      try {
        const fresh = await rpc<TeacherView>("get_teacher_view", { p_room_id: v.room.id });
        return await startRound(fresh, act, true);
      } catch (e2) {
        toast(e2 instanceof GameError ? e2.friendly : "시작하지 못했어요.", "bad");
        return false;
      }
    }
    toast(e instanceof GameError ? e.friendly : "시작하지 못했어요.", "bad");
    return false;
  } finally {
    void act("tick");
  }
}

function GameControls({ v, act, serverNow }: { v: TeacherView; act: TAct; serverNow: () => number }) {
  const r = v.round!;
  const left = useCountdown(r.status !== "finished" ? r.ends_at : null, serverNow, r.status === "paused" ? r.paused_at : null);
  const mm = left != null ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "--:--";
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const stats = useMemo(() => {
    const ps = v.players.filter((p) => p.state);
    const done = ps.filter((p) => p.state!.mission_completed).length;
    const solved = ps.filter((p) => p.state!.question_completed).length;
    const wrong = ps.reduce((a, p) => a + p.state!.wrong_attempts, 0);
    const online = v.players.filter((p) => p.online).length;
    return { n: ps.length, done, solved, wrong, online, matches: v.matches.length };
  }, [v]);
  const finished = r.status === "finished";
  const reason: Record<string, string> = { time_up: "시간 종료", all_done: "모두 완료", first_win: "1등 결정", teacher: "선생님이 종료" };

  return (
    <section className="grid gap-3 lg:grid-cols-[auto_1fr]">
      <div className="parchment flex flex-col items-center justify-center rounded-3xl p-4">
        <div className="flex items-center gap-2 font-display text-5xl tabular-nums">
          <Clock size={36} className="text-wood" /> {finished ? "끝" : mm}
        </div>
        <div className="mt-1 text-wood">{finished ? reason[r.finish_reason ?? ""] ?? "게임 끝" : r.status === "paused" ? "멈춤 중 (모든 시간이 멈춰 있어요)" : "남은 시간"}</div>
        {!finished && (
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            {r.status === "playing" ? (
              <button className="btn btn-gold" onClick={() => void act("pause_round", {}, "멈췄어요.")}>
                <Pause /> 잠깐 멈춤
              </button>
            ) : (
              <button className="btn btn-green" onClick={() => void act("resume_round", {}, "다시 시작했어요.")}>
                <Play /> 다시 시작
              </button>
            )}
            <button className="btn btn-paper" onClick={() => void act("add_time", { p_seconds: 60 }, "1분 늘렸어요.")}>
              +1분
            </button>
            <button className="btn btn-paper" onClick={() => void act("add_time", { p_seconds: 180 }, "3분 늘렸어요.")}>
              +3분
            </button>
            <button className="btn btn-red" onClick={() => confirm("게임을 지금 끝낼까요?") && void act("end_round", {}, "게임을 끝냈어요.")}>
              <Square /> 끝내기
            </button>
          </div>
        )}
        {finished && (
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <button
              className="btn btn-green"
              disabled={busy}
              onClick={async () => {
                if (!confirm("같은 학생, 같은 모둠으로 새 게임을 시작할까요? 새 문제와 새 카드를 나눠 줘요.")) return;
                setBusy(true);
                try {
                  await startRound(v, act);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <RotateCcw /> 같은 학생으로 새 게임
            </button>
            <button className="btn btn-blue" onClick={() => void act("reset_to_lobby", {}, "대기실로 돌아왔어요. 모둠을 다시 짤 수 있어요.")}>
              <Users /> 모둠 다시 짜기 / 대기실
            </button>
            <Link className="btn btn-gold" href={`/teacher/room/${v.room.id}/results`}>
              <BarChart3 /> 결과 리포트
            </Link>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <Stat label="미션 완료" value={`${stats.done}/${stats.n}`} tone="leaf" />
          <Stat label="계산 정답" value={`${stats.solved}/${stats.n}`} />
          <Stat label="오답 합계" value={stats.wrong} />
          <Stat label="대결 중" value={`${stats.matches}판`} />
          <Stat label="접속 중" value={`${stats.online}/${v.players.length}`} />
          <Stat label="카드 수" value={v.card_stats ? `${v.card_stats.hand}장` : "-"} hint={v.card_stats ? `보급 ${v.card_stats.supply} · 상자 ${v.card_stats.offer} · 컴퓨터 ${v.card_stats.computer}` : undefined} />
        </div>
        {v.room.mode === "team" && <TeamProgress v={v} />}
        <form
          className="parchment flex flex-wrap items-center gap-2 rounded-3xl p-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!msg.trim()) return;
            const r2 = await act("announce", { p_text: msg.trim() }, "모든 학생에게 알렸어요.");
            if (r2) setMsg("");
          }}
        >
          <Megaphone className="text-wood" />
          <input className="field min-w-0 flex-1" maxLength={80} placeholder="모든 학생 화면에 보낼 안내 (예: 5분 남았어요!)" value={msg} onChange={(e) => setMsg(e.target.value)} />
          <button className="btn btn-gold btn-sm" type="submit">
            보내기
          </button>
          {v.room.announcement && (
            <button type="button" className="btn btn-paper btn-sm" onClick={() => void act("clear_announcement", {}, "안내를 내렸어요.")}>
              안내 내리기: “{v.room.announcement.slice(0, 16)}”
            </button>
          )}
        </form>
      </div>
    </section>
  );
}

function Stat({ label, value, tone, hint }: { label: string; value: string | number; tone?: "leaf"; hint?: string }) {
  return (
    <div className={cx("parchment rounded-2xl px-3 py-2 text-center", tone === "leaf" && "bg-[#eaf6ee]")} title={hint}>
      <div className="text-sm text-wood">{label}</div>
      <div className="font-display text-2xl">{value}</div>
      {hint && <div className="truncate text-xs text-wood">{hint}</div>}
    </div>
  );
}

function TeamProgress({ v }: { v: TeacherView }) {
  return (
    <div className="parchment grid gap-2 rounded-3xl p-3 sm:grid-cols-2 xl:grid-cols-3">
      {v.teams.map((t) => {
        const ms = v.players.filter((p) => p.team_id === t.id);
        const done = ms.filter((p) => p.state?.mission_completed).length;
        return (
          <div key={t.id} className="flex items-center gap-2">
            <Animal id={t.avatar} size={30} />
            <span className="w-24 truncate font-display">{t.name}</span>
            <div className="h-3 flex-1 overflow-hidden rounded-full bg-parchment-dark">
              <div className="h-full" style={{ width: `${(done / Math.max(1, ms.length)) * 100}%`, background: t.color }} />
            </div>
            <span className="text-sm">
              {done}/{ms.length}
            </span>
            {v.round?.winner_team_id === t.id && <span className="chip bg-gold text-xs">1등</span>}
          </div>
        );
      })}
    </div>
  );
}
