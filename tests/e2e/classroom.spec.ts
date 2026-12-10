import { expect, test } from "@playwright/test";
import fs from "node:fs";
import { answer, createRoom, joinAsStudent, newPage, playMatch, readQuestion } from "./helpers";

test.describe.configure({ mode: "serial" });

test("모둠 대결: 교사·학생 2명·전자칠판이 함께 한 판을 끝까지 진행한다", async ({ browser }, info) => {
  const errors: string[] = [];
  const teacher = await newPage(browser, "teacher", errors, { viewport: { width: 1366, height: 900 } });
  const code = await createRoom(teacher);

  const tablet = { viewport: { width: 1180, height: 820 } };
  const a = await newPage(browser, "학생A", errors, tablet);
  const b = await newPage(browser, "학생B", errors, tablet);
  await joinAsStudent(a, code, "새봄", 0, 1);
  await joinAsStudent(b, code, "여름", 3, 2);

  // 교사 화면에 두 학생이 실시간으로 나타난다
  await expect(teacher.getByText("새봄").first()).toBeVisible();
  await expect(teacher.getByText("여름").first()).toBeVisible();

  // 가상 학생을 더하고 모둠을 무작위로 나눈 뒤 시작
  await teacher.getByRole("button", { name: /추가/ }).click();
  await expect(teacher.getByText("가상", { exact: true }).first()).toBeVisible();
  await teacher.getByRole("button", { name: /무작위로 나누기/ }).click();
  await teacher.waitForTimeout(800);
  await teacher.getByRole("button", { name: /게임 시작/ }).click();

  for (const s of [a, b]) await expect(s.getByText("내 미션")).toBeVisible();

  // 학생 A: 먼저 틀린 답 → 안내, 그다음 정답
  const ansA = await readQuestion(a);
  await answer(a, ansA + 100);
  await expect(a.getByRole("button", { name: /친구 만나기/ })).toHaveCount(0);
  await answer(a, ansA);
  await expect(a.getByRole("button", { name: /친구 만나기/ })).toBeVisible();
  // 학생 B: 바로 정답
  await answer(b, await readQuestion(b));
  await expect(b.getByRole("button", { name: /친구 만나기/ })).toBeVisible();

  // 전자칠판 화면
  const display = await teacher.context().newPage();
  display.on("pageerror", (e) => errors.push("[display] " + e.message));
  await display.setViewportSize({ width: 1600, height: 900 });
  await display.goto(teacher.url() + "/display");
  await expect(display.getByText(`코드 ${code}`)).toBeVisible();

  // 두 학생이 서로 만나 가위바위보 → 카드 교환
  await a.getByRole("button", { name: /친구 만나기/ }).click();
  await b.getByRole("button", { name: /친구 만나기/ }).click();
  await playMatch(a, b);

  // 일시정지 / 다시 시작이 학생 화면에 반영된다
  await teacher.getByRole("button", { name: /잠깐 멈춤/ }).click();
  await expect(a.getByText("잠깐 멈춤!")).toBeVisible();
  await teacher.getByRole("button", { name: /다시 시작/ }).click();
  await expect(a.getByText("잠깐 멈춤!")).toBeHidden();

  // 전체 공지
  await teacher.getByPlaceholder(/모든 학생 화면/).fill("5분 남았어요!");
  await teacher.getByPlaceholder(/모든 학생 화면/).press("Enter");
  await expect(b.getByText("5분 남았어요!")).toBeVisible();
  await expect(display.getByText("5분 남았어요!")).toBeVisible();

  // 학생 새로고침 → 같은 자리로 돌아온다
  await b.reload();
  await expect(b.getByText("내 미션")).toBeVisible();
  await expect(b.getByRole("button", { name: /친구 만나기/ })).toBeVisible();

  // 가상 학생 자동 진행 + 카드 무결성 검사
  await teacher.getByRole("button", { name: /자동 진행 시작/ }).click();
  await teacher.waitForTimeout(10_000);
  await teacher.getByRole("button", { name: /자동 진행 멈추기/ }).click();
  await teacher.getByRole("button", { name: /카드 무결성 검사/ }).click();
  await expect(teacher.getByText(/카드 무결성 통과/)).toBeVisible();

  // 게임 끝내기 → 학생 화면에 결과 → 결과 리포트와 CSV
  teacher.once("dialog", (d) => void d.accept());
  await teacher.getByRole("button", { name: /끝내기/ }).click();
  await expect(a.getByText(/끝냈어요|끝났어요/).first()).toBeVisible();
  await teacher.getByRole("link", { name: /결과 리포트/ }).click();
  await expect(teacher.getByText("학생별 자세히")).toBeVisible();
  await expect(teacher.getByRole("cell", { name: "새봄" }).first()).toBeVisible();

  const [dl] = await Promise.all([teacher.waitForEvent("download"), teacher.getByRole("button", { name: /수학 학습 결과 CSV/ }).click()]);
  const file = info.outputPath("math.csv");
  await dl.saveAs(file);
  const buf = fs.readFileSync(file);
  expect(buf.subarray(0, 3).toString("hex"), "엑셀에서 한글이 깨지지 않도록 UTF-8 BOM").toBe("efbbbf");
  expect(buf.toString("utf8")).toContain("새봄");

  expect(errors, errors.join("\n")).toEqual([]);
});

