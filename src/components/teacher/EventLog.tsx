"use client";

import type { TeacherView } from "@/lib/types";

const LABEL: Record<string, string> = {
  joined: "참여",
  device_takeover: "다른 기기로 다시 접속",
  left: "나감",
  kicked: "내보냄",
  round_started: "게임 시작",
  round_finished: "게임 끝",
  paused: "멈춤",
  resumed: "다시 시작",
  time_added: "시간 추가",
  computer_match: "컴퓨터 친구와 대결",
  match_cancelled: "대결 취소",
  exchange: "카드 교환",
  exchange_quiz_solved: "교환 문제 정답",
  exchange_quiz_wrong: "교환 문제 오답",
  supply_used: "보급 상자 사용",
  supply_granted: "보급 상자 줌",
  mission_complete: "미션 완료",
  team_win: "모둠 1등",
  first_finisher: "첫 완료",
  cheer: "응원",
  cards_reclaimed: "연결 끊김(카드 회수)",
  returned: "돌아옴(카드 복구)",
};

export function EventLog({ v }: { v: TeacherView }) {
  if (v.events.length === 0) return null;
  const name = (e: TeacherView["events"][number]) => e.player_name ?? (e.player_id ? v.players.find((p) => p.id === e.player_id)?.name ?? "학생" : "");
  return (
    <details className="parchment rounded-3xl p-3">
      <summary className="cursor-pointer font-display text-lg">최근 기록 ({v.events.length})</summary>
      <ul className="mt-2 max-h-64 space-y-0.5 overflow-y-auto text-sm scroll-thin">
        {v.events.map((e) => (
          <li key={e.id} className="flex gap-2">
            <span className="w-20 shrink-0 text-wood">{new Date(e.at).toLocaleTimeString("ko-KR")}</span>
            <span className="font-bold">{LABEL[e.type] ?? e.type}</span>
            <span>{name(e)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
