/**
 * 서버(Supabase RPC + Postgres) 통합 테스트.
 * 실행 전: npx supabase start && npx supabase db reset
 */
import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { actor, closeDb, DB_URL, db, q, type Actor } from "./helpers";
import { buildStartPayload } from "@/lib/game/startPayload";
import { DEFAULT_SETTINGS } from "@/lib/game/settings";
import { mulberry32 } from "@/lib/game/random";

afterAll(closeDb);

async function setupRoom(mode: "team" | "individual", n: number, settings: Record<string, unknown> = {}) {
  const teacher = await actor();
  const room = await teacher.rpc<{ room_id: string; room_code: string; admin_key: string }>("create_room", {
    p_name: "테스트 산장",
    p_mode: mode,
    p_settings: { handSize: 2, measure: "volume", exchangeQuiz: false, ...settings },
    p_dev: true,
  });
  const students: (Actor & { pid: string })[] = [];
  for (let i = 0; i < n; i++) {
    const s = await actor();
    const j = await s.rpc<{ player_id: string }>("join_room", { p_code: room.room_code, p_name: `학생${i + 1}`, p_number: i + 1, p_avatar: "fox" });
    students.push({ ...s, pid: j.player_id });
  }
  return { teacher, room, students };
}

async function startRound(teacher: Actor, roomId: string, seed = 1) {
  const view = await teacher.rpc<any>("get_teacher_view", { p_room_id: roomId });
  if (view.room.mode === "team") {
    const ids = view.players.map((p: any) => p.id);
    const teams = [];
    for (let i = 0; i < ids.length; i += 2) teams.push({ name: `${i / 2 + 1}모둠`, avatar: "fox", color: "#805438", player_ids: ids.slice(i, i + 2) });
    await teacher.rpc("set_teams", { p_room_id: roomId, p_teams: teams });
  }
  const payload = buildStartPayload(view.players, { ...DEFAULT_SETTINGS, ...view.room.settings }, mulberry32(seed));
  return teacher.rpc<any>("start_round", { p_room_id: roomId, p_payload: payload });
}

async function totalCards(roundId: string) {
  const [r] = await q(`select count(*)::int n from cards where round_id = $1`, [roundId]);
  return r.n as number;
}

async function handSizes(roundId: string) {
  return q<{ owner_player_id: string; n: number }>(
    `select owner_player_id, count(*)::int n from cards where round_id = $1 and location = 'hand' group by owner_player_id`,
    [roundId],
  );
}

async function solve(s: Actor, roomId: string) {
  const v = await s.rpc<any>("get_student_view", { p_room_id: roomId });
  const qq = v.state.question;
  const ans = qq.kind === "add" ? qq.a + qq.b : qq.a - qq.b;
  return s.rpc<any>("submit_answer", { p_room_id: roomId, p_l: Math.floor(ans / 1000), p_ml: ans % 1000 });
}

describe("교실 동기화", () => {
  it("교사 조회는 정비하지 않으며 지연 기록은 교사에게만 표시된다", async () => {
    const { teacher, room, students: [a] } = await setupRoom("team", 2);
    const rid = room.room_id;
    await startRound(teacher, rid);
    const args = { p_room_id: rid, p_operation: "heartbeat", p_issue: "REQUEST_TIMEOUT", p_ms: 5000, p_age_ms: 1000 };
    expect(await a.rpc("report_sync_delay", { ...args, p_operation: "other" })).toBe(false);
    expect(await a.rpc("report_sync_delay", args)).toBe(true);
    expect(await a.rpc("report_sync_delay", args)).toBe(false);
    await q("update rooms set last_maintained_at = null where id = $1", [rid]);
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: rid });
    expect(tv.sync_delays).toMatchObject([{ player_id: a.pid, operation: "heartbeat", ms: 5000 }]);
    expect((await q("select last_maintained_at from rooms where id = $1", [rid]))[0].last_maintained_at).toBeNull();
    expect(await a.rpc("get_student_view", { p_room_id: rid })).not.toHaveProperty("sync_delays");
    expect(await a.rpcErr("get_teacher_view", { p_room_id: rid })).toContain("NOT_TEACHER");
    await teacher.rpc("delete_room", { p_room_id: rid });
    expect(await q("select 1 from sync_delays where room_id = $1", [rid])).toHaveLength(0);
  });

  it("매칭과 양측 선택마다 각 학생의 버전이 한 번만 올라간다", async () => {
    const { teacher, room, students: [a, b] } = await setupRoom("team", 2);
    const rid = room.room_id;
    await startRound(teacher, rid);
    await solve(a, rid);
    await solve(b, rid);
    await a.rpc("request_match", { p_room_id: rid });
    const versions = () => Promise.all([a, b].map(async (s) =>
      (await s.rpc<any>("heartbeat", { p_room_id: rid })).player_version as number));
    const before = await versions();
    const match = await b.rpc<any>("request_match", { p_room_id: rid });
    expect(await versions()).toEqual(before.map((x) => x + 1));
    const args = { p_room_id: rid, p_match_id: match.match_id, p_rps_round: 1, p_choice: "rock" };
    await a.rpc("submit_choice", args);
    expect(await versions()).toEqual(before.map((x) => x + 2));
    await b.rpc("submit_choice", args);
    expect(await versions()).toEqual(before.map((x) => x + 3));
  });
});

describe("게임방과 참여", () => {
  it("방을 만들고 학생이 참여·재접속한다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2);
    expect(room.room_code).toMatch(/^\d{6}$/);
    // 같은 기기(같은 인증)로 다시 참여하면 같은 학생
    const again = await students[0].rpc<any>("join_room", { p_code: room.room_code, p_name: "학생1", p_number: 1, p_avatar: "cat" });
    expect(again.player_id).toBe(students[0].pid);
    expect(again.rejoined).toBe(true);
    // 다른 사람이 접속 중인 같은 이름은 거절
    const other = await actor();
    expect(await other.rpc("join_room", { p_code: room.room_code, p_name: "학생2", p_number: 2, p_avatar: "fox" })).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    // 접속이 끊긴 학생은 다른 기기에서 이어받기 가능
    await q(`update players set last_seen_at = now() - interval '5 minutes' where id = $1`, [students[1].pid]);
    const take = await other.rpc<any>("join_room", { p_code: room.room_code, p_name: "학생2", p_number: 2, p_avatar: "fox" });
    expect(take.player_id).toBe(students[1].pid);
    expect(await students[1].rpcErr("get_student_view", { p_room_id: room.room_id })).toContain("NOT_IN_ROOM");
    // 존재하지 않는 코드
    expect(await other.rpc("join_room", { p_code: "000000", p_name: "x", p_number: 1, p_avatar: "fox" })).toMatchObject({ ok: false, code: "ROOM_NOT_FOUND" });
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    expect(tv.players).toHaveLength(2);
  });

  it("관리 키로 다른 기기에서 교사 권한을 가져온다", async () => {
    const { room } = await setupRoom("individual", 0);
    const pc2 = await actor();
    expect(await pc2.rpcErr("get_teacher_view", { p_room_id: room.room_id })).toContain("NOT_TEACHER");
    expect(await pc2.rpc("claim_room", { p_code: room.room_code, p_admin_key: "wrong" })).toMatchObject({ ok: false, code: "BAD_ADMIN_KEY" });
    await pc2.rpc("claim_room", { p_code: room.room_code, p_admin_key: room.admin_key });
    const tv = await pc2.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    expect(tv.room.code).toBe(room.room_code);
  });
});

describe("라운드 시작 덱 검증", () => {
  it("조작된 덱을 거절한다", async () => {
    const { teacher, room } = await setupRoom("individual", 3);
    const view = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const good = buildStartPayload(view.players, { ...DEFAULT_SETTINGS, ...view.room.settings }, mulberry32(5));
    // 처음부터 완성된 손패
    const bad1 = structuredClone(good);
    const t = bad1.players[0].question.kind === "add" ? bad1.players[0].question.a + bad1.players[0].question.b : bad1.players[0].question.a - bad1.players[0].question.b;
    bad1.players[0].hand = [{ value: t, format: "lml" }, { value: t, format: "ml" }];
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: bad1 })).toContain("BAD_DECK");
    // 덱에 없는 값을 넣음 (카드 수량 보존 위반)
    const bad2 = structuredClone(good);
    bad2.players[1].hand[0].value = 9900;
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: bad2 })).toContain("BAD_DECK");
    // 학생 누락
    const bad3 = structuredClone(good);
    bad3.players.pop();
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: bad3 })).toContain("PLAYERS_CHANGED");
    // 정상
    const ok = await teacher.rpc<any>("start_round", { p_room_id: room.room_id, p_payload: good });
    expect(ok.round_no).toBe(1);
    expect((await handSizes(ok.round_id)).every((h) => h.n === 2)).toBe(true);
  });
});

