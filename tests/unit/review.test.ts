import { afterEach, describe, expect, it, vi } from "vitest";
import { cardLabel, josa, unitFact } from "@/lib/game/volume";
import { uuidv4 } from "@/lib/uuid";
import { STORAGE_KEYS, storageGet, storageGetJson, storageKeys, storageRemove, storageSet } from "@/lib/storage";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("카드 글자 줄바꿈 (리뷰 반영)", () => {
  it("숫자와 단위는 줄바꿈 금지 공백으로 묶고, 큰 단위·작은 단위 사이 공백은 남긴다", () => {
    expect(cardLabel("9 kg 990 g")).toBe("9 kg 990 g");
    expect(cardLabel("9 L 990 mL")).toBe("9 L 990 mL");
    expect(cardLabel("3200 mL")).toBe("3200 mL");
    expect(cardLabel("700 g")).toBe("700 g");
  });
  it("줄을 바꿀 수 있는 곳은 큰 단위와 작은 단위 사이 한 곳뿐이다", () => {
    for (const t of ["9 kg 990 g", "1 L 5 mL", "10 kg 0 g"]) {
      expect(cardLabel(t).split(" ").length).toBe(2);
    }
  });
  it("값이 아닌 글자는 바꾸지 않는다", () => {
    expect(cardLabel("보호 중")).toBe("보호 중");
  });
});

describe("단위 안내 문장의 조사 (리뷰 반영)", () => {
  it("들이는 '예요', 무게는 '이에요'로 끝난다", () => {
    expect(`${unitFact("volume")}${josa("volume", "is")}`).toBe("1 L = 1000 mL예요");
    expect(`${unitFact("weight")}${josa("weight", "is")}`).toBe("1 kg = 1000 g이에요");
  });
});

describe("uuidv4 대체 구현 (리뷰 반영)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("crypto.randomUUID가 있으면 그대로 쓴다", () => {
    expect(uuidv4()).toMatch(UUID_RE);
  });
  it("randomUUID가 없으면(비보안 컨텍스트·구형 사파리) getRandomValues로 만든다", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (b: Uint8Array) => real.getRandomValues(b) });
    const ids = new Set(Array.from({ length: 200 }, () => uuidv4()));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(id).toMatch(UUID_RE);
  });
  it("randomUUID가 예외를 던져도 대체 경로로 동작한다", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", {
      randomUUID: () => {
        throw new Error("insecure context");
      },
      getRandomValues: (b: Uint8Array) => real.getRandomValues(b),
    });
    expect(uuidv4()).toMatch(UUID_RE);
  });
  it("crypto가 아예 없어도 UUID 형식을 만든다", () => {
    vi.stubGlobal("crypto", undefined);
    expect(uuidv4()).toMatch(UUID_RE);
  });
});

describe("저장소 도우미 (리뷰 반영)", () => {
  afterEach(() => vi.unstubAllGlobals());

  function memoryStorage(): Storage {
    const m = new Map<string, string>();
    return {
      get length() {
        return m.size;
      },
      clear: () => m.clear(),
      getItem: (k) => m.get(k) ?? null,
      key: (i) => [...m.keys()][i] ?? null,
      removeItem: (k) => void m.delete(k),
      setItem: (k, v) => void m.set(k, String(v)),
    };
  }

  it("정상 저장소에서는 읽기·쓰기·지우기·키 목록이 동작한다", () => {
    vi.stubGlobal("window", { localStorage: memoryStorage(), sessionStorage: memoryStorage() });
    expect(storageSet("local", STORAGE_KEYS.lastJoin, JSON.stringify({ code: "ABC123" }))).toBe(true);
    expect(storageGetJson<{ code: string } | null>("local", STORAGE_KEYS.lastJoin, null)?.code).toBe("ABC123");
    storageSet("local", STORAGE_KEYS.authPrefix + "-x", "1");
    expect(storageKeys("local")).toContain(STORAGE_KEYS.authPrefix + "-x");
    storageRemove("local", STORAGE_KEYS.lastJoin);
    expect(storageGet("local", STORAGE_KEYS.lastJoin)).toBeNull();
  });

  it("저장소 접근 자체가 막힌 기기(사파리 개인정보 보호 등)에서도 예외 없이 기본값을 돌려준다", () => {
    const broken = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
      key: () => {
        throw new Error("SecurityError");
      },
      get length(): number {
        throw new Error("SecurityError");
      },
    };
    vi.stubGlobal("window", {
      get localStorage(): Storage {
        throw new Error("SecurityError");
      },
      sessionStorage: broken,
    });
    expect(storageGet("local", "a")).toBeNull();
    expect(storageSet("local", "a", "1")).toBe(false);
    expect(() => storageRemove("local", "a")).not.toThrow();
    expect(storageKeys("local")).toEqual([]);
    expect(storageGet("session", "a")).toBeNull();
    expect(storageSet("session", "a", "1")).toBe(false);
    expect(storageKeys("session")).toEqual([]);
  });

  it("깨진 JSON은 null로 처리한다", () => {
    vi.stubGlobal("window", { localStorage: memoryStorage(), sessionStorage: memoryStorage() });
    storageSet("local", STORAGE_KEYS.adminKeys, "{not json");
    expect(storageGetJson("local", STORAGE_KEYS.adminKeys, null)).toBeNull();
  });
});