test("개인 대결: 미션 완료 서버 확인, 교사 개인 메시지", async ({ browser }) => {
  const errors: string[] = [];
  const teacher = await newPage(browser, "teacher", errors, { viewport: { width: 1366, height: 900 } });
  const code = await createRoom(teacher, { individual: true });
  const a = await newPage(browser, "학생", errors, { viewport: { width: 1180, height: 820 } });
  await joinAsStudent(a, code, "솔이", 5);
  await expect(teacher.getByText("솔이").first()).toBeVisible();
  await teacher.getByRole("button", { name: /추가/ }).click();
  await expect(teacher.getByText("가상", { exact: true }).first()).toBeVisible();
  await teacher.getByRole("button", { name: /게임 시작/ }).click();
  await expect(a.getByText("내 미션")).toBeVisible();
  await answer(a, await readQuestion(a));
  await expect(a.getByRole("button", { name: /친구 만나기/ })).toBeVisible();

  // 아직 같은 카드를 다 모으지 않았으면 서버가 미션 완료를 거절한다
  await a.getByRole("button", { name: /미션 완료/ }).click();
  await expect(a.getByText(/아직이에요!|산장에 도착했어요!/).first()).toBeVisible();

  // 교사 개인 메시지
  await teacher.getByRole("button", { name: /솔이/ }).first().click();
  await teacher.getByPlaceholder("이 학생에게만 보낼 메시지").fill("천천히 해도 괜찮아요!");
  await teacher.getByPlaceholder("이 학생에게만 보낼 메시지").press("Enter");
  await expect(a.getByText("천천히 해도 괜찮아요!")).toBeVisible();
  await a.getByRole("button", { name: "확인했어요" }).click();
  await expect(a.getByText("천천히 해도 괜찮아요!")).toBeHidden();

  expect(errors, errors.join("\n")).toEqual([]);
});

