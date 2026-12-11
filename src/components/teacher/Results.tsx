"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Calculator, Download, Printer, Trophy } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { ErrorBox, Spinner, cx } from "@/components/ui/kit";
import { ERROR_TYPE_LABEL, classifyAnswer, type ErrorType } from "@/lib/game/errors";
import { rankIndividuals, rankTeams } from "@/lib/game/ranking";
import { DIFFICULTY_LABEL, MEASURE_SETTING_LABEL } from "@/lib/game/questions";
import { formatAmount, measureOf, type VolumeFormat } from "@/lib/game/volume";
import { GameError, rpc } from "@/lib/supabase/rpc";
import type { ResultsView, TeacherView } from "@/lib/types";
import { parseAmountText, toCsv } from "@/lib/csv";

const LEVEL: Record<string, string> = { easy: "쉬움", normal: "보통", hard: "어려움" };

export function Results({ roomId }: { roomId: string }) {
  const [rounds, setRounds] = useState<TeacherView["rounds"] | null>(null);
  const [roundId, setRoundId] = useState<string | null>(null);
  const [data, setData] = useState<ResultsView | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    rpc<TeacherView>("get_teacher_view", { p_room_id: roomId })
      .then((t) => {
        if (!alive) return;
        setRounds(t.rounds);
        setRoundId(t.rounds[0]?.id ?? null);
        if (!t.rounds.length) setErr("아직 진행한 게임이 없어요.");
      })
      .catch((e) => alive && setErr(e instanceof GameError ? e.friendly : "불러오지 못했어요."));
    return () => {
      alive = false;
    };
  }, [roomId]);

  useEffect(() => {
    if (!roundId) return;
    // 회차를 빠르게 바꿀 때 늦게 온 이전 회차 응답이 화면을 덮어쓰지 않게 한다
    let alive = true;
    rpc<ResultsView>("get_results", { p_room_id: roomId, p_round_id: roundId })
      .then((d) => {
        if (!alive) return;
        setData(d);
        setErr(null);
      })
      .catch((e) => alive && setErr(e instanceof GameError ? e.friendly : "불러오지 못했어요."));
    return () => {
      alive = false;
    };
  }, [roomId, roundId]);

  const rows = useMemo(() => {
    if (!data) return [];
    return data.players.map((p) => {
      const q = p.question;
      const wrong = p.attempts.filter((a) => !a.correct);
      const types = new Map<ErrorType, number>();
      for (const a of wrong) {
        const t = classifyAnswer({ kind: q.kind, a: q.a, b: q.b }, a.answer);
        types.set(t, (types.get(t) ?? 0) + 1);
      }
      const unit = p.state.target_unit ?? measureOf(q.a_format as VolumeFormat);
      const matching = p.final_cards.filter((c) => {
        const a = parseAmountText(c);
        return a != null && a.value === p.state.target_ml && a.measure === unit;
      }).length;
      const size = p.final_cards.length || data.room.settings.handSize || 2;
      const firstTry = p.attempts[0]?.correct ?? false;
      const fmt = (n: number) => formatAmount(n, unit);
      return { p, wrong, types, matching, size, firstTry, fmt };
    });
  }, [data]);

  const ranking = useMemo(() => {
    if (!data) return null;
    const rp = rows.map((r) => ({
      id: r.p.id,
      teamId: r.p.team_id,
      missionCompleted: r.p.state.mission_completed,
      completedAt: r.p.state.completed_at,
      matchingCards: r.matching,
      // 서버 승리 판정과 동일하게 퇴장·강퇴 및 연결 끊김(away/회수) 학생은 모둠 분모에서 제외
      active: r.p.status === "active" && r.p.state.phase !== "away" && !r.p.state.reclaimed,
    }));
    const settings = data.room.settings;
    return data.room.mode === "team" ? { teams: rankTeams(data.teams, rp, settings.teamWinRule, settings.handSize ?? 2), people: rankIndividuals(rp) } : { teams: null, people: rankIndividuals(rp) };
  }, [data, rows]);

  if (err && !data) return <div className="p-6"><ErrorBox text={err} /><Link href={`/teacher/room/${roomId}`} className="btn btn-paper mt-4">대시보드로</Link></div>;
  if (!data || !ranking) return <Spinner label="결과를 정리하는 중…" />;

  const n = rows.length;
  const solved = rows.filter((r) => r.p.state.question_completed).length;
  const firstTry = rows.filter((r) => r.firstTry).length;
  const done = rows.filter((r) => r.p.state.mission_completed).length;
  const typeTotals = new Map<ErrorType, number>();
  rows.forEach((r) => r.types.forEach((c, t) => typeTotals.set(t, (typeTotals.get(t) ?? 0) + c)));
  const teamName = (id: string | null) => data.teams.find((t) => t.id === id)?.name ?? "";
  const pname = (id: string) => data.players.find((p) => p.id === id);
  const s = data.room.settings;

  const mathCsv = () =>
    downloadCsv(`${data.room.name}_${data.round.round_no}회_수학학습결과.csv`, [
      ["번호", "이름", "모둠", "계산 문제", "난이도", "정답", "맞힘", "첫 시도에 맞힘", "제출 횟수", "오답 횟수", "오답 유형", "제출한 답(순서대로)", "힌트 사용", "보급 상자 문제 오답", "추가 미션(맞힘/도전)"],
      ...rows.map((r) => [
        r.p.student_number ?? "",
        r.p.name,
        teamName(r.p.team_id),
        r.p.question.text,
        LEVEL[r.p.question.level] ?? r.p.question.level,
        r.fmt(r.p.question.answer_ml),
        r.p.state.question_completed ? "O" : "X",
        r.firstTry ? "O" : "X",
        r.p.attempts.length,
        r.wrong.length,
        [...r.types].map(([t, c]) => `${ERROR_TYPE_LABEL[t]} ${c}`).join("; "),
        r.p.attempts.map((a) => r.fmt(a.answer)).join(" → "),
        r.p.state.hints_used,
        r.p.supply_questions.reduce((a, q) => a + q.wrong_answers, 0),
        `${r.p.state.extra_solved}/${r.p.state.extra_tried}`,
      ]),
    ]);
  const gameCsv = () =>
    downloadCsv(`${data.room.name}_${data.round.round_no}회_게임결과.csv`, [
      ["순위", "번호", "이름", "모둠", "미션 완료", "완료 순서", "완료 시각", "같은 카드", "마지막 카드", "이김", "짐", "비김", "교환 횟수", "보급 상자"],
      ...ranking.people.map((rp) => {
        const r = rows.find((x) => x.p.id === rp.id)!;
        return [
          rp.rank,
          r.p.student_number ?? "",
          r.p.name,
          teamName(r.p.team_id),
          r.p.state.mission_completed ? "O" : "X",
          r.p.state.completion_seq ?? "",
          r.p.state.completed_at ? new Date(r.p.state.completed_at).toLocaleTimeString("ko-KR") : "",
          `${r.matching}/${r.size}`,
          r.p.final_cards.join(" / "),
          r.p.state.wins,
          r.p.state.losses,
          r.p.state.draws,
          r.p.state.exchange_count,
          r.p.state.supply_used,
        ];
      }),
      ...(ranking.teams ? [[], ["모둠 순위", "모둠", "인원", "완료", "완료 비율"], ...ranking.teams.map((t) => [t.rank, t.name, t.members, t.completed, `${Math.round(t.completionRatio * 100)}%`])] : []),
    ]);

  return (
    <div className="mx-auto max-w-6xl p-4 print:p-0">
      {err && (
        <p className="mb-3 rounded-xl bg-berry/20 p-2 print:hidden" role="alert">
          {err} (이전에 불러온 결과를 보여 주고 있어요)
        </p>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/teacher/room/${roomId}`} className="btn btn-paper btn-sm">
          <ArrowLeft size={18} /> 대시보드
        </Link>
        <h1 className="wood wood-sign text-2xl">결과 리포트</h1>
        {rounds && rounds.length > 1 && (
          <select className="field py-1 text-base" value={roundId ?? ""} onChange={(e) => setRoundId(e.target.value)} aria-label="게임 회차">
            {rounds.map((r) => (
              <option key={r.id} value={r.id}>
                {r.no}번째 게임 ({new Date(r.started_at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })})
              </option>
            ))}
          </select>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <button className="btn btn-gold btn-sm" onClick={mathCsv}>
            <Download size={18} /> 수학 학습 결과 CSV
          </button>
          <button className="btn btn-blue btn-sm" onClick={gameCsv}>
            <Download size={18} /> 게임 결과 CSV
          </button>
          <button className="btn btn-paper btn-sm" onClick={() => window.print()}>
            <Printer size={18} /> 인쇄
          </button>
        </div>
      </div>

      <section className="parchment mb-3 rounded-3xl p-4">
        <h2 className="text-2xl">
          {data.room.name} · {data.round.round_no}번째 게임
        </h2>
        <p className="text-wood">
          {data.room.mode === "team" ? "모둠 대결" : "개인 대결"} · 난이도 {DIFFICULTY_LABEL[s.difficulty]} · {MEASURE_SETTING_LABEL[s.measure ?? "volume"]} · 같은 카드 {s.handSize ?? 2}장 모으기 ·{" "}
          {s.step} 단위 · 답 형식 {s.answerFormat === "lml" ? "큰 단위·작은 단위" : "작은 단위만"} · 교환 문제 {s.exchangeQuiz === false ? "끔" : "켬"} ·{" "}
          {new Date(data.round.started_at).toLocaleString("ko-KR")}
          {data.round.status !== "finished" && " · 아직 진행 중"}
        </p>
        {data.room.legacy && (
          <p className="mt-2 rounded-xl bg-gold/30 p-2 text-sm" data-testid="legacy-round">
            이 회차는 기록 보존 기능이 생기기 전에 진행되어 당시 모둠 정보가 남아 있지 않아요. 학생별 기록으로만 보여 드려요.
          </p>
        )}
      </section>

      <div className="grid gap-3 lg:grid-cols-2">
        <section className="parchment rounded-3xl p-4">
          <h2 className="mb-2 flex items-center gap-2 text-xl"><Calculator className="text-wood" /> 수학 학습 요약</h2>
          <div className="grid grid-cols-3 gap-2 text-center">
            <Box label="계산 카드 정답" value={`${solved}/${n}`} />
            <Box label="첫 시도에 정답" value={`${firstTry}/${n}`} />
            <Box label="오답 합계" value={rows.reduce((a, r) => a + r.wrong.length, 0)} />
          </div>
          <h3 className="mt-3 text-lg">자주 나온 오답 유형</h3>
          {typeTotals.size === 0 ? (
            <p className="text-wood">오답이 없었어요.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {[...typeTotals].sort((a, b) => b[1] - a[1]).map(([t, c]) => (
                <li key={t} className="flex items-center gap-2">
                  <span className="w-52">{ERROR_TYPE_LABEL[t]}</span>
                  <div className="h-3 flex-1 rounded-full bg-parchment-dark">
                    <div className="h-full rounded-full bg-berry/70" style={{ width: `${(c / Math.max(...typeTotals.values())) * 100}%` }} />
                  </div>
                  <span className="w-10 text-right">{c}번</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="parchment rounded-3xl p-4">
          <h2 className="mb-2 flex items-center gap-2 text-xl">
            <Trophy className="text-gold-dark" /> 게임 결과 (수학 성취와 별개)
          </h2>
          <p className="mb-2 text-sm text-wood">미션 완료 {done}/{n}명. 게임 순위는 가위바위보 운도 섞여 있으니 수학 실력 평가에는 왼쪽 결과를 보세요.</p>
          {ranking.teams ? (
            <ol className="space-y-1">
              {ranking.teams.map((t) => {
                const info = data.teams.find((x) => x.id === t.teamId);
                return (
                  <li key={t.teamId} className="flex items-center gap-2 rounded-xl bg-white/60 px-2 py-1">
                    <span className="w-6 font-display text-xl">{t.rank}</span>
                    {info && <Animal id={info.avatar} size={30} />}
                    <span className="flex-1 font-display">{t.name}</span>
                    <span>
                      {t.completed}/{t.members}명 ({Math.round(t.completionRatio * 100)}%)
                    </span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <ol className="grid gap-1 sm:grid-cols-2">
              {ranking.people.slice(0, 12).map((rp) => {
                const p = pname(rp.id)!;
                return (
                  <li key={rp.id} className="flex items-center gap-2 rounded-xl bg-white/60 px-2 py-1">
                    <span className="w-6 font-display text-lg">{rp.rank}</span>
                    <Animal id={p.avatar} size={26} />
                    <span className="flex-1 truncate">{p.name}</span>
                    <span className="text-sm">{rp.missionCompleted ? "완료" : `${rp.matchingCards}/${rows.find((x) => x.p.id === rp.id)?.size ?? s.handSize ?? 2}`}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>

      <section className="parchment mt-3 overflow-x-auto rounded-3xl p-4">
        <h2 className="mb-2 text-xl">학생별 자세히</h2>
        <table className="w-full min-w-[900px] border-collapse text-sm">
          <thead>
            <tr className="border-b-2 border-wood text-left">
              <th className="p-1">번호</th>
              <th className="p-1">이름</th>
              {data.room.mode === "team" && <th className="p-1">모둠</th>}
              <th className="p-1">계산 문제</th>
              <th className="p-1">정답</th>
              <th className="p-1">결과</th>
              <th className="p-1">제출한 답</th>
              <th className="p-1">오답 유형</th>
              <th className="p-1">힌트</th>
              <th className="p-1">미션</th>
              <th className="p-1">승/패</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.p.id} className={cx("border-b border-gold/50 align-top", r.p.status !== "active" && "opacity-60")}>
                <td className="p-1">{r.p.student_number ?? ""}</td>
                <td className="p-1 font-bold">
                  {r.p.name}
                  {r.p.is_bot && " (가상)"}
                </td>
                {data.room.mode === "team" && <td className="p-1">{teamName(r.p.team_id)}</td>}
                <td className="p-1">{r.p.question.text}</td>
                <td className="p-1">{r.fmt(r.p.question.answer_ml)}</td>
                <td className="p-1">{r.p.state.question_completed ? (r.firstTry ? "한 번에 정답" : `정답 (${r.wrong.length}번 오답 후)`) : "미해결"}</td>
                <td className="p-1">{r.p.attempts.map((a) => r.fmt(a.answer)).join(" → ") || "-"}</td>
                <td className="p-1">{[...r.types].map(([t, c]) => `${ERROR_TYPE_LABEL[t]}×${c}`).join(", ") || "-"}</td>
                <td className="p-1">{r.p.state.hints_used}</td>
                <td className="p-1">{r.p.state.mission_completed ? `완료 (${r.p.state.completion_seq}번째)` : `${r.matching}/${r.size}`}</td>
                <td className="p-1">
                  {r.p.state.wins}/{r.p.state.losses}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function Box({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-2xl bg-white/60 py-2">
      <div className="text-sm text-wood">{label}</div>
      <div className="font-display text-2xl">{value}</div>
    </div>
  );
}

function downloadCsv(name: string, rows: (string | number)[][]) {
  const blob = new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name.replace(/[\\/:*?"<>|]/g, "_");
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
