import { expect, type Browser, type BrowserContextOptions, type Page } from "@playwright/test";

/** "3 L 200 mL", "3200 mL", "3 kg 200 g", "3200 g" → 작은 단위 값 */
export function parseAmount(s: string): number {
  const big = s.match(/(\d+)\s*(?:L|kg)(?![a-zA-Z])/);
  const small = s.match(/(\d+)\s*(?:mL|g)(?![a-zA-Z])/);
  return (big ? Number(big[1]) * 1000 : 0) + (small ? Number(small[1]) : 0);
}

/** 계산 카드 글자("9 L 800 mL − 3 L 900 mL", "2 kg 300 g + 800 g")로 정답(작은 단위)을 구한다. */
export function solveQuestionText(text: string): number {
  const t = text.replace(/\s+/g, " ").trim();
  const m = t.match(/^(.*?)\s*([+−-])\s*(.*)$/);
  if (!m) throw new Error("계산 카드를 읽지 못했어요: " + text);
  const a = parseAmount(m[1]);
  const b = parseAmount(m[3]);
  return m[2] === "+" ? a + b : a - b;
}

/** 답 입력 칸(L+mL / kg+g, 또는 mL / g만)에 값을 넣고 확인을 누른다. */
export async function answer(page: Page, total: number, scope = page.locator("body")) {
  const box = (name: string) => scope.getByLabel(name, { exact: true });
  const big = (await box("L 칸").count()) ? box("L 칸") : (await box("kg 칸").count()) ? box("kg 칸") : null;
  const small = (await box("mL 칸").count()) ? box("mL 칸") : box("g 칸");
  if (big) {
    await big.fill(String(Math.floor(total / 1000)));
    await small.fill(String(total % 1000));
  } else {
    await small.fill(String(total));
  }
  await scope.getByRole("button", { name: "확인", exact: true }).click();
}

/** 화면의 첫 계산 카드(세로셈) 문제를 읽어 정답을 구한다. */
export async function readQuestion(page: Page) {
  const label = await page.getByRole("math").first().getAttribute("aria-label");
  return solveQuestionText(label ?? "");
}

/** 교환 문제("3 kg 200 g은 몇 g일까요?")를 풀어 답한다. 문제가 없으면 false. */
export async function solveExchangeQuiz(page: Page) {
  const quiz = page.getByTestId("exchange-quiz");
  if (!(await quiz.isVisible().catch(() => false))) return false;
  const text = await page.getByTestId("exchange-quiz-text").innerText();
  const amount = text.split(/[은는]\s*몇/)[0];
  await answer(page, parseAmount(amount), quiz);
  return true;
}

/** 콘솔 오류와 페이지 오류를 모아 둔다. */
export function collectErrors(page: Page, name: string, into: string[]) {
  page.on("console", (m) => {
    if (m.type() === "error") into.push(`[${name}] ${m.text()}`);
  });
  page.on("pageerror", (e) => into.push(`[${name}] ${e.message}`));
  // 실패한 RPC는 어떤 함수가 어떤 코드로 실패했는지 함께 남긴다(원인 파악용)
  page.on("response", async (r) => {
    if (r.status() < 400 || !r.url().includes("/rest/v1/rpc/")) return;
    const fn = r.url().split("/rest/v1/rpc/")[1]?.split("?")[0];
    const body = await r.text().catch(() => "");
    into.push(`[${name}] RPC ${fn} ${r.status()} ${body.slice(0, 200)}`);
  });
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
      if (await solveExchangeQuiz(s)) {
        await expect(s.getByText("이겼어요! 카드를 바꿔요")).toBeVisible();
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
