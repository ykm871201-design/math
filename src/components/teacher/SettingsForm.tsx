"use client";

import type { ReactNode } from "react";
import { Toggle, cx } from "@/components/ui/kit";
import { MAX_HAND_SIZE, MIN_HAND_SIZE } from "@/lib/game/deck";
import { DIFFICULTY_LABEL, MEASURE_SETTING_LABEL, type Difficulty, type MeasureSetting } from "@/lib/game/questions";
import { SETTING_LIMITS, type GameMode, type RoomSettings } from "@/lib/game/settings";

function Seg<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(([v, label]) => (
        <button
          key={String(v)}
          type="button"
          disabled={disabled}
          aria-pressed={value === v}
          onClick={() => onChange(v)}
          className={cx("btn btn-sm", value === v ? "btn-gold" : "btn-paper")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Num({ value, onChange, min, max, step = 1, suffix, disabled }: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number; suffix?: string; disabled?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <button type="button" className="btn btn-paper btn-sm w-10" disabled={disabled || value <= min} onClick={() => onChange(Math.max(min, value - step))} aria-label="줄이기">
        −
      </button>
      <span className="min-w-16 text-center font-display text-xl">
        {value}
        {suffix}
      </span>
      <button type="button" className="btn btn-paper btn-sm w-10" disabled={disabled || value >= max} onClick={() => onChange(Math.min(max, value + step))} aria-label="늘리기">
        +
      </button>
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 border-b border-gold/50 py-2 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <div className="font-display text-lg">{label}</div>
        {hint && <div className="text-sm text-wood">{hint}</div>}
      </div>
      <div>{children}</div>
    </div>
  );
}

/** 게임방 설정 폼 (만들기·수정 공용). locked=true면 진행 중이라 바꿀 수 없는 항목을 막는다. */
export function SettingsForm({
  mode,
  setMode,
  s,
  set,
  locked,
}: {
  mode: GameMode;
  setMode: (m: GameMode) => void;
  s: RoomSettings;
  set: (patch: Partial<RoomSettings>) => void;
  locked?: boolean;
}) {
  return (
    <div>
      <Row label="게임 방식">
        <Seg<GameMode> value={mode} onChange={setMode} disabled={locked} options={[["team", "모둠 대결"], ["individual", "개인 대결"]]} />
      </Row>
      <Row label="최대 인원" hint="실제 학생 수 (가상 학생은 세지 않음)">
        <Num value={s.maxPlayers} onChange={(v) => set({ maxPlayers: v })} min={SETTING_LIMITS.maxPlayers[0]} max={SETTING_LIMITS.maxPlayers[1]} suffix="명" />
      </Row>
      {mode === "team" && (
        <>
          <Row label="모둠 인원" hint="한 모둠의 최대 인원 (2~6명)">
            <Num value={s.teamSize} onChange={(v) => set({ teamSize: v })} min={2} max={6} suffix="명" disabled={locked} />
          </Row>
          <Row label="모둠 우승 기준" hint="모둠원 수가 다를 때는 비율 기준이 공정해요">
            <Seg value={s.teamWinRule} onChange={(v) => set({ teamWinRule: v })} options={[["all", "모두 먼저 완료"], ["ratio", "완료 비율"]]} />
          </Row>
        </>
      )}
      <Row label="게임 시간">
        <Num value={Math.round(s.timeLimitSec / 60)} onChange={(v) => set({ timeLimitSec: v * 60 })} min={2} max={30} suffix="분" disabled={locked} />
      </Row>
      <Row label="모을 카드 수" hint="같은 카드를 몇 장 모으면 미션 완료인지 (손패 수와 같아요)">
        <Seg<number>
          value={s.handSize}
          onChange={(v) => set({ handSize: v })}
          disabled={locked}
          options={Array.from({ length: MAX_HAND_SIZE - MIN_HAND_SIZE + 1 }, (_, i) => [MIN_HAND_SIZE + i, `${MIN_HAND_SIZE + i}장`])}
        />
      </Row>
      <Row label="문제 종류" hint="섞기: 학생마다 들이 또는 무게가 무작위로 정해져요">
        <Seg<MeasureSetting>
          value={s.measure}
          onChange={(v) => set({ measure: v })}
          disabled={locked}
          options={(["volume", "weight", "mixed"] as MeasureSetting[]).map((m) => [m, MEASURE_SETTING_LABEL[m]])}
        />
      </Row>
      <Row label="난이도" hint="쉬움: 받아올림 없음 · 보통: 받아올림·내림 · 어려움: 단위 섞임">
        <Seg<Difficulty>
          value={s.difficulty}
          onChange={(v) => set({ difficulty: v })}
          disabled={locked}
          options={(["easy", "normal", "hard", "mixed"] as Difficulty[]).map((d) => [d, DIFFICULTY_LABEL[d]])}
        />
      </Row>
      <Row label="작은 단위 크기" hint="문제·카드의 mL·g 부분을 몇 단위로 쓸지">
        <Seg value={s.step} onChange={(v) => set({ step: v })} disabled={locked} options={[[100, "100 단위 (예: 300 mL)"], [10, "10 단위 (예: 350 g)"]]} />
      </Row>
      <Row label="답 쓰는 방법">
        <Seg value={s.answerFormat} onChange={(v) => set({ answerFormat: v })} disabled={locked} options={[["lml", "□ L □ mL / □ kg □ g"], ["ml", "□ mL / □ g"]]} />
      </Row>
      <Row label="가위바위보 시간">
        <Num value={s.rpsSeconds} onChange={(v) => set({ rpsSeconds: v })} min={5} max={30} suffix="초" />
      </Row>
      <Row label="카드 교환 시간">
        <Num value={s.exchangeSeconds} onChange={(v) => set({ exchangeSeconds: v })} min={8} max={40} suffix="초" />
      </Row>
      <Row label="교환 문제" hint="가위바위보에서 이겨도 단위 바꾸기 문제를 맞혀야 상대 카드를 가져와요">
        <Seg<string> value={s.exchangeQuiz ? "on" : "off"} onChange={(v) => set({ exchangeQuiz: v === "on" })} options={[["on", "풀어야 가져가기"], ["off", "바로 가져가기"]]} />
      </Row>
      <Row label="순위 공개" hint="학생 화면에 보여 줄 순위 (교사 화면에는 모두 보여요)">
        <Seg value={s.showRanking} onChange={(v) => set({ showRanking: v })} options={[["all", "전체"], ["top3", "1~3등만"], ["none", "숨기기"]]} />
      </Row>
      <div className="grid gap-x-6 sm:grid-cols-2">
        <Toggle label="힌트" hint="두 번 틀리면 단계별 힌트" checked={s.hintsEnabled} onChange={(v) => set({ hintsEnabled: v })} />
        <Toggle label="카드 보호" hint="목표와 같은 카드 1장 보호" checked={s.protectEnabled} onChange={(v) => set({ protectEnabled: v })} />
        <Toggle label="보급 상자" hint="계속 지거나 오래 못 바꿀 때 도움" checked={s.supplyEnabled} onChange={(v) => set({ supplyEnabled: v })} />
        <Toggle label="컴퓨터 친구 채우기" hint="대결 상대가 없으면 컴퓨터가 상대" checked={s.computerFill} onChange={(v) => set({ computerFill: v })} />
        <Toggle label="1등 나오면 끝내기" hint="끄면 1등 뒤에도 계속" checked={s.endOnFirstWin} onChange={(v) => set({ endOnFirstWin: v })} />
        <Toggle label="모은 카드 수 보여 주기" hint="학생 화면에 2/5처럼 표시" checked={s.showMatchHints} onChange={(v) => set({ showMatchHints: v })} />
        <Toggle label="학생 기기 소리 잠금" hint="켜면 학생 기기에서 소리가 나지 않아요" checked={s.soundLocked} onChange={(v) => set({ soundLocked: v })} />
      </div>
      {s.supplyEnabled && (
        <Row label="보급 상자 사용 횟수" hint="학생 한 명당 최대 횟수">
          <Num value={s.supplyMaxUses} onChange={(v) => set({ supplyMaxUses: v })} min={0} max={10} suffix="번" />
        </Row>
      )}
    </div>
  );
}
