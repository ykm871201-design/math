import { describe, expect, it } from "vitest";
import { LiveSync } from "@/lib/liveSync";
import { secondsLeft } from "@/lib/live";
import { supplyButtonState } from "@/lib/game/supply";
import { rankTeams } from "@/lib/game/ranking";
import { classifyAnswer } from "@/lib/game/errors";
import { hintsFor } from "@/lib/game/hints";
import { parseLmlAnswer, parseMlAnswer } from "@/lib/game/volume";
import { toCsv } from "@/lib/csv";
import { errorCode, GameError, unwrapOk } from "@/lib/supabase/errors";
import { restorableRooms, sanitizeAdminKeys } from "@/lib/adminKeys";

const STALE = 15_000;

describe("실시간 동기화 (LiveSync, 리뷰 3차)", () => {
  it("처음에는 한 번 불러와야 한다", () => {
    const s = new LiveSync();
    expect(s.needsRefresh(1000, true, STALE)).toBe(true);
    s.loadOk(s.beginLoad(), 1000);
    expect(s.needsRefresh(1001, true, STALE)).toBe(false);
  });

  it("보급 대기 시간 경과: 실시간 연결이 정상이고 버전이 그대로여도 일정 시간이 지나면 다시 불러온다", () => {
    const s = new LiveSync();
    s.heartbeat({ room_version: 3, player_version: 7 });
    s.loadOk(s.beginLoad(), 0);
    // 서버 시간에 따라 바뀌는 값(보급 상자 자격 등)은 버전 신호 없이 바뀐다
    s.heartbeat({ room_version: 3, player_version: 7 });
    expect(s.needsRefresh(5_000, true, STALE)).toBe(false);
    expect(s.needsRefresh(14_999, true, STALE)).toBe(false);
    expect(s.needsRefresh(15_000, true, STALE)).toBe(true);
    s.loadOk(s.beginLoad(), 15_000);
    expect(s.needsRefresh(16_000, true, STALE)).toBe(false);
  });

  it("신호 수신 직후 조회가 실패해도 다음 심장 박동 때 다시 불러오고, 성공하면 멈춘다", () => {
    const s = new LiveSync();
    s.loadOk(s.beginLoad(), 0);
    s.signal("player", 5); // 실시간 신호 도착
    const snap = s.beginLoad();
    s.loadFailed(); // 네트워크 오류로 조회 실패
    // 받은 버전(5)은 적용되지 않았으므로 다음 확인에서 다시 불러와야 한다
    s.heartbeat({ room_version: null, player_version: 5 });
    expect(s.needsRefresh(1_000, true, STALE)).toBe(true);
    // 실패 표시만으로도 다시 불러온다 (버전이 같아져도)
    expect(s.applied.player).toBeLessThan(5);
    s.loadOk(s.beginLoad(), 2_000);
    expect(s.applied.player).toBe(5);
    expect(s.needsRefresh(3_000, true, STALE)).toBe(false);
    expect(snap.player).toBe(5);
  });

  it("조회 중에 더 새 신호가 오면, 조회가 끝나도 그 신호는 아직 적용되지 않은 것으로 본다", () => {
    const s = new LiveSync();
    s.signal("room", 1);
    const snap = s.beginLoad();
    s.signal("room", 2); // 조회하는 동안 도착
    s.loadOk(snap, 100);
    expect(s.applied.room).toBe(1);
    expect(s.needsRefresh(200, true, STALE)).toBe(true);
  });

  it("실시간 연결이 끊기면 항상 다시 불러오고, 주제가 바뀌면 버전을 초기화한다", () => {
    const s = new LiveSync();
    s.signal("room", 9);
    s.loadOk(s.beginLoad(), 0);
    expect(s.needsRefresh(10, false, STALE)).toBe(true);
    s.reset();
    expect(s.received).toEqual({ room: -1, player: -1 });
    expect(s.applied).toEqual({ room: -1, player: -1 });
    s.signal("room", Number.NaN);
    expect(s.received.room).toBe(-1);
  });

  it("남은 초: 0에서 멈추고, 잘못된 시각이면 null", () => {
    expect(secondsLeft("2026-01-01T00:00:10Z", Date.parse("2026-01-01T00:00:00Z"), null)).toBe(10);
    expect(secondsLeft("2026-01-01T00:00:10Z", Date.parse("2026-01-01T00:01:00Z"), null)).toBe(0);
    expect(secondsLeft("이상한 값", 0, null)).toBeNull();
    expect(secondsLeft(null, 0, null)).toBeNull();
    // 일시정지 중에는 멈춘 시각 기준
    expect(secondsLeft("2026-01-01T00:00:10Z", Date.parse("2026-01-01T00:05:00Z"), "2026-01-01T00:00:04Z")).toBe(6);
  });
});

