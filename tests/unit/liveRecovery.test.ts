import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rpc } from "@/lib/supabase/rpc";
import { studentSync } from "@/lib/supabase/studentSync";

const mock = vi.hoisted(() => ({ session: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  ensureSession: mock.session,
  supabase: () => ({
    rpc: (fn: string, args: unknown) => ({ abortSignal: (signal: AbortSignal) => mock.send(fn, args, signal) }),
  }),
}));

const hang = () => new Promise<never>(() => {});
beforeEach(() => {
  vi.useFakeTimers();
  mock.session.mockReset().mockResolvedValue("student");
  mock.send.mockReset().mockResolvedValue({ data: { room_version: 1, player_version: 2 } });
});
afterEach(() => vi.useRealTimers());

describe("수업 중 통신 복구", () => {
  it.each(["get_student_view", "heartbeat", "get_teacher_view"])("%s 응답이 멈추면 취소 후 한 번만 재시도한다", async (fn) => {
    mock.send.mockImplementationOnce(hang);
    const issue = vi.fn();
    const result = rpc(fn, {}, issue);
    await vi.advanceTimersByTimeAsync(5000);
    expect(mock.send.mock.calls[0][2].aborted).toBe(true);
    expect(issue).toHaveBeenCalledWith(fn, "REQUEST_TIMEOUT", 5000);
    await vi.advanceTimersByTimeAsync(700);
    await expect(result).resolves.toMatchObject({ room_version: 1 });
    expect(mock.send).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("두 번 모두 무응답이어도 다음 하트비트가 진행된다", async () => {
    mock.send.mockImplementationOnce(hang).mockImplementationOnce(hang);
    const failure = expect(rpc("heartbeat")).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(11_000);
    await failure;
    await expect(rpc("heartbeat")).resolves.toMatchObject({ player_version: 2 });
    expect(mock.send).toHaveBeenCalledTimes(3);
  });

  it("교환을 두 번 보내지 않고 로그인 대기 중 만료된 행동도 나중에 전송하지 않는다", async () => {
    mock.send.mockImplementationOnce(hang);
    const expired = expect(rpc("exchange_cards")).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(15_000);
    await expired;
    let resume!: () => void;
    mock.session.mockImplementationOnce(() => new Promise<void>((resolve) => { resume = resolve; }));
    const blocked = expect(rpc("submit_choice")).rejects.toMatchObject({ code: "REQUEST_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(15_000);
    await blocked;
    resume();
    await vi.advanceTimersByTimeAsync(1000);
    expect(mock.send).toHaveBeenCalledTimes(1);
  });

  it("DB 시간 초과는 네트워크 오류로 재전송하지 않는다", async () => {
    mock.send.mockResolvedValue({ error: { code: "57014", message: "canceling statement due to statement timeout" } });
    await expect(rpc("get_student_view")).rejects.toMatchObject({ code: "SERVER_TIMEOUT" });
    expect(mock.send).toHaveBeenCalledTimes(1);
  });

  it("지연은 회복 뒤 요약만 전송하며 연속 보고하지 않는다", async () => {
    const student = studentSync("room");
    student.record("submit_answer", "SLOW", 2400);
    expect(mock.send).not.toHaveBeenCalled();
    await student.heartbeat();
    await vi.advanceTimersByTimeAsync(0);
    expect(mock.send.mock.calls[1][0]).toBe("report_sync_delay");
    expect(mock.send.mock.calls[1][1]).toEqual({
      p_room_id: "room", p_operation: "submit_answer", p_issue: "SLOW", p_ms: 2400, p_age_ms: 0,
    });
    student.record("heartbeat", "NETWORK", 0);
    await student.heartbeat();
    expect(mock.send).toHaveBeenCalledTimes(3);
  });
});