describe("실시간 대결 규칙", () => {
  it("정답 전에는 목표를 숨기고, 매칭·가위바위보·교환이 서버에서 처리된다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4);
    const start = await startRound(teacher, room.room_id);
    const roundId = start.round_id;
    const before = await totalCards(roundId);
    const [a, b, c, d] = students;

    const v0 = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v0.state.target_ml).toBeNull();
    expect(JSON.stringify(v0)).not.toContain("answer_ml");
    expect(JSON.stringify(v0)).not.toContain(`"target_ml":${"1"}`);
    expect(await a.rpcErr("request_match", { p_room_id: room.room_id })).toContain("SOLVE_FIRST");

    // 오답 → 정답
    const wrong = await a.rpc<any>("submit_answer", { p_room_id: room.room_id, p_l: 0, p_ml: 1 });
    expect(wrong.correct).toBe(false);
    expect(await a.rpcErr("submit_answer", { p_room_id: room.room_id, p_l: 1, p_ml: 1500 })).toContain("ML_OVERFLOW");
    for (const s of students) expect((await solve(s, room.room_id)).correct).toBe(true);
    const v1 = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v1.state.target_ml).toBeGreaterThanOrEqual(1000);

    // 매칭 (다른 모둠 우선: a,b = 1모둠, c,d = 2모둠)
    expect((await a.rpc<any>("request_match", { p_room_id: room.room_id })).status).toBe("searching");
    const mb = await b.rpc<any>("request_match", { p_room_id: room.room_id });
    // b는 a와 같은 모둠이지만 대기자가 a뿐이라 매칭된다 (조건이 너무 엄격해 진행이 멈추지 않도록)
    expect(mb.status).toBe("matched");
    const matchId = mb.match_id;
    // 한 학생이 두 대결에 동시에 참여하지 않는다
    const mc = await c.rpc<any>("request_match", { p_room_id: room.room_id });
    expect(mc.status).toBe("searching");
    const again = await a.rpc<any>("request_match", { p_room_id: room.room_id });
    expect(again.match_id).toBe(matchId);
    const md = await d.rpc<any>("request_match", { p_room_id: room.room_id });
    expect(md.status).toBe("matched");
    expect(md.match_id).not.toBe(matchId);

    // 가위바위보: 상대 선택은 공개 전까지 보이지 않는다
    let av = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const round = av.match.rps_round;
    await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: matchId, p_rps_round: round, p_choice: "rock" });
    const bv = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(bv.match.opponent_chosen).toBe(true);
    expect(JSON.stringify(bv)).not.toContain("rock");
    // 학생은 match_choices 테이블을 직접 읽을 수 없다
    const direct = await b.sb.from("match_choices").select("*");
    expect(direct.data ?? []).toHaveLength(0);
    expect(direct.error).not.toBeNull();
    // 비기면 다시
    await b.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: matchId, p_rps_round: round, p_choice: "rock" });
    av = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(av.match.last_reveal.outcome).toBe("draw");
    expect(av.match.rps_round).toBe(round + 1);
    // b가 이김
    await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: matchId, p_rps_round: round + 1, p_choice: "rock" });
    await b.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: matchId, p_rps_round: round + 1, p_choice: "paper" });
    const bw = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(bw.match.status).toBe("exchange");
    expect(bw.match.i_won).toBe(true);
    expect(bw.match.opponent.cards.every((x: any) => typeof x.value_ml === "number")).toBe(true);
    const aw = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(aw.match.opponent.cards.every((x: any) => x.hidden)).toBe(true);

    // 패자는 교환할 수 없다
    expect(await a.rpcErr("exchange_cards", {
      p_room_id: room.room_id, p_match_id: matchId, p_take_card: bw.match.opponent.cards[0].id, p_give_card: aw.state.hand[0].id, p_request_id: crypto.randomUUID(),
    })).toContain("NOT_WINNER");
    // 상대 카드가 아닌 카드(자기 카드)는 가져올 수 없다
    expect(await b.rpcErr("exchange_cards", {
      p_room_id: room.room_id, p_match_id: matchId, p_take_card: bw.state.hand[0].id, p_give_card: bw.state.hand[1].id, p_request_id: crypto.randomUUID(),
    })).toContain("CARD_NOT_FOUND");

    // 같은 요청을 동시에 여러 번 보내도 한 번만 교환된다
    const reqId = crypto.randomUUID();
    const take = bw.match.opponent.cards[0].id;
    const give = bw.state.hand[0].id;
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () => b.rpc("exchange_cards", { p_room_id: room.room_id, p_match_id: matchId, p_take_card: take, p_give_card: give, p_request_id: reqId })),
    );
    expect(results.filter((r) => r.status === "fulfilled").length).toBeGreaterThanOrEqual(1);
    const [ex] = await q(`select count(*)::int n from exchanges where match_id = $1`, [matchId]);
    expect(ex.n).toBe(1);
    const [owner] = await q(`select owner_player_id from cards where id = $1`, [take]);
    expect(owner.owner_player_id).toBe(b.pid);
    const [owner2] = await q(`select owner_player_id from cards where id = $1`, [give]);
    expect(owner2.owner_player_id).toBe(a.pid);

    // 카드 수량 보존
    expect(await totalCards(roundId)).toBe(before);
    expect((await handSizes(roundId)).every((h) => h.n === 2)).toBe(true);
    const integrity = await teacher.rpc<any>("check_card_integrity", { p_room_id: room.room_id });
    expect(integrity.ok).toBe(true);
  });

  it("보호한 카드는 가져갈 수 없고, 목표와 같은 카드만 보호할 수 있다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { computerFill: false });
    const start = await startRound(teacher, room.room_id, 9);
    const [a, b] = students;
    await solve(a, room.room_id);
    await solve(b, room.room_id);
    const av = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const target = av.state.target_ml;
    // a에게 목표 카드 1장을 직접 넣어 준다 (DB 관리자 권한으로 같은 트랜잭션에서 교환)
    const [tc] = await q(`select id, owner_player_id from cards where round_id = $1 and value_ml = $2 and owner_player_id <> $3 and location = 'hand' limit 1`, [start.round_id, target, a.pid]);
    if (tc) {
      const client = await (await import("./helpers")).db().connect();
      try {
        await client.query("begin");
        const [mine] = (await client.query(`select id from cards where owner_player_id = $1 and value_ml <> $2 and location = 'hand' limit 1`, [a.pid, target])).rows;
        await client.query(`update cards set owner_player_id = $1 where id = $2`, [tc.owner_player_id, mine.id]);
        await client.query(`update cards set owner_player_id = $1 where id = $2`, [a.pid, tc.id]);
        await client.query("commit");
      } finally {
        client.release();
      }
    }
    const av2 = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const match = av2.state.hand.find((c: any) => c.value_ml === target);
    const non = av2.state.hand.find((c: any) => c.value_ml !== target);
    expect(match).toBeTruthy();
    if (non) expect(await a.rpcErr("set_protect", { p_room_id: room.room_id, p_card_id: non.id, p_protect: true })).toContain("PROTECT_NOT_MATCH");
    await a.rpc("set_protect", { p_room_id: room.room_id, p_card_id: match.id, p_protect: true });

    // b가 이길 때까지 대결
    for (let i = 0; i < 20; i++) {
      await a.rpc("request_match", { p_room_id: room.room_id });
      const m = await b.rpc<any>("request_match", { p_room_id: room.room_id });
      const bv = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
      expect(m.status).toBe("matched");
      await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: m.match_id, p_rps_round: bv.match.rps_round, p_choice: "scissors" });
      await b.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: m.match_id, p_rps_round: bv.match.rps_round, p_choice: "rock" });
      const bw = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
      expect(bw.match.status).toBe("exchange");
      const prot = bw.match.opponent.cards.find((x: any) => x.protected);
      expect(prot.id).toBe(match.id);
      expect(await b.rpcErr("exchange_cards", {
        p_room_id: room.room_id, p_match_id: m.match_id, p_take_card: prot.id, p_give_card: bw.state.hand[0].id, p_request_id: crypto.randomUUID(),
      })).toContain("CARD_PROTECTED");
      // 교환 포기 가능
      await b.rpc("skip_exchange", { p_room_id: room.room_id, p_match_id: m.match_id });
      // 대결 중이 아니면 보호 상태 유지
      const [stillMine] = await q(`select owner_player_id, is_protected from cards where id = $1`, [match.id]);
      expect(stillMine.owner_player_id).toBe(a.pid);
      expect(stillMine.is_protected).toBe(true);
      break;
    }
  });

  it("미션 완료를 서버가 판정하고, 일시정지·재개 시 제한 시간을 함께 멈춘다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { computerFill: false });
    const start = await startRound(teacher, room.room_id, 21);
    const [a, b] = students;
    await solve(a, room.room_id);
    await solve(b, room.room_id);
    // 아직 완성 아님
    const r0 = await a.rpc<any>("claim_mission", { p_room_id: room.room_id });
    expect(r0.ok).toBe(false);

    // 일시정지 중에는 행동 불가, 재개하면 종료 시각이 늦춰진다
    await a.rpc("request_match", { p_room_id: room.room_id });
    const m = await b.rpc<any>("request_match", { p_room_id: room.room_id });
    const [before] = await q(`select ends_at, (select selection_deadline from matches where id = $2) sd from game_rounds where id = $1`, [start.round_id, m.match_id]);
    await teacher.rpc("pause_round", { p_room_id: room.room_id });
    expect(await a.rpcErr("submit_choice", { p_room_id: room.room_id, p_match_id: m.match_id, p_rps_round: 1, p_choice: "rock" })).toContain("PAUSED");
    await new Promise((r) => setTimeout(r, 1500));
    await teacher.rpc("resume_round", { p_room_id: room.room_id });
    const [after] = await q(`select ends_at, (select selection_deadline from matches where id = $2) sd from game_rounds where id = $1`, [start.round_id, m.match_id]);
    expect(new Date(after.ends_at).getTime() - new Date(before.ends_at).getTime()).toBeGreaterThanOrEqual(1400);
    expect(new Date(after.sd).getTime() - new Date(before.sd).getTime()).toBeGreaterThanOrEqual(1400);
    await teacher.rpc("cancel_player_match", { p_room_id: room.room_id, p_player_id: a.pid });

    // a의 손패를 목표 2장으로 만들어 완료
    const [{ target_ml }] = await q(`select target_ml from player_round_states where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    const client = await (await import("./helpers")).db().connect();
    try {
      await client.query("begin");
      const mine = (await client.query(`select id from cards where owner_player_id = $1 and location = 'hand' order by id`, [a.pid])).rows;
      const theirs = (await client.query(`select id from cards where round_id = $1 and value_ml = $2 and location in ('hand','supply') and coalesce(owner_player_id::text,'') <> $3 limit 2`, [start.round_id, target_ml, a.pid])).rows;
      const mineTargets = (await client.query(`select count(*)::int n from cards where owner_player_id = $1 and value_ml = $2`, [a.pid, target_ml])).rows[0].n;
      let k = 0;
      for (const c of mine) {
        const [cur] = (await client.query(`select value_ml from cards where id = $1`, [c.id])).rows;
        if (cur.value_ml === target_ml) continue;
        const t = theirs[k++];
        const [tt] = (await client.query(`select owner_player_id, location from cards where id = $1`, [t.id])).rows;
        await client.query(`update cards set owner_player_id = $1, location = $2 where id = $3`, [tt.owner_player_id, tt.location, c.id]);
        await client.query(`update cards set owner_player_id = $1, location = 'hand' where id = $2`, [a.pid, t.id]);
      }
      expect(mineTargets).toBeLessThan(2);
      await client.query("commit");
    } finally {
      client.release();
    }
    const done = await a.rpc<any>("claim_mission", { p_room_id: room.room_id });
    expect(done.ok).toBe(true);
    expect(done.seq).toBe(1);
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    expect(tv.round.first_finisher_id).toBe(a.pid);
    // 완료한 학생만 응원 가능, 연속 전송 제한
    await a.rpc("send_cheer", { p_room_id: room.room_id, p_cheer: "fighting" });
    expect(await a.rpcErr("send_cheer", { p_room_id: room.room_id, p_cheer: "best" })).toContain("CHEER_COOLDOWN");
    expect(await b.rpcErr("send_cheer", { p_room_id: room.room_id, p_cheer: "best" })).toContain("FINISH_FIRST");
  });

  it("보급 상자: 문제를 맞히면 3장 중 목표 카드를 직접 골라야 한다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3);
    const start = await startRound(teacher, room.room_id, 33);
    const [a] = students;
    await solve(a, room.room_id);
    expect(await a.rpcErr("open_supply", { p_room_id: room.room_id })).toContain("SUPPLY_LOCKED");
    await teacher.rpc("grant_supply", { p_room_id: room.room_id, p_player_id: a.pid });
    const cardsBefore = await totalCards(start.round_id);
    await a.rpc("open_supply", { p_room_id: room.room_id });
    let v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v.state.offer.status).toBe("question");
    const text: string = v.state.offer.question_text;
    expect((await a.rpc<any>("answer_supply", { p_room_id: room.room_id, p_offer_id: v.state.offer.id, p_answer: 1 })).correct).toBe(false);
    const [{ question_value }] = await q(`select question_value from supply_offers where id = $1`, [v.state.offer.id]);
    expect(text.length).toBeGreaterThan(5);
    expect((await a.rpc<any>("answer_supply", { p_room_id: room.room_id, p_offer_id: v.state.offer.id, p_answer: question_value })).correct).toBe(true);
    v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const offer = v.state.offer;
    expect(offer.cards).toHaveLength(3);
    const target = v.state.target_ml;
    expect(offer.cards.filter((c: any) => c.value_ml === target).length).toBeGreaterThanOrEqual(1);
    // 정답 카드를 표시하지 않음
    expect(JSON.stringify(offer.cards)).not.toContain("match");
    const give = v.state.hand.find((c: any) => c.value_ml !== target) ?? v.state.hand[0];
    const wrongCard = offer.cards.find((c: any) => c.value_ml !== target);
    const wr = await a.rpc<any>("pick_supply", { p_room_id: room.room_id, p_offer_id: offer.id, p_card_id: wrongCard.id, p_give_card_id: give.id });
    expect(wr.ok).toBe(false);
    const good = offer.cards.find((c: any) => c.value_ml === target);
    const ok = await a.rpc<any>("pick_supply", { p_room_id: room.room_id, p_offer_id: offer.id, p_card_id: good.id, p_give_card_id: give.id });
    expect(ok.ok).toBe(true);
    const after = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(after.state.hand.some((c: any) => c.id === good.id)).toBe(true);
    expect(after.state.offer).toBeNull();
    expect((await handSizes(start.round_id)).every((h) => h.n === 2)).toBe(true);
    // 보급 카드가 새로 만들어진 경우만 늘어남 (기존 카드는 사라지지 않음)
    expect(await totalCards(start.round_id)).toBeGreaterThanOrEqual(cardsBefore);
    const [{ offers }] = await q(`select count(*)::int offers from cards where round_id = $1 and location = 'offer'`, [start.round_id]);
    expect(offers).toBe(0);
  });

  it("연결이 오래 끊긴 학생의 카드는 보급 상자로 회수되고, 돌아오면 다시 받는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3, { reconnectGraceSec: 30 });
    const start = await startRound(teacher, room.room_id, 44);
    const [a, b] = students;
    await q(`update players set last_seen_at = now() - interval '2 minutes' where id = $1`, [a.pid]);
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await b.rpc("heartbeat", { p_room_id: room.room_id });
    const [st] = await q(`select reclaimed, phase from player_round_states where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    expect(st.reclaimed).toBe(true);
    expect(st.phase).toBe("away");
    const hands = await handSizes(start.round_id);
    expect(hands.find((h) => h.owner_player_id === a.pid)).toBeUndefined();
    // 돌아옴
    await a.rpc("heartbeat", { p_room_id: room.room_id });
    const v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v.state.hand).toHaveLength(2);
    expect(v.state.phase).toBe("idle");
  });
});

describe("접근 권한 우회 방지", () => {
  it("학생은 교사 기능·다른 방·테이블 직접 접근을 할 수 없다", async () => {
    const { room, students } = await setupRoom("individual", 2);
    const [a] = students;
    expect(await a.rpcErr("start_round", { p_room_id: room.room_id, p_payload: { players: [], reserve: [] } })).toContain("NOT_TEACHER");
    expect(await a.rpcErr("kick_player", { p_room_id: room.room_id, p_player_id: students[1].pid })).toContain("NOT_TEACHER");
    expect(await a.rpcErr("get_teacher_view", { p_room_id: room.room_id })).toContain("NOT_TEACHER");
    expect(await a.rpcErr("dev_add_bots", { p_room_id: room.room_id, p_count: 3 })).toContain("NOT_TEACHER");
    // 내부 함수는 호출 불가
    const internal = await a.sb.rpc("_finish_round", { p_round_id: crypto.randomUUID(), p_reason: "x" });
    expect(internal.error).not.toBeNull();
    // 테이블 직접 읽기·쓰기 불가
    for (const t of ["rooms", "players", "cards", "questions", "question_attempts", "player_round_states", "matches"]) {
      const r = await a.sb.from(t).select("*").limit(1);
      expect(r.data ?? []).toHaveLength(0);
    }
    const upd = await a.sb.from("cards").update({ value_ml: 1800 }).neq("value_ml", 0);
    expect(upd.error).not.toBeNull();
    // 다른 방 화면 접근 불가
    const other = await setupRoom("individual", 0);
    expect(await a.rpcErr("get_student_view", { p_room_id: other.room.room_id })).toContain("NOT_IN_ROOM");
    // 신호 테이블: 내 것만 보인다
    const sig = await a.sb.from("player_signals").select("player_id");
    expect((sig.data ?? []).map((x: any) => x.player_id)).toEqual([a.pid]);
    // 강제 퇴장 후 재참여 불가
    await other.teacher.rpc("delete_room", { p_room_id: other.room.room_id });
  });

  it("퇴장당한 학생은 다시 들어올 수 없다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2);
    await teacher.rpc("kick_player", { p_room_id: room.room_id, p_player_id: students[0].pid });
    expect(await students[0].rpc("join_room", { p_code: room.room_code, p_name: "새이름", p_number: 9, p_avatar: "fox" })).toMatchObject({ ok: false, code: "KICKED" });
  });
});