describe("보급 상자 버튼 (리뷰 3차)", () => {
  it("일반 보급이 꺼져 있어도 서버가 열 수 있다고 하면 버튼을 보여 준다 — 상대가 없는 마지막 학생", () => {
    const st = supplyButtonState({ supplyEnabled: false }, { eligible: true, remaining: 0 });
    expect(st).toEqual({ show: true, enabled: true, showWaitHint: false });
  });
  it("선생님이 보낸 보급권도 마찬가지", () => {
    expect(supplyButtonState({ supplyEnabled: false }, { eligible: true, remaining: 1 }).enabled).toBe(true);
  });
  it("일반 보급이 꺼져 있고 열 수도 없으면 숨긴다", () => {
    expect(supplyButtonState({ supplyEnabled: false }, { eligible: false, remaining: 2 })).toEqual({ show: false, enabled: false, showWaitHint: false });
  });
  it("일반 보급이 켜져 있으면 잠긴 버튼과 안내를 보여 준다", () => {
    expect(supplyButtonState({ supplyEnabled: true }, { eligible: false, remaining: 2 })).toEqual({ show: true, enabled: false, showWaitHint: true });
    expect(supplyButtonState({ supplyEnabled: true }, { eligible: false, remaining: 0 }).showWaitHint).toBe(false);
    expect(supplyButtonState({ supplyEnabled: true }, null)).toEqual({ show: true, enabled: false, showWaitHint: false });
  });
});

describe("모둠 순위: 손패 장수 반영 (리뷰 3차)", () => {
  const teams = [
    { id: "a", name: "가" },
    { id: "b", name: "나" },
  ];
  it("손패가 5장이면 카드 비율을 5장 기준으로 계산한다", () => {
    const players = [
      { id: "1", teamId: "a", missionCompleted: false, matchingCards: 4 },
      { id: "2", teamId: "b", missionCompleted: false, matchingCards: 3 },
    ];
    const r = rankTeams(teams, players, "all", 5);
    expect(r[0].teamId).toBe("a");
    expect(r[0].cardRatio).toBeCloseTo(4 / 5);
    expect(r[1].cardRatio).toBeCloseTo(3 / 5);
    // 예전처럼 2장으로 자르면 둘 다 100%가 되어 공동 순위가 됐다
    const old = rankTeams(teams, players, "all", 2);
    expect(old[0].rank).toBe(1);
    expect(old[1].rank).toBe(1);
  });
  it("NaN·잘못된 값이 섞여도 정렬이 깨지지 않는다", () => {
    const players = [
      { id: "1", teamId: "a", missionCompleted: true, completedAt: "잘못된 시각", matchingCards: Number.NaN },
      { id: "2", teamId: "b", missionCompleted: true, completedAt: 1000, matchingCards: 2 },
    ];
    const r = rankTeams(teams, players, "all", Number.NaN);
    expect(r.map((x) => x.teamId)).toEqual(["b", "a"]);
    expect(r.every((x) => Number.isFinite(x.cardRatio))).toBe(true);
  });
  it("비율은 분수로 정확히 비교한다 (1/3 vs 2/6 공동)", () => {
    const players = [
      { id: "1", teamId: "a", missionCompleted: true, completedAt: 1, matchingCards: 2 },
      { id: "2", teamId: "a", missionCompleted: false, matchingCards: 0 },
      { id: "3", teamId: "a", missionCompleted: false, matchingCards: 0 },
      ...Array.from({ length: 6 }, (_, i) => ({ id: `b${i}`, teamId: "b", missionCompleted: i < 2, completedAt: i < 2 ? 1 : null, matchingCards: i < 2 ? 2 : 0 })),
    ];
    const r = rankTeams(teams, players, "ratio", 2);
    expect(r[0].rank).toBe(1);
    expect(r[1].rank).toBe(1);
  });
});

