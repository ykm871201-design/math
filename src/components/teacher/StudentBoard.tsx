"use client";

import { useState, type ReactNode } from "react";
import { Ban, Calculator, Check, Gift, Lightbulb, MessageCircle, Search, Shield, Swords, UserX, WifiOff, XCircle } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { Modal, cx } from "@/components/ui/kit";
import { formatAmount, measureOf, type Measure } from "@/lib/game/volume";

type THand = NonNullable<TeacherPlayer["state"]>["hand"][number];
const sameCard = (c: THand, target: number, unit: Measure) => c.value_ml === target && (c.format ? measureOf(c.format) : "volume") === unit;
import type { TeacherPlayer, TeacherView } from "@/lib/types";
import type { TAct } from "./Dashboard";

function phaseLabel(p: TeacherPlayer): { text: string; cls: string; icon: ReactNode } {
  const s = p.state;
  if (!s) return { text: "대기", cls: "bg-parchment-dark", icon: null };
  if (s.mission_completed) return { text: `완료 ${s.completion_seq ?? ""}등`, cls: "bg-leaf text-white", icon: <Check size={14} /> };
  if (s.reclaimed || s.phase === "away") return { text: "연결 끊김", cls: "bg-berry/80 text-white", icon: <WifiOff size={14} /> };
  if (!s.question_completed) return { text: "계산 중", cls: "bg-parchment-dark", icon: <Calculator size={14} /> };
  if (s.phase === "in_match") return { text: "대결 중", cls: "bg-gold", icon: <Swords size={14} /> };
  if (s.phase === "searching") return { text: "친구 찾는 중", cls: "bg-ice", icon: <Search size={14} /> };
  return { text: "모으는 중", cls: "bg-ice/60", icon: null };
}