describe("가상 학생 시뮬레이션", () => {
  it("가상 학생 20명이 끝까지 플레이해도 카드 오류가 없다 (모둠전)", async () => {
    const { teacher, room } = await setupRoom("team", 0, { teamSize: 4 });
    await teacher.rpc("dev_add_bots", { p_room_id: room.room_id, p_count: 20 });
    const view = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const ids = view.players.map((p: any) => p.id);
    const teams = [];
    for (let i = 0; i < 5; i++) teams.push({ name: `${i + 1}모둠`, avatar: "fox", color: "#805438", player_ids: ids.slice(i * 4, i * 4 + 4) });
    await teacher.rpc("set_teams", { p_room_id: room.room_id, p_teams: teams });
    const payload = buildStartPayload(view.players, { ...DEFAULT_SETTINGS, ...view.room.settings }, mulberry32(77));
    const start = await teacher.rpc<any>("start_round", { p_room_id: room.room_id, p_payload: payload });
    const total0 = await totalCards(start.round_id);
    let steps = 0;
    for (; steps < 400; steps++) {
      await teacher.rpc("dev_bot_step", { p_room_id: room.room_id, p_accuracy: 0.8 });
      if (steps % 10 === 0) {
        const integ = await teacher.rpc<any>("check_card_integrity", { p_room_id: room.room_id });
        expect(integ.ok).toBe(true);
      }
      const [g] = await q(`select status from game_rounds where id = $1`, [start.round_id]);
      if (g.status === "finished") break;
    }
    const [g] = await q(`select status, finish_reason, winner_team_id from game_rounds where id = $1`, [start.round_id]);
    expect(g.status).toBe("finished");
    expect(g.finish_reason).toBe("all_done");
    expect(g.winner_team_id).not.toBeNull();
    // 카드 수: 보급용으로 새로 만든 카드 외에는 그대로
    const [{ minted }] = await q(`select count(*)::int minted from cards where round_id = $1 and minted`, [start.round_id]);
    expect(await totalCards(start.round_id)).toBe(total0 + minted);
    const results = await teacher.rpc<any>("get_results", { p_room_id: room.room_id });
    expect(results.players).toHaveLength(20);
    expect(results.players.every((p: any) => p.state.mission_completed)).toBe(true);
  }, 120_000);
});

describe("컴퓨터 대결·시간 초과·실시간 신호", () => {
  it("상대가 없으면 컴퓨터 캐릭터와 대결한다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { computerFill: true });
    const start = await startRound(teacher, room.room_id, 55);
    const [a] = students;
    await solve(a, room.room_id);
    expect((await a.rpc<any>("request_match", { p_room_id: room.room_id })).status).toBe("searching");
    await q(`update player_round_states set searching_since = now() - interval '30 seconds' where player_id = $1`, [a.pid]);
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await a.rpc("heartbeat", { p_room_id: room.room_id });
    let v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v.match.opponent.is_computer).toBe(true);
    expect(v.match.opponent.cards).toHaveLength(2);
    const total0 = await totalCards(start.round_id);
    for (let i = 0; i < 30 && v.match && v.match.status === "choosing"; i++) {
      await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: v.match.id, p_rps_round: v.match.rps_round, p_choice: "rock" });
      v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    }
    if (v.match.status === "exchange") {
      const take = v.match.opponent.cards[0];
      await a.rpc("exchange_cards", { p_room_id: room.room_id, p_match_id: v.match.id, p_take_card: take.id, p_give_card: v.state.hand[0].id, p_request_id: crypto.randomUUID() });
    }
    v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(["finished"]).toContain(v.match?.status ?? "finished");
    expect(v.state.hand).toHaveLength(2);
    const [{ n }] = await q(`select count(*)::int n from cards where round_id = $1 and location = 'computer'`, [start.round_id]);
    expect(n).toBe(0);
    expect(await totalCards(start.round_id)).toBe(total0);
  });

  it("가위바위보에 응답하지 않으면 자동 선택되고, 둘 다 응답하지 않으면 대결이 취소된다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 4, { computerFill: false });
    await startRound(teacher, room.room_id, 66);
    const [a, b, c, d] = students;
    for (const s of students) await solve(s, room.room_id);
    await a.rpc("request_match", { p_room_id: room.room_id });
    const m1 = await b.rpc<any>("request_match", { p_room_id: room.room_id });
    await c.rpc("request_match", { p_room_id: room.room_id });
    const m2 = await d.rpc<any>("request_match", { p_room_id: room.room_id });
    await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: m1.match_id, p_rps_round: 1, p_choice: "paper" });
    await q(`update matches set selection_deadline = now() - interval '1 second' where id in ($1, $2)`, [m1.match_id, m2.match_id]);
    await a.rpc("tick", { p_room_id: room.room_id });
    const [r1] = await q(`select m.status, m.last_reveal, (select auto_selected from match_choices where match_id = m.id and player_id = $2 limit 1) auto from matches m where id = $1`, [m1.match_id, b.pid]);
    expect(r1.auto).toBe(true);
    expect(r1.last_reveal).not.toBeNull();
    const [r2] = await q(`select status, result from matches where id = $1`, [m2.match_id]);
    expect(r2.status).toBe("cancelled");
    const cv = await c.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(cv.state.phase).toBe("idle");
  });

  it("Realtime(Broadcast): 내 신호만 받고, 남의 채널은 구독할 수 없다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2);
    await startRound(teacher, room.room_id, 88);
    const [a, b] = students;
    const got: string[] = [];
    await a.sb.realtime.setAuth();
    await teacher.sb.realtime.setAuth();
    const join = (sb: any, topic: string, onMsg: () => void) =>
      new Promise<{ ch: any; status: string }>((resolve) => {
        const ch = sb.channel(topic, { config: { private: true } }).on("broadcast", { event: "sig" }, onMsg);
        const t = setTimeout(() => resolve({ ch, status: "TIMEOUT" }), 15000);
        ch.subscribe((status: string) => {
          if (status === "SUBSCRIBED" || status === "CHANNEL_ERROR") {
            clearTimeout(t);
            resolve({ ch, status });
          }
        });
      });
    const mine = await join(a.sb, `player:${a.pid}`, () => got.push(a.pid));
    const roomCh = await join(a.sb, `room:${room.room_id}`, () => got.push("room"));
    const act = await join(teacher.sb, `act:${room.room_id}`, () => got.push("act"));
    expect(mine.status).toBe("SUBSCRIBED");
    expect(roomCh.status).toBe("SUBSCRIBED");
    expect(act.status).toBe("SUBSCRIBED");
    // 다른 학생의 개인 채널, 교사 전용 채널은 거부된다
    const other = await join(a.sb, `player:${b.pid}`, () => got.push(b.pid));
    const actDenied = await join(a.sb, `act:${room.room_id}`, () => got.push("act-leak"));
    expect(other.status).toBe("CHANNEL_ERROR");
    expect(actDenied.status).toBe("CHANNEL_ERROR");

    await solve(a, room.room_id); // a의 신호 + 방 신호 + 교사 신호
    await solve(b, room.room_id); // b의 신호(받으면 안 됨)
    for (let i = 0; i < 40 && !(got.includes(a.pid) && got.includes("room") && got.includes("act")); i++) await new Promise((r) => setTimeout(r, 250));
    expect(got).toContain(a.pid);
    expect(got).toContain("room");
    expect(got).toContain("act");
    expect(got).not.toContain(b.pid);
    expect(got).not.toContain("act-leak");
    for (const c of [mine, roomCh, other, actDenied]) await a.sb.removeChannel(c.ch);
    await teacher.sb.removeChannel(act.ch);
  });

  it("하트비트는 방 잠금을 기다리지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2);
    await startRound(teacher, room.room_id, 89);
    const [a] = students;
    // 다른 연결이 방 잠금을 쥐고 있는 동안에도 하트비트와 tick은 바로 끝난다
    const holder = new pg.Client({ connectionString: DB_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select pg_advisory_xact_lock(hashtextextended($1::text, 7))", [room.room_id]);
      const t0 = Date.now();
      const hb = await a.rpc<any>("heartbeat", { p_room_id: room.room_id });
      const tk = await a.rpc<any>("tick", { p_room_id: room.room_id });
      expect(Date.now() - t0).toBeLessThan(2000);
      expect(hb.room_version).toBeGreaterThan(0);
      expect(tk.busy).toBe(true);
    } finally {
      await holder.query("rollback");
      await holder.end();
    }
    const tk2 = await a.rpc<any>("tick", { p_room_id: room.room_id });
    expect(tk2.busy).toBe(false);
  });
});

