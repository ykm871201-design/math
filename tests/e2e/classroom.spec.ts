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
  await expect(teacher.getByText(/가상/).first()).toBeVisible();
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
  await teacher.getByRole("button", { name: /추가/ }).click();
  await expect(teacher.getByText(/가상/).first()).toBeVisible();
  await teacher.getByRole("button", { name: /게임 시작/ }).click();
  await expect(a.getByText("내 미션")).toBeVisible();
  await answer(a, await readQuestion(a));
  await expect(a.getByRole("button", { name: /친구 만나기/ })).toBeVisible();

  // 아직 같은 카드가 2장이 아니면 서버가 미션 완료를 거절한다 (또는 이미 2장이면 완료)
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