describe("작은 수정들 (리뷰 3차)", () => {
  it("덧셈 문제에서 큰 수 − 작은 수를 쓰면 덧셈·뺄셈 혼동", () => {
    expect(classifyAnswer({ kind: "add", a: 1200, b: 3500 }, 2300)).toBe("operation");
    expect(classifyAnswer({ kind: "add", a: 3500, b: 1200 }, 2300)).toBe("operation");
  });
  it("받아올림 힌트는 「1000 이상이면」으로 안내한다", () => {
    const h = hintsFor({ kind: "add", a: 1500, b: 2500, aFormat: "lml", bFormat: "lml", answer: 4000, measure: "volume" } as never);
    expect(h.some((x) => x.includes("1000 mL 이상이면"))).toBe(true);
    expect(h.some((x) => x.includes("보다 크면"))).toBe(false);
  });
  it("너무 긴 숫자는 「숫자가 아니에요」가 아니라 「너무 커요」", () => {
    expect(parseMlAnswer("1234567")).toEqual({ ok: false, reason: "too_big" });
    expect(parseLmlAnswer("123456", "0")).toEqual({ ok: false, reason: "too_big" });
    expect(parseMlAnswer("00012")).toEqual({ ok: true, totalMl: 12 });
    expect(parseMlAnswer("12a")).toEqual({ ok: false, reason: "not_number" });
  });
  it("CSV: 공백 뒤 수식, 파이프, 줄바꿈으로 시작하는 값도 막는다", () => {
    const body = (v: string) => toCsv([[v]]).slice(1);
    expect(body(" =1+1")).toBe("' =1+1");
    expect(body("|cmd")).toBe("'|cmd");
    expect(body("\t=1")).toBe("'\t=1");
    expect(body("\nabc")).toBe("\"'\nabc\"");
    expect(body("하늘")).toBe("하늘");
    expect(toCsv([["a"]]).charCodeAt(0)).toBe(0xfeff);
  });
  it("오류 코드는 메시지 안의 모든 대문자 낱말 중 알려진 것을 고른다", () => {
    expect(errorCode("P0001 ERROR: TAKEOVER_WAIT")).toBe("TAKEOVER_WAIT");
    expect(errorCode("HTTP 400 RATE_LIMITED")).toBe("RATE_LIMITED");
    expect(errorCode("SOMETHING_ODD")).toBe("SOMETHING_ODD");
  });
  it("{ok:false, code} 응답은 예외로, 성공은 그대로", () => {
    expect(() => unwrapOk({ ok: false, code: "ROOM_NOT_FOUND" })).toThrow(GameError);
    try {
      unwrapOk({ ok: false, code: "RATE_LIMITED" });
    } catch (e) {
      expect((e as GameError).code).toBe("RATE_LIMITED");
    }
    expect(unwrapOk({ ok: true, room_id: "x" })).toEqual({ ok: true, room_id: "x" });
    expect(unwrapOk([1, 2])).toEqual([1, 2]);
  });
});

describe("관리 키 보관 (리뷰 3차)", () => {
  it("배열·문자열 등 깨진 저장값은 빈 목록으로 본다", () => {
    expect(sanitizeAdminKeys([{ code: "1", key: "2" }])).toEqual({});
    expect(sanitizeAdminKeys("x")).toEqual({});
    expect(sanitizeAdminKeys(null)).toEqual({});
    expect(sanitizeAdminKeys({ r1: { code: "123456", key: "k" }, r2: { code: 1 }, r3: [] })).toEqual({ r1: { code: "123456", key: "k" } });
  });
  it("지금 계정 목록에 없는 방만 「다시 가져오기」 후보로", () => {
    const saved = { r1: { code: "111111", key: "a" }, r2: { code: "222222", key: "b" } };
    expect(restorableRooms(saved, ["r1"])).toEqual([{ roomId: "r2", code: "222222", key: "b" }]);
    expect(restorableRooms(saved, [])).toHaveLength(2);
  });
});