test("참여 코드 입력과 혼자 연습하기", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/join");
  for (const d of "000000") await page.getByRole("button", { name: d, exact: true }).click();
  await page.getByRole("button", { name: /들어가기/ }).click();
  await expect(page.getByText(/찾지 못했어요/).first()).toBeVisible();

  await page.goto("/practice");
  await page.getByRole("button", { name: "연습 시작!" }).click();
  await answer(page, await readQuestion(page));
  await expect(page.getByRole("button", { name: /친구 만나기/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("여러 판: 첫 판이 끝난 뒤 모을 카드 수를 바꿔 같은 학생으로 두 번째 판을 끝까지 진행한다", async ({ browser }) => {
  const errors: string[] = [];
  const teacher = await newPage(browser, "teacher", errors, { viewport: { width: 1366, height: 900 } });
  const code = await createRoom(teacher, { individual: true });
  const tablet = { viewport: { width: 1180, height: 820 } };
  const a = await newPage(browser, "학생A", errors, tablet);
  const b = await newPage(browser, "학생B", errors, tablet);
  await joinAsStudent(a, code, "가람", 1, 1);
  await joinAsStudent(b, code, "나래", 2, 2);
  await expect(teacher.getByText("가람").first()).toBeVisible();
  await expect(teacher.getByText("나래").first()).toBeVisible();

  const myCards = (s: typeof a) => s.getByRole("region", { name: "내 카드" }).getByRole("button", { name: /^물약 카드/ });

  // 1판: 기본 설정으로 시작 → 바로 끝내기
  await teacher.getByRole("button", { name: /게임 시작/ }).click();
  for (const s of [a, b]) await expect(s.getByText("내 미션")).toBeVisible();
  const firstCount = await myCards(a).count();
  expect(firstCount).toBeGreaterThanOrEqual(2);
  teacher.once("dialog", (d) => void d.accept());
  await teacher.getByRole("button", { name: /끝내기/ }).click();
  await expect(a.getByText(/끝냈어요|끝났어요/).first()).toBeVisible();

  // 끝난 뒤에는 모을 카드 수를 바꿀 수 있다(게임 중에는 잠김)
  await teacher.getByRole("button", { name: /설정/ }).first().click();
  const three = teacher.getByRole("button", { name: "3장", exact: true });
  await expect(three).toBeEnabled();
  await three.click();
  await teacher.getByRole("button", { name: "저장하기" }).click();
  await expect(teacher.getByText("설정을 저장했어요.").first()).toBeVisible();

  // 2판: 같은 학생으로 새 게임 → 학생 손에는 이번 판 카드 3장만 보여야 한다(1판 카드가 섞이면 안 됨)
  teacher.once("dialog", (d) => void d.accept());
  await teacher.getByRole("button", { name: /같은 학생으로 새 게임/ }).click();
  for (const s of [a, b]) {
    await expect(s.getByText("내 미션")).toBeVisible();
    await expect(myCards(s)).toHaveCount(3);
  }

  // 게임 중에는 모을 카드 수가 잠긴다
  await teacher.getByRole("button", { name: /설정/ }).first().click();
  await expect(teacher.getByRole("button", { name: "4장", exact: true })).toBeDisabled();
  await teacher.getByLabel("닫기").first().click();

  // 2판에서도 계산 → 대결 → 교환 문제 → 카드 교환이 정상 동작한다
  await answer(a, await readQuestion(a));
  await answer(b, await readQuestion(b));
  for (const s of [a, b]) await expect(s.getByRole("button", { name: /친구 만나기/ })).toBeVisible();
  await a.getByRole("button", { name: /친구 만나기/ }).click();
  await b.getByRole("button", { name: /친구 만나기/ }).click();
  await playMatch(a, b);
  for (const s of [a, b]) await expect(myCards(s)).toHaveCount(3);

  // 교사 화면의 진행 표시도 이번 판 카드 수(3)를 기준으로 한다
  await expect(teacher.getByText(/같은 카드 \d\/3/).first()).toBeVisible();

  expect(errors, errors.join("\n")).toEqual([]);
});

test("공용 기기: '접속 정보 지우기'는 학생 정보만 지우고 선생님 관리 키는 남긴다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/settings");
  await page.evaluate(() => {
    localStorage.setItem("potion-last-join", JSON.stringify({ name: "가람", avatar: "fox" }));
    localStorage.setItem("potion-admin-keys", JSON.stringify({ "room-1": { key: "secret", code: "123456" } }));
    localStorage.setItem("potion-prefs", JSON.stringify({ bigText: true }));
    localStorage.setItem("potion-game-auth", JSON.stringify({ access_token: "x" }));
    localStorage.setItem("potion-game-auth-user", JSON.stringify({ id: "x" }));
    sessionStorage.setItem("potion-dismissed-match", "m1");
    sessionStorage.setItem("potion-new-room", "1");
  });
  await page.reload();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "접속 정보 지우기" }).click();
  await page.waitForURL((u) => u.pathname === "/");
  const left = await page.evaluate(() => ({
    local: Object.keys(localStorage).filter((k) => k.startsWith("potion-")),
    session: Object.keys(sessionStorage).filter((k) => k.startsWith("potion-")),
    admin: localStorage.getItem("potion-admin-keys"),
  }));
  expect(left.local, "학생 이름·화면 설정·익명 로그인 세션은 모두 지운다").toEqual(["potion-admin-keys"]);
  // 새로 연 첫 화면에서 기본 설정(글자 크게 끔)이 적용된다(화면 준비 후 적용되므로 잠시 기다린다)
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.bigtext ?? null), { message: "글자 크게 설정도 기본값으로 돌아온다" }).toBe("0");
  expect(left.session).toEqual([]);
  expect(left.admin, "선생님 관리 키는 지우지 않는다").toContain("secret");
  expect(errors).toEqual([]);
});

test("선생님: 접속 정보를 지워도 이 기기에 저장된 관리 키로 게임방을 한 번에 다시 가져온다", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // 게임방 만들기
  await page.goto("/teacher/create");
  await page.getByRole("button", { name: /게임방 만들기/ }).last().click();
  await page.waitForURL(/\/teacher\/room\//);
  const roomId = page.url().split("/teacher/room/")[1].split(/[/?#]/)[0];
  // 관리 키 창은 기본으로 키를 가린다 (교실 화면에 띄워도 보이지 않게)
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByTestId("admin-key")).toHaveCount(0);
  await page.getByRole("button", { name: "관리 키 보기" }).click();
  await expect(page.getByTestId("admin-key")).toBeVisible();
  // 공용 기기 정리(관리 키는 남김) → 새 익명 계정
  await page.goto("/settings");
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "접속 정보 지우기" }).click();
  await page.waitForURL((u) => u.pathname === "/");
  // 새 계정에서는 「내 게임방」에 없지만, 저장된 방 목록에서 바로 가져올 수 있다
  await page.goto("/teacher");
  const box = page.getByTestId("restorable-rooms");
  await expect(box).toBeVisible();
  await box.getByRole("button", { name: /다시 가져오기/ }).click();
  await expect(page.locator(`a[href="/teacher/room/${roomId}"]`)).toBeVisible();
  await expect(page.getByTestId("restorable-rooms")).toHaveCount(0);
  expect(errors).toEqual([]);
});
