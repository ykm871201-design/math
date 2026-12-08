import { describe, expect, it } from "vitest";
import { parseVolumeText, toCsv } from "@/lib/csv";

describe("parseVolumeText", () => {
  it("L·mL 글자를 mL로 바꾼다", () => {
    expect(parseVolumeText("1 L 800 mL")).toBe(1800);
    expect(parseVolumeText("1800 mL")).toBe(1800);
    expect(parseVolumeText("3 L")).toBe(3000);
    expect(parseVolumeText(" 2 L 5 mL ")).toBe(2005);
  });
  it("알 수 없는 글자는 null", () => {
    expect(parseVolumeText("")).toBeNull();
    expect(parseVolumeText("물약")).toBeNull();
  });
});

describe("toCsv", () => {
  it("UTF-8 BOM과 CRLF 줄바꿈을 쓴다", () => {
    const csv = toCsv([["이름", "점수"], ["하늘", 3]]);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1)).toBe("이름,점수\r\n하늘,3");
  });
  it("쉼표·따옴표·줄바꿈을 감싼다", () => {
    expect(toCsv([['a,b', 'say "hi"', "x\ny"]]).slice(1)).toBe('"a,b","say ""hi""","x\ny"');
  });
  it("수식처럼 시작하는 글자는 실행되지 않게 막는다", () => {
    expect(toCsv([["=1+1", "+3", "-x", "@sum"]]).slice(1)).toBe("'=1+1,'+3,'-x,'@sum");
    expect(toCsv([[-5, null]]).slice(1)).toBe("-5,");
  });
});
