import { expect, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

/** 화면에 보이는 계산 카드 글자("9 L 800 mL − 3 L 900 mL")로 정답(mL)을 구한다. */
export function solveQuestionText(text: string): number {
  const t = text.replace(/\s+/g, " ").replace("계산 카드", "").trim();
  const m = t.match(/^(.*?)\s*([+−-])\s*(.*)$/);
  if (!m) throw new Error("계산 카드를 읽지 못했어요: " + text);
  const toMl = (s: string) => {
    const l = s.match(/(\d+)\s*L(?![a-z])/);
    const ml = s.match(/(\d+)\s*mL/);
    return (l ? Number(l[1]) * 1000 : 0) + (ml ? Number(ml[1]) : 0);
  };
  const a = toMl(m[1]);
  const b = toMl(m[3]);
  return m[2] === "+" ? a + b : a - b;
}

/** 답 입력 칸(L+mL 또는 mL만)에 값을 넣고 확인을 누른다. */
export async function answer(page: Page, totalMl: number, scope = page.locator("body")) {
  const lBox = scope.getByLabel("L 칸", { exact: true });
  if (await lBox.count()) {
    await lBox.fill(String(Math.floor(totalMl / 1000)));
    await scope.getByLabel("mL 칸", { exact: true }).fill(String(totalMl % 1000));
  } else {
    await scope.getByLabel("mL 칸", { exact: true }).fill(String(totalMl));
  }
  await scope.getByRole("button", { name: "확인", exact: true }).click();
}

export async function readQuestion(page: Page) {
  const text = await page.getByText("계산 카드", { exact: true }).locator("..").innerText();
  return solveQuestionText(text);
}

/** 콘솔 오류와 페이지 오류를 모아 둔다. */
export function collectErrors(page: Page, name: string, into: string[]) {
  page.on("console", (m) => {
    if (m.type() === "error") into.push(`[${name}] ${m.text()}`);
  });
  page.on("pageerror", (e) => into.push(`[${name}] ${e.message}`));
}

export async function newPage(browser: Browser, name: string, errors: string[], opts: BrowserContextOptions = {}) {
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  collectErrors(page, name, errors);
  return page;
}

/** 교사가 방을 만들고 참여 코드를 돌려준다. */
export async function createRoom(teacher: Page, { individual = false, dev = true } = {}) {
  await teacher.goto("/teacher/create");
  if (individual) await teacher.getByRole("button", { name: "개인 대결" }).click();
  if (dev) await teacher.getByText("개발·테스트 도구 켜기").click();
  await teacher.getByRole("button", { name: "게임방 만들기" }).click();
  await teacher.waitForURL(/\/teacher\/room\//, { timeout: 30_000 });
  await expect(teacher.getByText("관리 키").first()).toBeVisible();
  await teacher.getByLabel("닫기").first().click();
  const code = (await teacher.locator('[aria-label="참여 코드"]').innerText()).trim();
  expect(code).toMatch(/^\d{6}$/);
  return code;
}

/** 학생이 코드로 들어와 이름·동물을 고르고 대기실에 들어간다. */
export async function joinAsStudent(student: Page, code: string, name: string, animalIndex: number, number?: number) {
  await student.goto("/play/" + code);
  await student.getByLabel("이름 (또는 별명)").fill(name);
  if (number != null) await student.getByLabel("번호 (선택)").fill(String(number));
  await student.getByRole("button", { name: /동물 친구 고르기/ }).click();
  await student.getByRole("radio").nth(animalIndex).click();
  await student.getByRole("button", { name: /산장으로 들어가기/ }).click();
  await expect(student.getByText("선생님이 게임을 시작할 때까지 기다려요")).toBeVisible();
}

const RPS = ["가위", "바위", "보"];

/**
 * 두 학생이 서로 대결을 끝낼 때까지 진행한다.
 * 비기면 다시 고르고, 이긴 학생은 카드 1장을 주고받는다.
 */
export async function playMatch(a: Page, b: Page) {
  const deadline = Date.now() + 90_000;
  let exchanged = false;
  while (!exchanged && Date.now() < deadline) {
    for (const s of [a, b]) {
      const prompt = s.getByText("가위·바위·보 중 하나를 골라요!");
      if (await prompt.isVisible().catch(() => false)) {
        const pick = s.getByRole("radio", { name: RPS[Math.floor(Math.random() * 3)], exact: true });
        if (await pick.isEnabled().catch(() => false)) await pick.click().catch(() => {});
      }
      if (await s.getByText("이겼어요! 카드를 바꿔요").isVisible().catch(() => false)) {
        const takeRow = s.getByText("가져올 카드 1장").locator("..").getByRole("button");
        const giveRow = s.getByText("줄 카드 1장").locator("..").getByRole("button");
        await takeRow.first().click();
        await giveRow.first().click();
        await s.getByRole("button", { name: /카드 바꾸기/ }).click();
        exchanged = true;
        break;
      }
    }
    await a.waitForTimeout(400);
  }
  expect(exchanged, "두 학생의 대결이 카드 교환까지 이어져야 해요").toBe(true);
  for (const s of [a, b]) {
    await expect(s.getByText(/아래에서 내 카드를 확인해요/)).toBeVisible();
    await s.getByRole("button", { name: "확인", exact: true }).click();
    await expect(s.getByRole("button", { name: /친구 만나기/ })).toBeVisible();
  }
}