describe("5장 모으기와 무게(kg·g) 카드", () => {
  it("무게 방: 손패 5장, kg·g 문제, 같은 숫자라도 단위가 다르면 같은 카드가 아니다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3, { handSize: 5, measure: "weight" });
    const start = await startRound(teacher, room.room_id, 91);
    expect((await handSizes(start.round_id)).every((h) => h.n === 5)).toBe(true);
    const [a] = students;
    let v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v.state.hand_size).toBe(5);
    expect(v.state.target_unit).toBe("weight");
    expect(["kgg", "g"]).toContain(v.state.question.a_format);
    expect(v.state.question.text).toMatch(/ g| kg/);
    expect(v.state.hand.every((c: any) => ["kgg", "g"].includes(c.format))).toBe(true);
    expect(v.room.settings.handSize).toBe(5);
    expect(v.room.settings.measure).toBe("weight");

    // kg·g 칸으로 답하기 (서버 규칙은 L·mL와 같음)
    expect((await solve(a, room.room_id)).correct).toBe(true);
    v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const target = v.state.target_ml as number;

    // 아직 5장이 아니면 완료할 수 없다
    const notYet = await a.rpc<any>("claim_mission", { p_room_id: room.room_id });
    expect(notYet.ok).toBe(false);
    expect(notYet.need).toBe(5);

    // 숫자는 같지만 1장은 mL(들이) 카드 → 4장만 같은 카드
    const ids = v.state.hand.map((c: any) => c.id);
    await q(`update cards set value_ml = $1, display_format = case when id = $2 then 'ml' else 'g' end where id = any($3::uuid[])`, [target, ids[0], ids]);
    const four = await a.rpc<any>("claim_mission", { p_room_id: room.room_id });
    expect(four.ok).toBe(false);
    expect(four.matching).toBe(4);
    expect(await a.rpcErr("set_protect", { p_room_id: room.room_id, p_card_id: ids[0], p_protect: true })).toContain("PROTECT_NOT_MATCH");
    await a.rpc("set_protect", { p_room_id: room.room_id, p_card_id: ids[1], p_protect: true });

    // 단위까지 같아지면 완료
    await q(`update cards set display_format = 'kgg' where id = $1`, [ids[0]]);
    const done = await a.rpc<any>("claim_mission", { p_room_id: room.room_id });
    expect(done.ok).toBe(true);

    // 교사 화면·전광판도 단위를 함께 본다
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const ta = tv.players.find((p: any) => p.id === a.pid);
    expect(ta.state.target_unit).toBe("weight");
    expect(ta.state.hand.every((c: any) => ["kgg", "g"].includes(c.format))).toBe(true);
    const dv = await teacher.rpc<any>("get_display_view", { p_room_id: room.room_id });
    expect(dv.room.handSize).toBe(5);
    expect(dv.players.find((p: any) => p.id === a.pid).matching).toBe(5);
  });

  it("무게 학생의 보급 상자는 kg·g 문제와 kg·g 카드만 준다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { handSize: 5, measure: "weight" });
    const start = await startRound(teacher, room.room_id, 92);
    const [a] = students;
    await solve(a, room.room_id);
    await teacher.rpc("grant_supply", { p_room_id: room.room_id, p_player_id: a.pid });
    await a.rpc("open_supply", { p_room_id: room.room_id });
    const [offer] = await q(`select id, question_type, question_value, question_text from supply_offers where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    expect(["to_g", "to_kgg"]).toContain(offer.question_type);
    expect(offer.question_text).toMatch(/kg|g/);
    expect(offer.question_text).not.toMatch(/mL| L /);
    expect((await a.rpc<any>("answer_supply", { p_room_id: room.room_id, p_offer_id: offer.id, p_answer: offer.question_value })).correct).toBe(true);
    const v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v.state.offer.cards).toHaveLength(3);
    expect(v.state.offer.cards.every((c: any) => ["kgg", "g"].includes(c.format))).toBe(true);
    const good = v.state.offer.cards.find((c: any) => c.value_ml === v.state.target_ml);
    expect(good).toBeTruthy();
    await a.rpc("pick_supply", { p_room_id: room.room_id, p_offer_id: offer.id, p_card_id: good.id, p_give_card_id: v.state.hand[0].id });
    expect((await handSizes(start.round_id)).every((h) => h.n === 5)).toBe(true);
  });

  it("늦게 들어온 학생, 오래 끊겼다 돌아온 학생도 5장을 받는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3, { handSize: 5, measure: "mixed", reconnectGraceSec: 30 });
    const start = await startRound(teacher, room.room_id, 93);
    const late = await actor();
    await late.rpc("join_room", { p_code: room.room_code, p_name: "늦은학생", p_number: 9, p_avatar: "cat" });
    const lv = await late.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(lv.state.hand).toHaveLength(5);
    const lateTarget = await q(`select target_ml, target_unit from player_round_states s join players p on p.id = s.player_id where p.name = '늦은학생' and s.round_id = $1`, [start.round_id]);
    const unitOf = (f: string) => (["kgg", "g"].includes(f) ? "weight" : "volume");
    const mine = lv.state.hand.filter((c: any) => c.value_ml === lateTarget[0].target_ml && unitOf(c.format) === lateTarget[0].target_unit);
    expect(mine).toHaveLength(1);
    const [a, b] = students;
    await q(`update players set last_seen_at = now() - interval '2 minutes' where id = $1`, [a.pid]);
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await b.rpc("heartbeat", { p_room_id: room.room_id });
    expect((await handSizes(start.round_id)).find((h) => h.owner_player_id === a.pid)).toBeUndefined();
    await a.rpc("heartbeat", { p_room_id: room.room_id });
    const av = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(av.state.hand).toHaveLength(5);
    const integ = await teacher.rpc<any>("check_card_integrity", { p_room_id: room.room_id });
    expect(integ.ok).toBe(true);
  });

  it("2장짜리 덱이나 단위가 섞인 문제로는 5장 라운드를 시작할 수 없다", async () => {
    const { teacher, room } = await setupRoom("individual", 3, { handSize: 5, measure: "mixed" });
    const view = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const two = buildStartPayload(view.players, { ...DEFAULT_SETTINGS, ...view.room.settings, handSize: 2 }, mulberry32(7));
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: two })).toContain("BAD_DECK");
    const good = buildStartPayload(view.players, { ...DEFAULT_SETTINGS, ...view.room.settings }, mulberry32(7));
    const mixedUnits = structuredClone(good);
    const q0 = mixedUnits.players[0].question;
    q0.bFormat = ["kgg", "g"].includes(q0.aFormat) ? "ml" : "g";
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: mixedUnits })).toContain("BAD_DECK");
    // 카드 단위를 바꿔치기 (숫자는 그대로, mL ↔ g)
    const swapped = structuredClone(good);
    const c0 = swapped.players[0].hand[0];
    c0.format = ["kgg", "g"].includes(c0.format) ? "ml" : "g";
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: swapped })).toContain("BAD_DECK");
    const ok = await teacher.rpc<any>("start_round", { p_room_id: room.room_id, p_payload: good });
    expect((await handSizes(ok.round_id)).every((h) => h.n === 5)).toBe(true);
  });

  it("가상 학생 10명이 들이·무게를 섞은 5장 모으기를 끝까지 해도 카드 오류가 없다", async () => {
    const { teacher, room } = await setupRoom("individual", 0, { handSize: 5, measure: "mixed", exchangeQuiz: true });
    await teacher.rpc("dev_add_bots", { p_room_id: room.room_id, p_count: 10 });
    const view = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const payload = buildStartPayload(view.players, { ...DEFAULT_SETTINGS, ...view.room.settings }, mulberry32(101));
    const units = new Set(payload.players.map((p) => (["kgg", "g"].includes(p.question.aFormat) ? "weight" : "volume")));
    expect(units.size).toBe(2);
    const start = await teacher.rpc<any>("start_round", { p_room_id: room.room_id, p_payload: payload });
    const total0 = await totalCards(start.round_id);
    let steps = 0;
    for (; steps < 1500; steps++) {
      await teacher.rpc("dev_bot_step", { p_room_id: room.room_id, p_accuracy: 0.8 });
      if (steps % 25 === 0) {
        const integ = await teacher.rpc<any>("check_card_integrity", { p_room_id: room.room_id });
        expect(integ.ok).toBe(true);
      }
      const [g] = await q(`select status from game_rounds where id = $1`, [start.round_id]);
      if (g.status === "finished") break;
    }
    const [g] = await q(`select status, finish_reason from game_rounds where id = $1`, [start.round_id]);
    expect(g.status).toBe("finished");
    expect(g.finish_reason).toBe("all_done");
    const [{ minted }] = await q(`select count(*)::int minted from cards where round_id = $1 and minted`, [start.round_id]);
    expect(await totalCards(start.round_id)).toBe(total0 + minted);
    // 끝난 학생의 손패는 모두 목표와 같은 양·같은 단위
    const wrong = await q(
      `select count(*)::int n from cards c join player_round_states s on s.player_id = c.owner_player_id and s.round_id = c.round_id
        where c.round_id = $1 and c.location = 'hand' and s.mission_completed and (c.value_ml <> s.target_ml or c.unit <> s.target_unit)`,
      [start.round_id],
    );
    expect(wrong[0].n).toBe(0);
    console.log(`5장 모으기: 가상 학생 10명, ${steps}걸음`);
  }, 300_000);

  it("교환 문제: 가위바위보에서 이겨도 문제를 맞혀야 상대 카드를 보고 가져올 수 있다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { handSize: 3, measure: "weight", exchangeQuiz: true });
    const start = await startRound(teacher, room.room_id, 7);
    const [a, b] = students;
    for (const s of students) expect((await solve(s, room.room_id)).correct).toBe(true);
    await a.rpc("request_match", { p_room_id: room.room_id });
    const mb = await b.rpc<any>("request_match", { p_room_id: room.room_id });
    expect(mb.status).toBe("matched");
    const matchId = mb.match_id;
    const av0 = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: matchId, p_rps_round: av0.match.rps_round, p_choice: "rock" });
    await b.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: matchId, p_rps_round: av0.match.rps_round, p_choice: "paper" });

    // 이긴 학생: 문제만 보이고(답은 없음), 상대 카드는 아직 가려져 있다
    let bv = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(bv.match.status).toBe("exchange");
    expect(bv.match.i_won).toBe(true);
    expect(bv.match.quiz_pending).toBe(true);
    expect(["to_g", "to_kgg"]).toContain(bv.match.quiz.kind);
    expect(bv.match.quiz.text).toMatch(/kg|g/);
    expect(bv.match.quiz.value).toBeUndefined();
    expect(bv.match.opponent.cards.every((x: any) => x.hidden)).toBe(true);
    // 진 학생에게는 문제가 보이지 않지만 '문제 푸는 중'은 알 수 있다
    const av = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(av.match.quiz).toBeNull();
    expect(av.match.quiz_pending).toBe(true);

    // 문제를 풀기 전에는 교환할 수 없다
    const [{ cid }] = await q(`select id cid from cards where owner_player_id = $1 and location = 'hand' limit 1`, [a.pid]);
    expect(await b.rpcErr("exchange_cards", {
      p_room_id: room.room_id, p_match_id: matchId, p_take_card: cid, p_give_card: bv.state.hand[0].id, p_request_id: crypto.randomUUID(),
    })).toContain("QUIZ_FIRST");
    // 진 학생은 문제를 풀 수 없다
    expect(await a.rpcErr("answer_exchange_quiz", { p_room_id: room.room_id, p_match_id: matchId, p_answer: 1 })).toContain("NOT_WINNER");

    // 틀리면 다시, 맞히면 상대 카드가 공개된다
    const [{ quiz }] = await q(`select exchange_quiz quiz from matches where id = $1`, [matchId]);
    const wrong = await b.rpc<any>("answer_exchange_quiz", { p_room_id: room.room_id, p_match_id: matchId, p_answer: quiz.value + 1 });
    expect(wrong.correct).toBe(false);
    bv = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(bv.match.quiz.wrong).toBe(1);
    const ok = await b.rpc<any>("answer_exchange_quiz", { p_room_id: room.room_id, p_match_id: matchId, p_answer: quiz.value });
    expect(ok.correct).toBe(true);
    bv = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(bv.match.quiz_pending).toBe(false);
    expect(bv.match.quiz).toBeNull();
    expect(bv.match.opponent.cards.every((x: any) => typeof x.value_ml === "number")).toBe(true);

    await b.rpc("exchange_cards", {
      p_room_id: room.room_id, p_match_id: matchId, p_take_card: bv.match.opponent.cards[0].id, p_give_card: bv.state.hand[0].id, p_request_id: crypto.randomUUID(),
    });
    const [ex] = await q(`select count(*)::int n from exchanges where match_id = $1`, [matchId]);
    expect(ex.n).toBe(1);
    expect((await handSizes(start.round_id)).every((h) => h.n === 3)).toBe(true);

    // 교환 문제를 끈 방은 바로 교환 (교사 설정)
    const off = await setupRoom("individual", 2, { handSize: 2, exchangeQuiz: false });
    await startRound(off.teacher, off.room.room_id, 8);
    for (const s of off.students) await solve(s, off.room.room_id);
    await off.students[0].rpc("request_match", { p_room_id: off.room.room_id });
    const m2 = await off.students[1].rpc<any>("request_match", { p_room_id: off.room.room_id });
    const r2 = (await off.students[0].rpc<any>("get_student_view", { p_room_id: off.room.room_id })).match.rps_round;
    await off.students[0].rpc("submit_choice", { p_room_id: off.room.room_id, p_match_id: m2.match_id, p_rps_round: r2, p_choice: "rock" });
    await off.students[1].rpc("submit_choice", { p_room_id: off.room.room_id, p_match_id: m2.match_id, p_rps_round: r2, p_choice: "paper" });
    const w2 = await off.students[1].rpc<any>("get_student_view", { p_room_id: off.room.room_id });
    expect(w2.match.quiz_pending).toBe(false);
    expect(w2.match.opponent.cards.every((x: any) => typeof x.value_ml === "number")).toBe(true);
    expect(w2.room.settings.exchangeQuiz).toBe(false);
  });
});

/** 관리자 권한으로 학생 손패를 목표 카드(같은 양·같은 단위)로 채운다. 카드 수는 그대로(맞바꿈). */
async function giveFullHand(roundId: string, pid: string) {
  const [{ target_ml, target_unit }] = await q(`select target_ml, target_unit from player_round_states where round_id = $1 and player_id = $2`, [roundId, pid]);
  const client = await db().connect();
  try {
    await client.query("begin");
    const mine = (
      await client.query(`select id, value_ml, unit from cards where round_id = $1 and owner_player_id = $2 and location = 'hand' order by id`, [roundId, pid])
    ).rows.filter((c) => !(c.value_ml === target_ml && c.unit === target_unit));
    const pool = (
      await client.query(
        `select id, owner_player_id, location from cards
          where round_id = $1 and value_ml = $2 and unit = $3 and location in ('hand', 'supply')
            and coalesce(owner_player_id::text, '') <> $4 and not is_protected limit $5`,
        [roundId, target_ml, target_unit, pid, mine.length],
      )
    ).rows;
    expect(pool.length).toBe(mine.length);
    for (let i = 0; i < mine.length; i++) {
      await client.query(`update cards set owner_player_id = $1, location = $2, is_protected = false where id = $3`, [pool[i].owner_player_id, pool[i].location, mine[i].id]);
      await client.query(`update cards set owner_player_id = $1, location = 'hand', is_protected = false where id = $2`, [pid, pool[i].id]);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

/** a·b를 매칭해 b가 이기게 한다 (a: 가위, b: 바위). match id 반환 */
async function bWins(a: Actor, b: Actor, roomId: string) {
  await a.rpc("request_match", { p_room_id: roomId });
  const m = await b.rpc<any>("request_match", { p_room_id: roomId });
  expect(m.status).toBe("matched");
  const bv = await b.rpc<any>("get_student_view", { p_room_id: roomId });
  await a.rpc("submit_choice", { p_room_id: roomId, p_match_id: m.match_id, p_rps_round: bv.match.rps_round, p_choice: "scissors" });
  await b.rpc("submit_choice", { p_room_id: roomId, p_match_id: m.match_id, p_rps_round: bv.match.rps_round, p_choice: "rock" });
  return m.match_id as string;
}

describe("여러 라운드 (같은 방)", () => {
  it("1라운드 → 2라운드: 이전 라운드 카드가 섞이지 않고 교환·보호·미션 완료까지 진행된다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { computerFill: false, exchangeQuiz: true });
    const [a, b] = students;
    const rid = room.room_id;

    // ---- 1라운드 (2장) ----
    const r1 = await startRound(teacher, rid, 11);
    for (const s of students) expect((await solve(s, rid)).correct).toBe(true);
    await giveFullHand(r1.round_id, a.pid);
    const a1 = await a.rpc<any>("get_student_view", { p_room_id: rid });
    await a.rpc("set_protect", { p_room_id: rid, p_card_id: a1.state.hand[0].id, p_protect: true });
    await teacher.rpc("end_round", { p_room_id: rid });
    // 끝난 라운드의 카드는 결과 보기용으로 손패에 남지만 보호 표시는 지워진다
    const [{ n: r1Hand }] = await q(`select count(*)::int n from cards where round_id = $1 and location = 'hand'`, [r1.round_id]);
    expect(r1Hand).toBe(4);
    const [{ n: r1Prot }] = await q(`select count(*)::int n from cards where round_id = $1 and is_protected`, [r1.round_id]);
    expect(r1Prot).toBe(0);
    // 이전 버전 데이터처럼 끝난 라운드 카드에 보호 표시가 남아 있어도 새 라운드 보호와 충돌하지 않아야 한다
    await q(`update cards set is_protected = true where id = (select id from cards where round_id = $1 and owner_player_id = $2 limit 1)`, [r1.round_id, a.pid]);

    // ---- 2라운드 (3장으로 설정 변경) ----
    await teacher.rpc("update_room", { p_room_id: rid, p_name: null, p_mode: null, p_settings: { handSize: 3 } });
    await teacher.rpc("reset_to_lobby", { p_room_id: rid });
    const r2 = await startRound(teacher, rid, 12);
    expect(r2.round_no).toBe(2);
    expect((await handSizes(r2.round_id)).every((h) => h.n === 3)).toBe(true);

    // 진행 중에는 손패 수·문제 종류를 바꿀 수 없다
    const upd = await teacher.rpc<any>("update_room", { p_room_id: rid, p_name: null, p_mode: null, p_settings: { handSize: 5, measure: "weight" } });
    expect(upd.settings.handSize).toBe(3);
    expect(upd.settings.measure).toBe("volume");

    let av = await a.rpc<any>("get_student_view", { p_room_id: rid });
    expect(av.state.hand).toHaveLength(3);
    expect(av.state.hand_size).toBe(3);
    const r2Ids = new Set((await q(`select id from cards where round_id = $1`, [r2.round_id])).map((c) => c.id));
    expect(av.state.hand.every((c: any) => r2Ids.has(c.id))).toBe(true);
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: rid });
    expect(tv.players.every((p: any) => p.state.hand.length === 3)).toBe(true);
    const dv = await teacher.rpc<any>("get_display_view", { p_room_id: rid });
    expect(dv.room.handSize).toBe(3);

    // 교환: 문제를 맞힌 뒤에도 1라운드 카드로는 교환할 수 없다
    for (const s of students) expect((await solve(s, rid)).correct).toBe(true);
    const matchId = await bWins(a, b, rid);
    let bv = await b.rpc<any>("get_student_view", { p_room_id: rid });
    expect(bv.match.quiz_pending).toBe(true);
    expect(bv.match.opponent.cards).toHaveLength(3);
    expect(await b.rpcErr("answer_exchange_quiz", { p_room_id: rid, p_match_id: matchId, p_answer: null })).toContain("BAD_ANSWER");
    const [{ quiz }] = await q(`select exchange_quiz quiz from matches where id = $1`, [matchId]);
    expect((await b.rpc<any>("answer_exchange_quiz", { p_room_id: rid, p_match_id: matchId, p_answer: quiz.value })).correct).toBe(true);
    bv = await b.rpc<any>("get_student_view", { p_room_id: rid });
    expect(bv.match.opponent.cards).toHaveLength(3);
    const [oldA] = await q(`select id from cards where round_id = $1 and owner_player_id = $2 limit 1`, [r1.round_id, a.pid]);
    const [oldB] = await q(`select id from cards where round_id = $1 and owner_player_id = $2 limit 1`, [r1.round_id, b.pid]);
    expect(await b.rpcErr("exchange_cards", {
      p_room_id: rid, p_match_id: matchId, p_take_card: oldA.id, p_give_card: bv.state.hand[0].id, p_request_id: crypto.randomUUID(),
    })).toContain("CARD_NOT_FOUND");
    expect(await b.rpcErr("exchange_cards", {
      p_room_id: rid, p_match_id: matchId, p_take_card: bv.match.opponent.cards[0].id, p_give_card: oldB.id, p_request_id: crypto.randomUUID(),
    })).toContain("CARD_NOT_FOUND");
    await b.rpc("exchange_cards", {
      p_room_id: rid, p_match_id: matchId, p_take_card: bv.match.opponent.cards[0].id, p_give_card: bv.state.hand[0].id, p_request_id: crypto.randomUUID(),
    });
    expect((await handSizes(r2.round_id)).every((h) => h.n === 3)).toBe(true);
    // 1라운드 카드는 그대로
    expect((await handSizes(r1.round_id)).every((h) => h.n === 2)).toBe(true);

    // 보호: 1라운드 카드는 보호할 수 없고, 2라운드 카드는 보호할 수 있다
    await giveFullHand(r2.round_id, a.pid);
    expect(await a.rpcErr("set_protect", { p_room_id: rid, p_card_id: oldA.id, p_protect: true })).toContain("NOT_YOUR_CARD");
    av = await a.rpc<any>("get_student_view", { p_room_id: rid });
    await a.rpc("set_protect", { p_room_id: rid, p_card_id: av.state.hand[1].id, p_protect: true });
    av = await a.rpc<any>("get_student_view", { p_room_id: rid });
    expect(av.state.hand.filter((c: any) => c.protected)).toHaveLength(1);

    // 미션 완료: 2라운드 카드 3장만 센다
    const done = await a.rpc<any>("claim_mission", { p_room_id: rid });
    expect(done.ok).toBe(true);
    expect(done.seq).toBe(1);
    const dv2 = await teacher.rpc<any>("get_display_view", { p_room_id: rid });
    expect(dv2.players.find((p: any) => p.id === a.pid).matching).toBe(3);
    const integ = await teacher.rpc<any>("check_card_integrity", { p_room_id: rid });
    expect(integ.ok).toBe(true);
    // 1라운드 결과는 1라운드 카드 2장
    const res1 = await teacher.rpc<any>("get_results", { p_room_id: rid, p_round_id: r1.round_id });
    expect(res1.players.every((p: any) => p.final_cards.length === 2)).toBe(true);
  });

  it("늦게 들어온 학생은 방 설정이 아니라 진행 중인 라운드 설정을 따른다", async () => {
    const { teacher, room } = await setupRoom("individual", 2, { handSize: 3, measure: "weight" });
    const r = await startRound(teacher, room.room_id, 13);
    // 방 설정이 (이전 버전 등으로) 라운드와 달라져도
    await q(`update rooms set settings = settings || '{"measure":"volume","handSize":5}'::jsonb where id = $1`, [room.room_id]);
    const late = await actor();
    await late.rpc("join_room", { p_code: room.room_code, p_name: "늦은학생", p_number: 9, p_avatar: "cat" });
    const lv = await late.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(lv.state.hand).toHaveLength(3);
    expect(lv.state.target_unit).toBe("weight");
    expect(lv.state.hand.every((c: any) => ["kgg", "g"].includes(c.format))).toBe(true);
    expect((await handSizes(r.round_id)).every((h) => h.n === 3)).toBe(true);
  });
});

describe("리뷰 반영: 서버 검증·동시성", () => {
  it("교환 문제가 붙지 않은 이전 대결도 교환할 수 있고, NULL 답은 거절한다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { computerFill: false, exchangeQuiz: true });
    await startRound(teacher, room.room_id, 14);
    const [a, b] = students;
    for (const s of students) await solve(s, room.room_id);
    const matchId = await bWins(a, b, room.room_id);
    // 이전 버전에서 '교환' 단계로 들어간 대결처럼 만든다
    await q(`update matches set exchange_quiz = null, exchange_unlocked = false where id = $1`, [matchId]);
    const bv = await b.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(bv.match.quiz_pending).toBe(false);
    expect(bv.match.opponent.cards.every((x: any) => typeof x.value_ml === "number")).toBe(true);
    expect(await b.rpcErr("answer_exchange_quiz", { p_room_id: room.room_id, p_match_id: matchId, p_answer: null })).toContain("BAD_ANSWER");
    await b.rpc("exchange_cards", {
      p_room_id: room.room_id, p_match_id: matchId, p_take_card: bv.match.opponent.cards[0].id, p_give_card: bv.state.hand[0].id, p_request_id: crypto.randomUUID(),
    });
    const [ex] = await q(`select count(*)::int n from exchanges where match_id = $1`, [matchId]);
    expect(ex.n).toBe(1);
  });

  it("다른 학생의 보급 상자는 닫을 수 없고, 교사 보조 기능은 그 방 학생에게만 쓴다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2);
    const other = await setupRoom("individual", 1);
    const [a, b] = students;
    // 게임 전에는 힌트·보급 이용권을 줄 수 없다
    expect(await teacher.rpcErr("grant_hint", { p_room_id: room.room_id, p_player_id: a.pid })).toContain("NOT_PLAYING");
    expect(await teacher.rpcErr("grant_supply", { p_room_id: room.room_id, p_player_id: a.pid })).toContain("NOT_PLAYING");
    const r = await startRound(teacher, room.room_id, 15);
    const stranger = other.students[0].pid;
    expect(await teacher.rpcErr("grant_hint", { p_room_id: room.room_id, p_player_id: stranger })).toContain("PLAYER_NOT_FOUND");
    expect(await teacher.rpcErr("grant_supply", { p_room_id: room.room_id, p_player_id: stranger })).toContain("PLAYER_NOT_FOUND");
    expect(await teacher.rpcErr("cancel_player_match", { p_room_id: room.room_id, p_player_id: stranger })).toContain("PLAYER_NOT_FOUND");
    expect(await teacher.rpcErr("announce", { p_room_id: room.room_id, p_text: "안녕", p_player_id: stranger })).toContain("PLAYER_NOT_FOUND");
    expect(await teacher.rpcErr("clear_announcement", { p_room_id: room.room_id, p_player_id: stranger })).toContain("PLAYER_NOT_FOUND");
    const [{ msg }] = await q(`select teacher_message msg from players where id = $1`, [stranger]);
    expect(msg).toBeNull();

    // a가 보급 상자를 열어 카드 3장을 보는 중
    await solve(a, room.room_id);
    await solve(b, room.room_id);
    await teacher.rpc("grant_supply", { p_room_id: room.room_id, p_player_id: a.pid });
    await a.rpc("open_supply", { p_room_id: room.room_id });
    const [offer] = await q(`select id, question_value from supply_offers where round_id = $1 and player_id = $2`, [r.round_id, a.pid]);
    await a.rpc("answer_supply", { p_room_id: room.room_id, p_offer_id: offer.id, p_answer: offer.question_value });
    // b가 a의 상자 id로 닫기를 보내도 a의 카드는 그대로
    await b.rpc("close_supply", { p_room_id: room.room_id, p_offer_id: offer.id });
    const [{ status }] = await q(`select status from supply_offers where id = $1`, [offer.id]);
    expect(status).toBe("choosing");
    const [{ n }] = await q(`select count(*)::int n from cards where holder_ref = $1 and location = 'offer'`, [offer.id]);
    expect(n).toBe(3);
    // a는 닫을 수 있다
    await a.rpc("close_supply", { p_room_id: room.room_id, p_offer_id: offer.id });
    const [{ n: n2 }] = await q(`select count(*)::int n from cards where holder_ref = $1 and location = 'offer'`, [offer.id]);
    expect(n2).toBe(0);
    expect(await a.rpcErr("answer_supply", { p_room_id: room.room_id, p_offer_id: offer.id, p_answer: null })).toContain("OFFER_CLOSED");
  });

  it("일시정지 중 시간을 더해도 재개할 때 정지 시간이 두 번 더해지지 않는다", async () => {
    const { teacher, room } = await setupRoom("individual", 2);
    const r = await startRound(teacher, room.room_id, 16);
    await teacher.rpc("pause_round", { p_room_id: room.room_id });
    // 100초 전에 멈췄고, 멈출 때 50초가 남아 있었다 (지금 기준으로는 이미 지난 시각)
    await q(`update game_rounds set paused_at = now() - interval '100 seconds', ends_at = now() - interval '50 seconds' where id = $1`, [r.round_id]);
    await teacher.rpc("add_time", { p_room_id: room.room_id, p_seconds: 60 });
    await teacher.rpc("resume_round", { p_room_id: room.room_id });
    const [{ left }] = await q(`select extract(epoch from ends_at - now())::int as left from game_rounds where id = $1`, [r.round_id]);
    // 남은 시간 = 50초 + 60초
    expect(left).toBeGreaterThanOrEqual(105);
    expect(left).toBeLessThanOrEqual(111);
  });

  it("NULL 값으로 덱 검사를 건너뛸 수 없다", async () => {
    const { teacher, room } = await setupRoom("individual", 2);
    const view = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const good = buildStartPayload(view.players, { ...DEFAULT_SETTINGS, ...view.room.settings }, mulberry32(17));
    const noKind: any = structuredClone(good);
    noKind.players[0].question.kind = null;
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: noKind })).toContain("BAD_DECK");
    const noFormat: any = structuredClone(good);
    noFormat.players[0].hand[0].format = null;
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: noFormat })).toContain("BAD_DECK");
    const noHand: any = structuredClone(good);
    noHand.players[0].hand = null;
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: noHand })).toContain("BAD_DECK");
    const badReserve: any = structuredClone(good);
    badReserve.reserve[0].format = null;
    expect(await teacher.rpcErr("start_round", { p_room_id: room.room_id, p_payload: badReserve })).toContain("BAD_DECK");
    const ok = await teacher.rpc<any>("start_round", { p_room_id: room.room_id, p_payload: good });
    expect(ok.round_no).toBe(1);
  });
});

/** 학생 권한으로 SQL을 실행하는 별도 DB 연결 (두 연결의 실행 순서를 직접 맞추기 위해) */
async function studentConn(uid: string) {
  const c = new pg.Client({ connectionString: DB_URL });
  await c.connect();
  await c.query("begin");
  await c.query("set local role authenticated");
  await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: uid, role: "authenticated" })]);
  return c;
}

async function waitUntilBlocked(pid: number) {
  for (let i = 0; i < 100; i++) {
    const [r] = await q(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
    if (r?.wait_event_type === "Lock") return;
    await new Promise((res) => setTimeout(res, 50));
  }
  throw new Error("다른 연결이 잠금을 기다리지 않았어요");
}

describe("리뷰 3차: 방 정리·횟수 제한·잠금 순서·마감·기록 보존", () => {
  it("라운드가 진행 중이거나 끝난 방도 지우고, 만료 방이 있어도 새 방을 만든다", async () => {
    // 진행 중(손패 카드 보유) 방 삭제
    const a = await setupRoom("individual", 2);
    await startRound(a.teacher, a.room.room_id, 301);
    await a.teacher.rpc("delete_room", { p_room_id: a.room.room_id });
    expect(await q(`select 1 from rooms where id = $1`, [a.room.room_id])).toHaveLength(0);
    // 끝난 방이 만료되면 정리 함수로 지운다
    const b = await setupRoom("team", 4);
    await startRound(b.teacher, b.room.room_id, 302);
    await b.teacher.rpc("end_round", { p_room_id: b.room.room_id });
    await q(`update rooms set expires_at = now() - interval '1 day' where id = $1`, [b.room.room_id]);
    const [{ n }] = await q(`select public.cleanup_expired_rooms() n`);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(await q(`select 1 from rooms where id = $1`, [b.room.room_id])).toHaveLength(0);
    // 진행 중인 채로 만료된 방이 있어도 create_room 이 그 방을 정리하며 성공한다
    const c = await setupRoom("individual", 3);
    await startRound(c.teacher, c.room.room_id, 303);
    await q(`update rooms set expires_at = now() - interval '1 day' where id = $1`, [c.room.room_id]);
    const made = await c.teacher.rpc<any>("create_room", { p_name: "새 방", p_mode: "individual", p_settings: {} });
    expect(made.room_code).toMatch(/^\d{6}$/);
    expect(await q(`select 1 from rooms where id = $1`, [c.room.room_id])).toHaveLength(0);
  });

  it("실패한 조회·관리 키 시도도 횟수 제한에 남는다 (기기별 + 참여 코드별)", async () => {
    const { room } = await setupRoom("individual", 0);
    // 기기별: 틀린 키 10번 뒤에는 맞는 키도 막힌다
    const x = await actor();
    for (let i = 0; i < 10; i++) expect(await x.rpc("claim_room", { p_code: room.room_code, p_admin_key: "bad" + i })).toMatchObject({ code: "BAD_ADMIN_KEY" });
    expect(await x.rpc("claim_room", { p_code: room.room_code, p_admin_key: room.admin_key })).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    // 참여 코드별: 새 익명 사용자로 바꿔 가며 시도해도 같은 코드는 20번에서 막힌다
    const y = await actor();
    for (let i = 0; i < 10; i++) await y.rpc("claim_room", { p_code: room.room_code, p_admin_key: "bad" });
    const z = await actor();
    expect(await z.rpc("claim_room", { p_code: room.room_code, p_admin_key: room.admin_key })).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    // 없는 방 번호 훑기
    const w = await actor();
    for (let i = 0; i < 30; i++) expect(await w.rpc("peek_room", { p_code: String(100000 + i) })).toMatchObject({ ok: false });
    expect(await w.rpc("peek_room", { p_code: room.room_code })).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    const [hit] = await q(`select hits from rate_limits where key = $1`, ["peek:" + w.uid]);
    expect(hit.hits).toBeGreaterThan(30);
  });

  it("회수당한 학생의 복귀 하트비트와 같은 학생의 행동이 겹쳐도 교착 없이 복구된다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3, { reconnectGraceSec: 30 });
    const start = await startRound(teacher, room.room_id, 304);
    const [a, b] = students;
    await q(`update players set last_seen_at = now() - interval '2 minutes' where id = $1`, [a.pid]);
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await b.rpc("heartbeat", { p_room_id: room.room_id });
    const [st0] = await q(`select reclaimed from player_round_states where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    expect(st0.reclaimed).toBe(true);

    const hb = await studentConn(a.uid); // 연결 1: 복귀 하트비트
    const actConn = await studentConn(a.uid); // 연결 2: 같은 학생의 행동(오답 제출)
    try {
      // 연결 2가 먼저 방 잠금을 쥔다 (학생 행동 RPC 와 같은 순서: 방 잠금 → players 행)
      await actConn.query("select pg_advisory_xact_lock(hashtextextended($1::text, 7))", [room.room_id]);
      const hbPid = (await hb.query("select pg_backend_pid() pid")).rows[0].pid as number;
      const hbRun = hb.query("select public.heartbeat($1) r", [room.room_id]).then(
        (r) => ({ ok: true as const, r }),
        (e: Error) => ({ ok: false as const, e }),
      );
      await waitUntilBlocked(hbPid);
      // 예전 순서였다면 하트비트가 players 행을 쥔 채 방 잠금을 기다려, 여기서 교착(40P01)이 난다
      const act = await actConn.query("select public.submit_answer($1, null, null, 1) r", [room.room_id]);
      expect(act.rows[0].r.correct).toBe(false);
      await actConn.query("commit");
      const hbRes = await hbRun;
      expect(hbRes.ok).toBe(true);
      await hb.query("commit");
    } finally {
      await actConn.end().catch(() => undefined);
      await hb.end().catch(() => undefined);
    }
    const [st] = await q(`select reclaimed, phase from player_round_states where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    expect(st.reclaimed).toBe(false);
    expect(st.phase).toBe("idle");
    expect((await handSizes(start.round_id)).find((h) => h.owner_player_id === a.pid)?.n).toBe(2);
  });

  it("대결 마감이 지나면 tick 없이 직접 호출해도 선택·퀴즈 정답·교환을 받지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { computerFill: false, exchangeQuiz: true });
    const start = await startRound(teacher, room.room_id, 305);
    const [a, b] = students;
    for (const s of students) await solve(s, room.room_id);
    await a.rpc("request_match", { p_room_id: room.room_id });
    const m = await b.rpc<any>("request_match", { p_room_id: room.room_id });
    const mid = m.match_id as string;

    // 1) 가위바위보 선택 마감 뒤
    await q(`update matches set selection_deadline = now() - interval '2 seconds' where id = $1`, [mid]);
    const [before1] = await q(`select status, rps_round, selection_deadline from matches where id = $1`, [mid]);
    expect(await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: mid, p_rps_round: 1, p_choice: "rock" })).toMatchObject({ ok: false, code: "STALE" });
    const [after1] = await q(`select status, rps_round, selection_deadline from matches where id = $1`, [mid]);
    expect(after1).toEqual(before1);
    expect(await q(`select 1 from match_choices where match_id = $1`, [mid])).toHaveLength(0);

    // 2) a 승리 → 교환 문제. 마감 뒤 정답을 내도 열리지 않고 마감 시각이 다시 늘어나지 않는다
    await q(`update matches set selection_deadline = now() + interval '30 seconds' where id = $1`, [mid]);
    await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: mid, p_rps_round: 1, p_choice: "rock" });
    await b.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: mid, p_rps_round: 1, p_choice: "scissors" });
    const [mx] = await q(`select status, winner_id, exchange_quiz from matches where id = $1`, [mid]);
    expect(mx.status).toBe("exchange");
    expect(mx.winner_id).toBe(a.pid);
    await q(`update matches set exchange_deadline = now() - interval '2 seconds' where id = $1`, [mid]);
    const [before2] = await q(`select status, exchange_deadline, exchange_unlocked from matches where id = $1`, [mid]);
    const quiz = await a.rpc<any>("answer_exchange_quiz", { p_room_id: room.room_id, p_match_id: mid, p_answer: Number(mx.exchange_quiz.value) });
    expect(quiz).toMatchObject({ ok: false, correct: false, code: "EXCHANGE_CLOSED" });
    const [after2] = await q(`select status, exchange_deadline, exchange_unlocked from matches where id = $1`, [mid]);
    expect(after2).toEqual(before2);

    // 3) 교환도 거절, 카드 주인은 그대로
    await q(`update matches set exchange_unlocked = true where id = $1`, [mid]);
    const cardsBefore = await q(`select id, owner_player_id, location from cards where round_id = $1 order by id`, [start.round_id]);
    const mine = cardsBefore.find((c) => c.owner_player_id === a.pid)!;
    const theirs = cardsBefore.find((c) => c.owner_player_id === b.pid)!;
    const ex = await a.rpc<any>("exchange_cards", { p_room_id: room.room_id, p_match_id: mid, p_take_card: theirs.id, p_give_card: mine.id, p_request_id: crypto.randomUUID() });
    expect(ex).toMatchObject({ ok: false, code: "EXCHANGE_CLOSED" });
    expect(await q(`select id, owner_player_id, location from cards where round_id = $1 order by id`, [start.round_id])).toEqual(cardsBefore);
    expect(await q(`select 1 from exchanges where match_id = $1`, [mid])).toHaveLength(0);
    // 시간 초과 처리는 정비(tick)가 규칙대로 한다
    await a.rpc("tick", { p_room_id: room.room_id });
    const [done] = await q(`select status, result from matches where id = $1`, [mid]);
    expect(done).toMatchObject({ status: "finished", result: "exchange_timeout" });
  });

  it("1판 결과(모둠·소속·승리 모둠)는 모둠 재편성·방식 변경·2판 진행 뒤에도 그대로다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4);
    const r1 = await startRound(teacher, room.room_id, 306); // 1모둠 [0,1], 2모둠 [2,3]
    const [s1, s2, s3, s4] = students;
    // 1모둠 두 명이 완료 → 1모둠 승리 (완료 처리는 서버 내부 판정 함수로)
    await q(`update player_round_states set mission_completed = true, completed_at = now(), phase = 'done' where round_id = $1 and player_id = any($2)`, [r1.round_id, [s1.pid, s2.pid]]);
    await q(`select public._check_victory($1, $2)`, [r1.round_id, s2.pid]);
    await teacher.rpc("end_round", { p_room_id: room.room_id });
    const res1a = await teacher.rpc<any>("get_results", { p_room_id: room.room_id, p_round_id: r1.round_id });
    const team1 = res1a.teams.find((t: any) => t.name === "1모둠");
    expect(res1a.room.mode).toBe("team");
    expect(res1a.round.winner_team_id).toBe(team1.id);

    // 모둠 재편성(이름도 바꿈) → 개인전으로 변경 → 2판 진행
    await teacher.rpc("set_teams", {
      p_room_id: room.room_id,
      p_teams: [
        { name: "새1", avatar: "fox", color: "#805438", player_ids: [s1.pid, s3.pid] },
        { name: "새2", avatar: "fox", color: "#805438", player_ids: [s2.pid, s4.pid] },
      ],
    });
    await teacher.rpc("update_room", { p_room_id: room.room_id, p_name: "테스트 산장", p_mode: "individual", p_settings: {} });
    const r2 = await startRound(teacher, room.room_id, 307);
    await teacher.rpc("end_round", { p_room_id: room.room_id });

    const res1 = await teacher.rpc<any>("get_results", { p_room_id: room.room_id, p_round_id: r1.round_id });
    expect(res1).toEqual(res1a); // 한 글자도 바뀌지 않는다
    const teamOf = (res: any, pid: string) => res.players.find((p: any) => p.id === pid).team_id;
    expect(teamOf(res1, s1.pid)).toBe(teamOf(res1, s2.pid));
    expect(teamOf(res1, s3.pid)).toBe(teamOf(res1, s4.pid));
    expect(res1.teams.map((t: any) => t.name)).toEqual(["1모둠", "2모둠"]);

    const res2 = await teacher.rpc<any>("get_results", { p_room_id: room.room_id, p_round_id: r2.round_id });
    expect(res2.room.mode).toBe("individual");
    expect(res2.teams).toEqual([]);
    expect(res2.players.every((p: any) => p.team_id === null)).toBe(true);
    // 게임 중에는 모둠 이동 불가
    await teacher.rpc("update_room", { p_room_id: room.room_id, p_name: "테스트 산장", p_mode: "team", p_settings: {} });
    await startRound(teacher, room.room_id, 308);
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    expect(await teacher.rpcErr("move_player", { p_room_id: room.room_id, p_player_id: s1.pid, p_team_id: tv.teams[1].id })).toContain("IN_PROGRESS");
  });

  it("오래 멈췄다 재개해도 멈춤 전 접속 중이던 학생의 카드를 회수하지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3, { reconnectGraceSec: 30 });
    const start = await startRound(teacher, room.room_id, 309);
    await teacher.rpc("pause_round", { p_room_id: room.room_id });
    // 3분 동안 멈춤. 학생 기기는 멈춤 직전까지 접속해 있다가 잠들었다고 가정
    await q(`update game_rounds set paused_at = now() - interval '3 minutes' where id = $1`, [start.round_id]);
    await q(`update players set last_seen_at = now() - interval '3 minutes 5 seconds' where room_id = $1`, [room.room_id]);
    await teacher.rpc("resume_round", { p_room_id: room.room_id });
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await students[0].rpc("tick", { p_room_id: room.room_id });
    const rows = await q(`select reclaimed from player_round_states where round_id = $1`, [start.round_id]);
    expect(rows.every((r) => r.reclaimed === false)).toBe(true);
  });

  it("다른 기기 인계는 재접속 유예 시간이 지난 뒤에만 된다", async () => {
    const { room, students } = await setupRoom("individual", 1);
    const other = await actor();
    const args = { p_code: room.room_code, p_name: "학생1", p_number: 1, p_avatar: "fox" };
    await q(`update players set last_seen_at = now() - interval '40 seconds' where id = $1`, [students[0].pid]);
    expect(await other.rpc("join_room", args)).toMatchObject({ ok: false, code: "TAKEOVER_WAIT" });
    await q(`update players set last_seen_at = now() - interval '100 seconds' where id = $1`, [students[0].pid]);
    expect((await other.rpc<any>("join_room", args)).player_id).toBe(students[0].pid);
  });

  it("연결이 끊겨 회수될 때 열린 보급 상자를 닫고, 마지막 모둠원이 나가면 모둠 승리를 판정한다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4, { reconnectGraceSec: 30 });
    const start = await startRound(teacher, room.room_id, 310);
    const [s1, s2, s3] = students;
    // s3: 교사 이용권으로 보급 상자를 연 채 연결 끊김
    await solve(s3, room.room_id);
    await teacher.rpc("grant_supply", { p_room_id: room.room_id, p_player_id: s3.pid });
    await s3.rpc("open_supply", { p_room_id: room.room_id });
    await q(`update players set last_seen_at = now() - interval '2 minutes' where id = $1`, [s3.pid]);
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await s1.rpc("tick", { p_room_id: room.room_id });
    const offers = await q(`select status from supply_offers where round_id = $1 and player_id = $2`, [start.round_id, s3.pid]);
    expect(offers.map((o) => o.status)).toEqual(["cancelled"]);
    expect(await q(`select 1 from cards where round_id = $1 and location = 'offer'`, [start.round_id])).toHaveLength(0);
    // 1모둠: s1 완료, s2 퇴장 → 남은 모둠원이 모두 완료했으므로 1모둠 승리
    await q(`update player_round_states set mission_completed = true, completed_at = now(), phase = 'done' where round_id = $1 and player_id = $2`, [start.round_id, s1.pid]);
    await s2.rpc("leave_room", { p_room_id: room.room_id });
    const [g] = await q(`select winner_team_id, teams from game_rounds where id = $1`, [start.round_id]);
    expect(g.winner_team_id).toBe(g.teams[0].id);
  });

  it("일반 보급이 꺼져 있어도 마지막 학생·교사 이용권이면 보급 상자를 쓸 수 있다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { supplyEnabled: false, computerFill: false });
    await startRound(teacher, room.room_id, 311);
    const [a, b] = students;
    await solve(a, room.room_id);
    const v0 = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v0.state.supply.eligible).toBe(false);
    await teacher.rpc("grant_supply", { p_room_id: room.room_id, p_player_id: a.pid });
    const v1 = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v1.state.supply).toMatchObject({ eligible: true, reason: "teacher" });
    // b가 나가면 a는 상대가 없는 마지막 학생 → 이용권이 없어도 열린다
    await q(`update player_round_states set supply_tokens = 0 where player_id = $1`, [a.pid]);
    await b.rpc("leave_room", { p_room_id: room.room_id });
    const v2 = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    expect(v2.state.supply).toMatchObject({ eligible: true, reason: "stall" });
    expect(v2.room.settings.supplyEnabled).toBe(false);
    expect((await a.rpc<any>("open_supply", { p_room_id: room.room_id })).ok).toBe(true);
  });

  it("가상 학생을 내보낸 뒤 다시 추가해도 번호·이름이 겹치지 않는다", async () => {
    const { teacher, room } = await setupRoom("individual", 0);
    await teacher.rpc("dev_add_bots", { p_room_id: room.room_id, p_count: 3 });
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    await teacher.rpc("kick_player", { p_room_id: room.room_id, p_player_id: tv.players[1].id });
    await teacher.rpc("dev_add_bots", { p_room_id: room.room_id, p_count: 2 });
    const rows = await q(`select student_number from players where room_id = $1 and status = 'active' order by 1`, [room.room_id]);
    expect(rows.map((r) => r.student_number)).toEqual([1, 3, 4, 5]);
  });
});

describe("리뷰 4차: 모둠 수·퇴장 정리·결과 보존·승리 재판정·입장 횟수 제한", () => {
  it("모둠은 40개까지 만들 수 있다 (25명 이상 2인 모둠)", async () => {
    const { teacher, room } = await setupRoom("team", 0);
    const teams = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `${i + 1}모둠`, avatar: "fox", color: "#805438", player_ids: [] }));
    expect(await teacher.rpc("set_teams", { p_room_id: room.room_id, p_teams: teams(20) })).toMatchObject({ ok: true });
    expect((await q(`select count(*)::int n from teams where room_id = $1`, [room.room_id]))[0].n).toBe(20);
    expect(await teacher.rpcErr("set_teams", { p_room_id: room.room_id, p_teams: teams(41) })).toContain("BAD_TEAMS");
  });

  it("친구를 찾던 중 강퇴된 학생은 대기에서 빠지고 다시 매칭되지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { computerFill: false });
    const start = await startRound(teacher, room.room_id, 401);
    const [a, b] = students;
    await solve(a, room.room_id);
    await solve(b, room.room_id);
    expect((await a.rpc<any>("request_match", { p_room_id: room.room_id })).status).toBe("searching");
    await teacher.rpc("kick_player", { p_room_id: room.room_id, p_player_id: a.pid });
    const [sa] = await q(`select phase, searching_since from player_round_states where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    expect(sa).toMatchObject({ phase: "idle", searching_since: null });
    // 정리 전 상태(대기 중으로 남은 강퇴 학생)를 만들어도 정비가 그 학생을 매칭 요청자로 쓰지 않는다
    await q(`update player_round_states set phase = 'searching', searching_since = now() - interval '30 seconds' where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    expect((await b.rpc<any>("request_match", { p_room_id: room.room_id })).status).toBe("searching");
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await b.rpc("tick", { p_room_id: room.room_id });
    expect(await q(`select 1 from matches where round_id = $1 and (player_a_id = $2 or player_b_id = $2)`, [start.round_id, a.pid])).toHaveLength(0);
  });

  it("복귀 하트비트가 방 잠금을 기다리는 사이 강퇴되면 카드를 돌려주지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3, { reconnectGraceSec: 30 });
    const start = await startRound(teacher, room.room_id, 402);
    const [a, b] = students;
    await q(`update players set last_seen_at = now() - interval '2 minutes' where id = $1`, [a.pid]);
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await b.rpc("heartbeat", { p_room_id: room.room_id });
    expect((await q(`select reclaimed from player_round_states where round_id = $1 and player_id = $2`, [start.round_id, a.pid]))[0].reclaimed).toBe(true);

    const kickConn = await studentConn(teacher.uid); // 연결 1: 교사가 방 잠금을 쥔 채 강퇴
    const hb = await studentConn(a.uid); // 연결 2: a의 복귀 하트비트
    try {
      await kickConn.query("select pg_advisory_xact_lock(hashtextextended($1::text, 7))", [room.room_id]);
      const hbPid = (await hb.query("select pg_backend_pid() pid")).rows[0].pid as number;
      const hbRun = hb.query("select public.heartbeat($1) r", [room.room_id]).then(
        (r) => ({ ok: true as const, r }),
        (e: Error) => ({ ok: false as const, e }),
      );
      await waitUntilBlocked(hbPid);
      await kickConn.query("select public.kick_player($1, $2)", [room.room_id, a.pid]);
      await kickConn.query("commit");
      const hbRes = await hbRun;
      expect(hbRes.ok).toBe(false);
      if (!hbRes.ok) expect(hbRes.e.message).toContain("KICKED");
      await hb.query("rollback");
    } finally {
      await kickConn.end().catch(() => undefined);
      await hb.end().catch(() => undefined);
    }
    expect((await handSizes(start.round_id)).find((h) => h.owner_player_id === a.pid)).toBeUndefined();
  });

  it("끝난 라운드에서 퇴장·강퇴해도 그 라운드의 최종 카드·참여 상태·모둠 순위 재료가 바뀌지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4);
    const r1 = await startRound(teacher, room.room_id, 403);
    const [s1, s2, s3] = students;
    await teacher.rpc("end_round", { p_room_id: room.room_id });
    const before = await teacher.rpc<any>("get_results", { p_room_id: room.room_id, p_round_id: r1.round_id });
    expect(before.players.every((p: any) => p.status === "active" && p.final_cards.length === 2)).toBe(true);
    await teacher.rpc("kick_player", { p_room_id: room.room_id, p_player_id: s1.pid });
    await s2.rpc("leave_room", { p_room_id: room.room_id });
    expect((await handSizes(r1.round_id)).map((h) => h.n)).toEqual([2, 2, 2, 2]);
    const after = await teacher.rpc<any>("get_results", { p_room_id: room.room_id, p_round_id: r1.round_id });
    expect(after).toEqual(before);
    // 진행 중인 라운드에서 나간 학생은 그 라운드 결과에 「나감」으로 남는다
    const r2 = await startRound(teacher, room.room_id, 404);
    await s3.rpc("leave_room", { p_room_id: room.room_id });
    await teacher.rpc("end_round", { p_room_id: room.room_id });
    const res2 = await teacher.rpc<any>("get_results", { p_room_id: room.room_id, p_round_id: r2.round_id });
    expect(res2.players.find((p: any) => p.id === s3.pid).status).toBe("left");
  });

  it("멈춘 동안 퇴장·강퇴로 모둠이 완성되면 재개할 때 승리를 판정한다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4, { endOnFirstWin: true });
    const start = await startRound(teacher, room.room_id, 405); // 1모둠 [s1, s2]
    const [s1, s2] = students;
    await q(`update player_round_states set mission_completed = true, completed_at = now(), phase = 'done' where round_id = $1 and player_id = $2`, [start.round_id, s1.pid]);
    await teacher.rpc("pause_round", { p_room_id: room.room_id });
    await teacher.rpc("kick_player", { p_room_id: room.room_id, p_player_id: s2.pid });
    expect((await q(`select winner_team_id from game_rounds where id = $1`, [start.round_id]))[0].winner_team_id).toBeNull();
    await teacher.rpc("resume_round", { p_room_id: room.room_id });
    const [g] = await q(`select winner_team_id, teams, status, finish_reason from game_rounds where id = $1`, [start.round_id]);
    expect(g.winner_team_id).toBe(g.teams[0].id);
    expect(g).toMatchObject({ status: "finished", finish_reason: "first_win" });
  });

  it("게임 중 바꾼 승리 규칙은 진행 중인 라운드에 반영되고, 완료 판정도 그 규칙을 따른다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4, { teamWinRule: "ratio", endOnFirstWin: false });
    const start = await startRound(teacher, room.room_id, 406);
    const [s1, s2] = students;
    await teacher.rpc("update_room", { p_room_id: room.room_id, p_name: "테스트 산장", p_mode: "team", p_settings: { teamWinRule: "all", endOnFirstWin: true } });
    const [g0] = await q(`select settings from game_rounds where id = $1`, [start.round_id]);
    expect(g0.settings).toMatchObject({ teamWinRule: "all", endOnFirstWin: true, handSize: 2 });
    await q(`update player_round_states set mission_completed = true, completed_at = now(), phase = 'done' where round_id = $1 and player_id = any($2)`, [start.round_id, [s1.pid, s2.pid]]);
    await q(`select public._check_victory($1, $2)`, [start.round_id, s2.pid]);
    const [g] = await q(`select winner_team_id, teams, status, finish_reason from game_rounds where id = $1`, [start.round_id]);
    expect(g.winner_team_id).toBe(g.teams[0].id);
    expect(g).toMatchObject({ status: "finished", finish_reason: "first_win" });
  });

  it("입장 거절(이름 중복 등)도 횟수 제한에 남는다", async () => {
    const { room } = await setupRoom("individual", 1);
    const x = await actor();
    const args = { p_code: room.room_code, p_name: "학생1", p_number: 1, p_avatar: "fox" };
    for (let i = 0; i < 12; i++) expect(await x.rpc("join_room", args)).toMatchObject({ ok: false, code: "NAME_TAKEN" });
    expect(await x.rpc("join_room", { ...args, p_name: "새친구", p_number: 2 })).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    const [hit] = await q(`select hits from rate_limits where key = $1`, ["join:" + x.uid]);
    expect(hit.hits).toBeGreaterThan(12);
    // 이름·아바타 검사도 예외가 아니라 {ok:false}
    const y = await actor();
    expect(await y.rpc("join_room", { ...args, p_name: "", p_number: null })).toMatchObject({ ok: false, code: "NAME_REQUIRED" });
    expect(await y.rpc("join_room", { ...args, p_name: "새친구", p_number: 2, p_avatar: "dragon" })).toMatchObject({ ok: false, code: "BAD_AVATAR" });
  });

  it("보급 상자를 열어 둔 채 미션을 완료하면 상자를 닫고 카드를 보급 더미로 돌린다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3);
    const start = await startRound(teacher, room.room_id, 407);
    const [a] = students;
    await solve(a, room.room_id);
    await teacher.rpc("grant_supply", { p_room_id: room.room_id, p_player_id: a.pid });
    await a.rpc("open_supply", { p_room_id: room.room_id });
    const v = await a.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const [{ question_value }] = await q(`select question_value from supply_offers where id = $1`, [v.state.offer.id]);
    expect((await a.rpc<any>("answer_supply", { p_room_id: room.room_id, p_offer_id: v.state.offer.id, p_answer: question_value })).correct).toBe(true);
    expect(await q(`select 1 from cards where round_id = $1 and location = 'offer'`, [start.round_id])).not.toHaveLength(0);
    const total = await totalCards(start.round_id);
    await giveFullHand(start.round_id, a.pid);
    expect((await a.rpc<any>("claim_mission", { p_room_id: room.room_id })).ok).toBe(true);
    expect(await q(`select 1 from cards where round_id = $1 and location = 'offer'`, [start.round_id])).toHaveLength(0);
    expect((await q(`select status from supply_offers where id = $1`, [v.state.offer.id]))[0].status).toBe("cancelled");
    expect(await totalCards(start.round_id)).toBe(total);
  });

  it("게임 중 보호 기능을 끄면 보호가 풀리고, 보호 해제 요청은 꺼져 있어도 받는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 3);
    const start = await startRound(teacher, room.room_id, 408);
    const [a] = students;
    await solve(a, room.room_id);
    await giveFullHand(start.round_id, a.pid);
    const [card] = await q(`select id from cards where round_id = $1 and owner_player_id = $2 and location = 'hand' limit 1`, [start.round_id, a.pid]);
    await a.rpc("set_protect", { p_room_id: room.room_id, p_card_id: card.id, p_protect: true });
    await teacher.rpc("update_room", { p_room_id: room.room_id, p_name: "테스트 산장", p_mode: "individual", p_settings: { protectEnabled: false } });
    expect((await q(`select is_protected from cards where id = $1`, [card.id]))[0].is_protected).toBe(false);
    expect(await a.rpc("set_protect", { p_room_id: room.room_id, p_card_id: card.id, p_protect: false })).toMatchObject({ ok: true });
    expect(await a.rpcErr("set_protect", { p_room_id: room.room_id, p_card_id: card.id, p_protect: true })).toContain("PROTECT_OFF");
  });
});

describe("리뷰 5차: 종료 스냅샷·away 순위·승리 규칙 변경·잠금·힌트·봇 마감·늦은 참여·경계값", () => {
  it("라운드 종료 뒤 퇴장·강퇴·모둠 재편성·방식 변경을 해도 학생·전자칠판 종료 화면이 변하지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4);
    const start = await startRound(teacher, room.room_id, 501); // 1모둠 [s1,s2], 2모둠 [s3,s4]
    const [s1, s2, s3, s4] = students;
    await q(`update player_round_states set mission_completed = true, completed_at = now(), completion_seq = 1, phase = 'done' where round_id = $1 and player_id = $2`, [start.round_id, s1.pid]);
    await q(`update player_round_states set mission_completed = true, completed_at = now() + interval '1 second', completion_seq = 2, phase = 'done' where round_id = $1 and player_id = $2`, [start.round_id, s2.pid]);
    await q(`select public._check_victory($1, $2)`, [start.round_id, s2.pid]);
    await teacher.rpc("end_round", { p_room_id: room.room_id });

    const svBefore = await s3.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const dvBefore = await teacher.rpc<any>("get_display_view", { p_room_id: room.room_id });
    expect(svBefore.board.finishers.map((f: any) => f.id)).toEqual([s1.pid, s2.pid]);
    expect(dvBefore.room.mode).toBe("team");
    expect(dvBefore.players).toHaveLength(4);

    // 1등 강퇴, 2등 퇴장, 모둠 재편성, 개인전으로 변경
    await teacher.rpc("kick_player", { p_room_id: room.room_id, p_player_id: s1.pid });
    await s2.rpc("leave_room", { p_room_id: room.room_id });
    await teacher.rpc("set_teams", {
      p_room_id: room.room_id,
      p_teams: [{ name: "새모둠", avatar: "cat", color: "#111111", player_ids: [s3.pid, s4.pid] }],
    });
    await teacher.rpc("update_room", { p_room_id: room.room_id, p_name: "테스트 산장", p_mode: "individual", p_settings: { teamWinRule: "ratio" } });

    const svAfter = await s3.rpc<any>("get_student_view", { p_room_id: room.room_id });
    const dvAfter = await teacher.rpc<any>("get_display_view", { p_room_id: room.room_id });
    expect(svAfter.room.mode).toBe("team");
    expect(svAfter.team?.name).toBe("2모둠");
    expect(svAfter.board.finishers.map((f: any) => f.id)).toEqual([s1.pid, s2.pid]);
    expect(svAfter.board.teams.map((t: any) => t.name)).toEqual(["1모둠", "2모둠"]);
    expect(svAfter.board.winner_team_id).toBe(svBefore.board.winner_team_id);

    expect(dvAfter.room.mode).toBe("team");
    expect(dvAfter.teams.map((t: any) => t.name)).toEqual(["1모둠", "2모둠"]);
    expect(dvAfter.players).toHaveLength(4);
    expect(dvAfter.round.winner_team_id).toBe(dvBefore.round.winner_team_id);

    // 교사 최근 기록에는 강퇴·퇴장된 학생 이름도 남는다
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const kickedEvt = tv.events.find((e: any) => e.type === "kicked" && e.player_id === s1.pid);
    const leftEvt = tv.events.find((e: any) => e.type === "left" && e.player_id === s2.pid);
    expect(kickedEvt?.player_name).toBe("학생1");
    expect(leftEvt?.player_name).toBe("학생2");
  });

  it("away(카드 회수) 학생 정보가 결과와 전자칠판에 그대로 반영되어 서버 우승 판정과 일치한다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4, { reconnectGraceSec: 30 });
    const start = await startRound(teacher, room.room_id, 502); // 1모둠 [s1, s2], 2모둠 [s3, s4]
    const [s1, s2, s3] = students;
    // s2 연결 끊김 → 카드 회수(away)
    await q(`update players set last_seen_at = now() - interval '2 minutes' where id = $1`, [s2.pid]);
    await q(`update rooms set last_maintained_at = null where id = $1`, [room.room_id]);
    await s3.rpc("tick", { p_room_id: room.room_id });
    // s1 완료 → 1모둠 우승
    await q(`update player_round_states set mission_completed = true, completed_at = now(), completion_seq = 1, phase = 'done' where round_id = $1 and player_id = $2`, [start.round_id, s1.pid]);
    await q(`select public._check_victory($1, $2)`, [start.round_id, s1.pid]);
    await teacher.rpc("end_round", { p_room_id: room.room_id });

    const res = await teacher.rpc<any>("get_results", { p_room_id: room.room_id, p_round_id: start.round_id });
    const p2 = res.players.find((p: any) => p.id === s2.pid);
    expect(p2.state.phase).toBe("away");
    expect(p2.state.reclaimed).toBe(true);
    const dv = await teacher.rpc<any>("get_display_view", { p_room_id: room.room_id });
    const m2 = dv.teams[0].members.find((m: any) => m.id === s2.pid);
    expect(m2.away).toBe(true);
  });

  it("게임 중 teamWinRule을 ratio로 바꾸면 winner_team_id를 비우고, endOnFirstWin을 켜면 기존 1등으로 즉시 종료한다", async () => {
    const { teacher, room, students } = await setupRoom("team", 4, { teamWinRule: "all", endOnFirstWin: false });
    const start = await startRound(teacher, room.room_id, 503);
    const [s1, s2] = students;
    await q(`update player_round_states set mission_completed = true, completed_at = now(), phase = 'done' where round_id = $1 and player_id = any($2)`, [start.round_id, [s1.pid, s2.pid]]);
    await q(`select public._check_victory($1, $2)`, [start.round_id, s2.pid]);
    expect((await q(`select winner_team_id from game_rounds where id = $1`, [start.round_id]))[0].winner_team_id).not.toBeNull();

    // all → ratio: 기존 winner_team_id 초기화
    await teacher.rpc("update_room", { p_room_id: room.room_id, p_name: "테스트 산장", p_mode: "team", p_settings: { teamWinRule: "ratio" } });
    expect((await q(`select winner_team_id from game_rounds where id = $1`, [start.round_id]))[0].winner_team_id).toBeNull();

    // ratio → all + endOnFirstWin=true: 이미 완료한 1모둠으로 즉시 first_win 종료
    await teacher.rpc("update_room", { p_room_id: room.room_id, p_name: "테스트 산장", p_mode: "team", p_settings: { teamWinRule: "all", endOnFirstWin: true } });
    const [g] = await q(`select status, finish_reason, winner_team_id from game_rounds where id = $1`, [start.round_id]);
    expect(g.status).toBe("finished");
    expect(g.finish_reason).toBe("first_win");
    expect(g.winner_team_id).not.toBeNull();

    // 개인전: 이미 1등이 나온 상태에서 endOnFirstWin=true로 켜면 즉시 종료
    const ind = await setupRoom("individual", 2, { endOnFirstWin: false });
    const rInd = await startRound(ind.teacher, ind.room.room_id, 504);
    await q(`update player_round_states set mission_completed = true, completed_at = now(), phase = 'done' where round_id = $1 and player_id = $2`, [rInd.round_id, ind.students[0].pid]);
    await q(`select public._check_victory($1, $2)`, [rInd.round_id, ind.students[0].pid]);
    await ind.teacher.rpc("update_room", { p_room_id: ind.room.room_id, p_name: "테스트 산장", p_mode: "individual", p_settings: { endOnFirstWin: true } });
    const [gInd] = await q(`select status, finish_reason from game_rounds where id = $1`, [rInd.round_id]);
    expect(gInd).toMatchObject({ status: "finished", finish_reason: "first_win" });
  });

  it("delete_room은 방 잠금을 얻은 뒤 삭제해 하트비트와 교착되지 않고, 만료 방은 claim_room으로 가져올 수 없다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2);
    await startRound(teacher, room.room_id, 505);
    const [a] = students;

    // 만료된 방은 claim_room 거절
    const expired = await setupRoom("individual", 0);
    await q(`update rooms set expires_at = now() - interval '1 minute' where id = $1`, [expired.room.room_id]);
    const other = await actor();
    expect(await other.rpc("claim_room", { p_code: expired.room.room_code, p_admin_key: expired.room.admin_key })).toMatchObject({ ok: false, code: "BAD_ADMIN_KEY" });

    // 하트비트 내부 작업(players 행 잠금 → _try_maintain)과 delete_room을 겹쳐 실행해도 교착(40P01) 없이 끝난다
    const hbConn = new pg.Client({ connectionString: DB_URL });
    await hbConn.connect();
    const delConn = await studentConn(teacher.uid);
    try {
      await hbConn.query("begin");
      await hbConn.query("update public.players set last_seen_at = now() where id = $1", [a.pid]);
      const delPid = (await delConn.query("select pg_backend_pid() pid")).rows[0].pid as number;
      const delRun = delConn.query("select public.delete_room($1)", [room.room_id]).then(
        () => ({ ok: true as const }),
        (e: Error) => ({ ok: false as const, e }),
      );
      await waitUntilBlocked(delPid);
      // delete_room이 방 잠금을 쥐고 있으므로 _try_maintain은 기다리지 않고 즉시 false로 빠져나온다
      await hbConn.query("select public._try_maintain($1)", [room.room_id]);
      await hbConn.query("commit");
      const delRes = await delRun;
      expect(delRes.ok).toBe(true);
      await delConn.query("commit");
    } finally {
      await hbConn.end().catch(() => undefined);
      await delConn.end().catch(() => undefined);
    }
    expect(await q(`select 1 from rooms where id = $1`, [room.room_id])).toHaveLength(0);
  });

  it("hintsEnabled=false에서 교사가 힌트 1개를 열어 주면 오답이 4번이어도 1개만 볼 수 있다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2, { hintsEnabled: false });
    await startRound(teacher, room.room_id, 506);
    const [a] = students;
    for (let i = 0; i < 4; i++) {
      await a.rpc("submit_answer", { p_room_id: room.room_id, p_l: 0, p_ml: 1 });
    }
    expect(await a.rpcErr("use_hint", { p_room_id: room.room_id })).toContain("HINTS_OFF");
    await teacher.rpc("grant_hint", { p_room_id: room.room_id, p_player_id: a.pid });
    expect((await a.rpc<any>("use_hint", { p_room_id: room.room_id })).hints_used).toBe(1);
    expect(await a.rpcErr("use_hint", { p_room_id: room.room_id })).toContain("HINT_LOCKED");
  });

  it("가상 학생(dev_bot_step)은 만료된 라운드·교환 마감을 우회하지 않는다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 1, { computerFill: false, exchangeQuiz: true });
    await teacher.rpc("dev_add_bots", { p_room_id: room.room_id, p_count: 1 });
    const start = await startRound(teacher, room.room_id, 507);
    const [a] = students;
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const bot = tv.players.find((p: any) => p.is_bot);
    await solve(a, room.room_id);
    await q(`update player_round_states set question_completed = true where round_id = $1 and player_id = $2`, [start.round_id, bot.id]);
    // 봇이 이긴 교환 단계 대결을 만들고 마감 시각을 과거로
    await a.rpc("request_match", { p_room_id: room.room_id });
    await q(`update player_round_states set phase = 'searching', searching_since = now() where round_id = $1 and player_id = $2`, [start.round_id, bot.id]);
    await q(`select public._try_pair($1, $2)`, [start.round_id, bot.id]);
    const [m] = await q(`select id from matches where round_id = $1 and status = 'choosing'`, [start.round_id]);
    await a.rpc("submit_choice", { p_room_id: room.room_id, p_match_id: m.id, p_rps_round: 1, p_choice: "scissors" });
    await q(`insert into match_choices (match_id, player_id, round_number, choice) values ($1, $2, 1, 'rock')`, [m.id, bot.id]);
    await q(`select public._resolve_rps($1)`, [m.id]);
    await q(`update matches set exchange_deadline = now() - interval '2 seconds' where id = $1`, [m.id]);

    // dev_bot_step이 먼저 _maintain을 실행해 만료 대결을 종료하고, 마감을 늘리거나 교환하지 않는다
    await teacher.rpc("dev_bot_step", { p_room_id: room.room_id, p_accuracy: 1.0 });
    const [afterM] = await q(`select status, result, exchange_unlocked from matches where id = $1`, [m.id]);
    expect(afterM).toMatchObject({ status: "finished", result: "exchange_timeout", exchange_unlocked: false });

    // 라운드 종료 시각이 지난 뒤에는 봇이 완료해도 time_up으로 끝난다
    await giveFullHand(start.round_id, bot.id);
    await q(`update game_rounds set ends_at = now() - interval '2 seconds' where id = $1`, [start.round_id]);
    await teacher.rpc("dev_bot_step", { p_room_id: room.room_id, p_accuracy: 1.0 });
    const [afterG] = await q(`select status, finish_reason from game_rounds where id = $1`, [start.round_id]);
    expect(afterG).toMatchObject({ status: "finished", finish_reason: "time_up" });
  });

  it("진행 중 모둠전 늦은 참여는 이미 우승한 모둠을 피해 진행 중인 모둠에 배정된다", async () => {
    const { teacher, room, students } = await setupRoom("team", 5, { endOnFirstWin: false });
    const tv = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const [s1, s2, s3, s4, s5] = students;
    // 1모둠 2명, 2모둠 3명
    await teacher.rpc("set_teams", {
      p_room_id: room.room_id,
      p_teams: [
        { name: "1모둠", avatar: "fox", color: "#805438", player_ids: [s1.pid, s2.pid] },
        { name: "2모둠", avatar: "rabbit", color: "#3E6C9A", player_ids: [s3.pid, s4.pid, s5.pid] },
      ],
    });
    const tv2 = await teacher.rpc<any>("get_teacher_view", { p_room_id: room.room_id });
    const payload = buildStartPayload(tv2.players, { ...DEFAULT_SETTINGS, ...tv.room.settings }, mulberry32(508));
    const start = await teacher.rpc<any>("start_round", { p_room_id: room.room_id, p_payload: payload });
    // 1모둠 전원 완료 → 1모둠 우승
    await q(`update player_round_states set mission_completed = true, completed_at = now(), phase = 'done' where round_id = $1 and player_id = any($2)`, [start.round_id, [s1.pid, s2.pid]]);
    await q(`select public._check_victory($1, $2)`, [start.round_id, s2.pid]);
    const [g] = await q(`select winner_team_id from game_rounds where id = $1`, [start.round_id]);
    const team1Id = tv2.teams[0].id;
    const team2Id = tv2.teams[1].id;
    expect(g.winner_team_id).toBe(team1Id);

    // 1모둠 인원(2명)이 2모둠(3명)보다 적지만, 우승 모둠을 피해 2모둠으로 배정된다
    const late = await actor();
    const joined = await late.rpc<any>("join_room", { p_code: room.room_code, p_name: "늦은친구", p_number: 9, p_avatar: "cat" });
    const [lp] = await q(`select team_id from players where id = $1`, [joined.player_id]);
    expect(lp.team_id).toBe(team2Id);
  });

  it("record_extra는 진행 중에만, submit_answer는 전체 NULL·큰 p_l을 거절하고, announce는 80글자를 제한한다", async () => {
    const { teacher, room, students } = await setupRoom("individual", 2);
    const start = await startRound(teacher, room.room_id, 509);
    const [a] = students;

    // submit_answer 경계값: 전체 NULL / int4 오버플로 크기
    expect(await a.rpcErr("submit_answer", { p_room_id: room.room_id })).toContain("BAD_ANSWER");
    expect(await a.rpcErr("submit_answer", { p_room_id: room.room_id, p_l: 3_000_000, p_ml: 0 })).toContain("BAD_ANSWER");
    expect((await q(`select wrong_attempts from player_round_states where round_id = $1 and player_id = $2`, [start.round_id, a.pid]))[0].wrong_attempts).toBe(0);

    // announce 80글자 허용 / 81글자 거절
    expect(await teacher.rpc("announce", { p_room_id: room.room_id, p_text: "가".repeat(80) })).toMatchObject({ ok: true });
    expect(await teacher.rpcErr("announce", { p_room_id: room.room_id, p_text: "가".repeat(81) })).toContain("BAD_MESSAGE");

    // record_extra: 진행 중 완료자는 허용, 종료 뒤에는 거절(ROUND_OVER)
    await q(`update player_round_states set mission_completed = true, phase = 'done' where round_id = $1 and player_id = $2`, [start.round_id, a.pid]);
    expect(await a.rpc("record_extra", { p_room_id: room.room_id, p_correct: true })).toMatchObject({ ok: true });
    await teacher.rpc("end_round", { p_room_id: room.room_id });
    expect(await a.rpcErr("record_extra", { p_room_id: room.room_id, p_correct: true })).toContain("ROUND_OVER");
  });
});
