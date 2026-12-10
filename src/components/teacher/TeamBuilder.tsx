"use client";

import { useState } from "react";
import { Hand, ListOrdered, Plus, Shuffle, Trash2, Users } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { cx } from "@/components/ui/kit";
import { secureRng } from "@/lib/game/random";
import { MAX_TEAMS, TEAM_PRESETS, assignTeams, balancedTeamSizes } from "@/lib/game/teams";
import type { TeacherPlayer, TeacherView } from "@/lib/types";
import type { TAct } from "./Dashboard";

interface TeamDraft {
  name: string;
  avatar: string;
  color: string;
  player_ids: string[];
}

function preset(i: number) {
  const p = TEAM_PRESETS[i % TEAM_PRESETS.length];
  return { name: i < TEAM_PRESETS.length ? p.name : `${p.name} ${Math.floor(i / TEAM_PRESETS.length) + 1}`, avatar: p.avatar, color: p.color };
}

/** 모둠 편성: 무작위 / 들어온 순서 / 직접(끌어 놓기 또는 눌러서 옮기기) */
export function TeamBuilder({ v, act }: { v: TeacherView; act: TAct }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const size = v.room.settings.teamSize;
  const n = v.players.length;
  const sizes = balancedTeamSizes(n, size);

  const current = (): TeamDraft[] =>
    v.teams.map((t) => ({ name: t.name, avatar: t.avatar, color: t.color, player_ids: v.players.filter((p) => p.team_id === t.id).map((p) => p.id) }));

  const auto = async (method: "random" | "join_order") => {
    if (n === 0) return;
    const groups = assignTeams(v.players, size, method, secureRng);
    const drafts: TeamDraft[] = groups.map((g, i) => ({ ...preset(i), player_ids: g.map((p: TeacherPlayer) => p.id) }));
    await act("set_teams", { p_teams: drafts }, `${drafts.length}개 모둠을 만들었어요.`);
  };

  const emptyTeams = async (count: number) => {
    const drafts: TeamDraft[] = Array.from({ length: count }, (_, i) => ({ ...preset(i), player_ids: [] }));
    await act("set_teams", { p_teams: drafts }, "빈 모둠을 만들었어요. 학생을 옮겨 주세요.");
  };

  const move = async (pid: string, teamId: string | null) => {
    setSelected(null);
    await act("move_player", { p_player_id: pid, p_team_id: teamId });
  };

  const addTeam = async () => {
    const d = current();
    if (d.length >= MAX_TEAMS) return;
    d.push({ ...preset(d.length), player_ids: [] });
    await act("set_teams", { p_teams: d });
  };
  const removeEmpty = async () => {
    const d = current().filter((t) => t.player_ids.length > 0);
    await act("set_teams", { p_teams: d });
  };

  const unassigned = v.players.filter((p) => !p.team_id || !v.teams.some((t) => t.id === p.team_id));
  const columns: { id: string | null; name: string; avatar?: string; color?: string; players: TeacherPlayer[] }[] = [
    ...v.teams.map((t) => ({ id: t.id, name: t.name, avatar: t.avatar, color: t.color, players: v.players.filter((p) => p.team_id === t.id) })),
    { id: null, name: "모둠 없음", players: unassigned },
  ];

  return (
    <section className="parchment rounded-3xl p-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="flex items-center gap-2 text-xl">
          <Users /> 학생 {n}명 · 모둠 편성
        </h2>
        {n > 0 && <span className="text-sm text-wood">
          {size}명씩 → {sizes.length}개 모둠 ({sizes.join(", ")}명)
        </span>}
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <button className="btn btn-gold btn-sm" disabled={n === 0} onClick={() => void auto("random")}>
          <Shuffle size={18} /> 무작위로 나누기
        </button>
        <button className="btn btn-paper btn-sm" disabled={n === 0} onClick={() => void auto("join_order")}>
          <ListOrdered size={18} /> 들어온 순서대로
        </button>
        <button className="btn btn-paper btn-sm" disabled={n === 0} onClick={() => void emptyTeams(Math.max(1, sizes.length))}>
          <Hand size={18} /> 직접 나누기 (빈 모둠)
        </button>
        {v.teams.length > 0 && (
          <>
            <button className="btn btn-paper btn-sm" disabled={v.teams.length >= MAX_TEAMS} onClick={() => void addTeam()}>
              <Plus size={18} /> 모둠 추가
            </button>
            <button className="btn btn-paper btn-sm" onClick={() => void removeEmpty()}>
              <Trash2 size={18} /> 빈 모둠 지우기
            </button>
          </>
        )}
      </div>
      {v.teams.length > 0 && (
        <p className="mb-2 text-sm text-wood">
          학생을 끌어서 다른 모둠에 놓거나, 학생을 누른 뒤 옮길 모둠의 「여기로」를 누르세요.
          {selected && <b className="ml-1 text-berry-dark">옮길 학생을 골랐어요!</b>}
        </p>
      )}
      {n === 0 ? (
        <p className="rounded-2xl bg-white/60 p-3 text-center text-wood">아직 들어온 학생이 없어요.</p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {columns
            .filter((c) => c.id !== null || c.players.length > 0 || v.teams.length === 0)
            .map((c) => (
              <div
                key={c.id ?? "none"}
                className={cx("rounded-2xl border-[3px] bg-white/60 p-2 transition-colors", dragId && "border-dashed")}
                style={{ borderColor: c.color ?? "#c9b08a" }}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const pid = e.dataTransfer.getData("text/plain") || dragId;
                  setDragId(null);
                  if (pid) void move(pid, c.id);
                }}
              >
                <div className="mb-1 flex items-center gap-1">
                  {c.avatar && <Animal id={c.avatar} size={28} />}
                  <span className="flex-1 font-display">
                    {c.name} <span className="text-sm text-wood">({c.players.length})</span>
                  </span>
                  {selected && (
                    <button className="btn btn-green btn-sm" onClick={() => void move(selected, c.id)}>
                      여기로
                    </button>
                  )}
                </div>
                <ul className="flex min-h-10 flex-wrap gap-1">
                  {c.players.map((p) => (
                    <li key={p.id}>
                      <button
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/plain", p.id);
                          setDragId(p.id);
                        }}
                        onDragEnd={() => setDragId(null)}
                        onClick={() => setSelected(selected === p.id ? null : p.id)}
                        className={cx(
                          "flex cursor-grab items-center gap-1 rounded-full border-2 bg-white py-0.5 pl-0.5 pr-2 active:cursor-grabbing",
                          selected === p.id ? "border-berry ring-2 ring-berry" : "border-wood/30",
                          !p.online && "opacity-50",
                        )}
                        aria-pressed={selected === p.id}
                      >
                        <Animal id={p.avatar} size={26} />
                        <span className="text-sm font-bold">{p.name}</span>
                        {p.is_bot && <span className="text-[10px] text-wood">가상</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      )}
    </section>
  );
}