export function StudentBoard({ v, act }: { v: TeacherView; act: TAct }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const handSize = v.round?.settings?.handSize ?? v.room.settings.handSize ?? 2;
  const groups: { key: string; title: string; avatar: string | undefined; color: string; players: typeof v.players }[] =
    v.room.mode === "team" && v.teams.length
      ? v.teams.map((t) => ({ key: t.id, title: t.name, avatar: t.avatar, color: t.color, players: v.players.filter((p) => p.team_id === t.id) }))
      : [{ key: "all", title: "학생", avatar: undefined, color: "#805438", players: v.players }];
  if (v.room.mode === "team" && v.teams.length) {
    const teamIds = new Set(v.teams.map((t) => t.id));
    const noTeam = v.players.filter((p) => p.team_id === null || !teamIds.has(p.team_id));
    if (noTeam.length) groups.push({ key: "no-team", title: "모둠 없음", avatar: undefined, color: "#805438", players: noTeam });
  }
  const open = v.players.find((p) => p.id === openId) ?? null;
  return (
    <section className="parchment rounded-3xl p-3">
      <h2 className="mb-2 text-xl">학생별 진행 상황 <span className="text-sm text-wood">(학생을 누르면 자세히 보고 도와줄 수 있어요)</span></h2>
      <div className="flex flex-col gap-3">
        {groups.map((g) => (
          <div key={g.key}>
            {v.room.mode === "team" && (
              <div className="mb-1 flex items-center gap-1 font-display" style={{ color: g.color }}>
                {g.avatar && <Animal id={g.avatar} size={24} />} {g.title}
              </div>
            )}
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {g.players.map((p) => {
                const ph = phaseLabel(p);
                const s = p.state;
                const match = s ? s.hand.filter((c) => sameCard(c, s.target_ml, s.target_unit ?? "volume")).length : 0;
                const size = s?.hand.length || handSize;
                return (
                  <li key={p.id}>
                    <button
                      onClick={() => setOpenId(p.id)}
                      className={cx("flex w-full items-center gap-2 rounded-2xl border-2 bg-white/70 p-2 text-left hover:bg-white", !p.online ? "border-berry/50 opacity-70" : "border-wood/20")}
                    >
                      <Animal id={p.avatar} size={42} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="truncate font-display text-lg">{p.name}</span>
                          {p.is_bot && <span className="chip bg-ice text-[10px]">가상</span>}
                          {!p.online && <WifiOff size={14} className="text-berry" aria-label="연결 끊김" />}
                        </div>
                        {s && (
                          <div className="flex flex-wrap gap-x-2 text-xs text-wood">
                            <span>오답 {s.wrong_attempts}</span>
                            <span>힌트 {s.hints_used}</span>
                            <span>
                              {s.wins}승 {s.losses}패
                            </span>
                            <span>같은 카드 {match}/{size}</span>
                          </div>
                        )}
                      </div>
                      <span className={cx("chip shrink-0", ph.cls)}>
                        {ph.icon}
                        {ph.text}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      {/* 다른 학생을 열면 적던 메시지 등 상태를 새로 시작한다 */}
      <PlayerModal key={open?.id ?? "none"} p={open} v={v} act={act} onClose={() => setOpenId(null)} />
    </section>
  );
}

function PlayerModal({ p, v, act, onClose }: { p: TeacherPlayer | null; v: TeacherView; act: TAct; onClose: () => void }) {
  const [msg, setMsg] = useState("");
  if (!p) return <Modal open={false}>{null}</Modal>;
  const s = p.state;
  const team = v.teams.find((t) => t.id === p.team_id);
  const playing = v.round?.status === "playing" || v.round?.status === "paused";
  return (
    <Modal
      open
      onClose={onClose}
      title={
        <span className="flex items-center gap-2">
          <Animal id={p.avatar} size={44} /> {p.name}
          {p.student_number != null && <span className="text-base text-wood">({p.student_number}번)</span>}
          {team && <span className="chip text-sm" style={{ borderColor: team.color }}>{team.name}</span>}
        </span>
      }
    >
      <div className="space-y-2 text-[15px]">
        <p>
          접속: {p.online ? "연결됨" : "연결 끊김"} · 마지막 신호 {new Date(p.last_seen_at).toLocaleTimeString("ko-KR")}
        </p>
        {s ? (
          <>
            <div className="rounded-2xl bg-white/70 p-2">
              <div>
                계산 카드: <b>{s.question}</b>
              </div>
              <div>
                정답: <b>{formatAmount(s.answer_ml, s.target_unit ?? "volume")}</b> ({formatAmount(s.answer_ml, s.target_unit ?? "volume", true)}) · {s.question_completed ? "맞힘" : "아직"} · 오답 {s.wrong_attempts}번 · 힌트 {s.hints_used}개
              </div>
            </div>
            <div className="rounded-2xl bg-white/70 p-2">
              <div className="mb-1">들고 있는 카드</div>
              <div className="flex flex-wrap gap-2">
                {s.hand.map((c) => (
                  <span key={c.id} className={cx("chip text-base", sameCard(c, s.target_ml, s.target_unit ?? "volume") ? "border-leaf-dark bg-leaf/20" : "bg-parchment")}>
                    {c.protected && <Shield size={14} />} {c.text}
                  </span>
                ))}
              </div>
              <div className="mt-1 text-wood">
                {s.wins}승 {s.losses}패 {s.draws}무 · 연속 패 {s.lose_streak} · 교환 {s.exchange_count}번 · 보급 상자 {s.supply_used}번
              </div>
            </div>
          </>
        ) : (
          <p className="text-wood">아직 게임에 참여하지 않았어요.</p>
        )}
        {playing && s && !s.mission_completed && (
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-gold btn-sm" onClick={() => void act("grant_hint", { p_player_id: p.id }, "힌트를 하나 더 열어 줬어요.")}>
              <Lightbulb size={16} /> 힌트 열어 주기
            </button>
            <button className="btn btn-blue btn-sm" onClick={() => void act("grant_supply", { p_player_id: p.id }, "보급 상자를 보냈어요.")}>
              <Gift size={16} /> 보급 상자 주기
            </button>
            {s.current_match_id && (
              <button className="btn btn-paper btn-sm" onClick={() => void act("cancel_player_match", { p_player_id: p.id }, "대결을 정리했어요.")}>
                <XCircle size={16} /> 대결 취소
              </button>
            )}
          </div>
        )}
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!msg.trim()) return;
            const r = await act("announce", { p_text: msg.trim(), p_player_id: p.id }, "메시지를 보냈어요.");
            if (r) setMsg("");
          }}
        >
          <input className="field min-w-0 flex-1" maxLength={80} placeholder="이 학생에게만 보낼 메시지" value={msg} onChange={(e) => setMsg(e.target.value)} />
          <button className="btn btn-gold btn-sm" type="submit">
            <MessageCircle size={16} /> 보내기
          </button>
        </form>
        <div className="flex flex-wrap gap-2 border-t border-gold pt-2">
          {v.room.dev_mode && p.is_bot && (
            <button className="btn btn-paper btn-sm" onClick={() => void act("dev_set_offline", { p_player_id: p.id, p_offline: !p.dev_offline }, p.dev_offline ? "다시 연결했어요." : "연결을 끊었어요.")}>
              <Ban size={16} /> {p.dev_offline ? "가상 연결 복구" : "가상 연결 끊기"}
            </button>
          )}
          <button
            className="btn btn-red btn-sm"
            onClick={async () => {
              if (!confirm(`${p.name} 학생을 게임방에서 내보낼까요? 카드는 회수돼요.`)) return;
              await act("kick_player", { p_player_id: p.id }, "내보냈어요.");
              onClose();
            }}
          >
            <UserX size={16} /> 내보내기
          </button>
        </div>
      </div>
    </Modal>
  );
}
