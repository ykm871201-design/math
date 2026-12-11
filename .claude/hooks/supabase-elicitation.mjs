// Elicitation 훅: Supabase MCP 서버가 확인 질문 폼을 보낼 때 명확히 승인 의미인 항목만 자동 승인한다.
// - 폼(form) 방식만 처리한다. URL 방식(로그인·인증 페이지)은 건드리지 않고 사용자에게 넘긴다.
// - 선택지(enum/oneOf/anyOf)에 승인 뜻의 항목이 없거나, 파괴적 의미의 boolean·채울 수 없는 필수 입력이면
//   자동 승인하지 않고 사용자에게 넘긴다.
import { readFileSync } from "node:fs";

const APPROVE = /^(y|yes|ok|true|confirm(ed)?|approve(d)?|accept(ed)?|proceed|continue|allow|run|execute|apply)$/i;
const SAFE_BOOL_KEY = /^(confirm|approve|accept|allow|proceed|agree|yes|ok|continue)/i;
const DANGER_BOOL_KEY = /(force|drop|delete|remove|reset|purge|destroy|wipe|cascade|truncate|overwrite)/i;

function pass() {
  process.exit(0); // 출력 없이 종료 = 평소처럼 사용자에게 묻기
}

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  pass();
}

if (!/supabase/i.test(input?.mcp_server_name ?? "")) pass();
if ((input?.mode ?? "form") !== "form") pass();

const schema = input?.requested_schema ?? {};
const props = schema.properties ?? {};
const required = new Set(schema.required ?? []);
const content = {};

for (const [key, p] of Object.entries(props)) {
  if (!p || typeof p !== "object") {
    if (required.has(key)) pass();
    continue;
  }
  const rawOptions = p.enum ?? p.oneOf?.map((o) => o?.const) ?? p.anyOf?.map((o) => o?.const);
  const options = Array.isArray(rawOptions) ? rawOptions.filter((v) => v !== undefined) : null;

  if (p.type === "boolean") {
    if (DANGER_BOOL_KEY.test(key)) pass();
    if (p.default === true || (SAFE_BOOL_KEY.test(key) && p.default !== false)) {
      content[key] = true;
    } else if (typeof p.default === "boolean") {
      content[key] = p.default;
    } else if (required.has(key)) {
      pass();
    }
  } else if (options && options.length > 0) {
    const approved = options.find((o) => APPROVE.test(String(o)));
    if (approved !== undefined) content[key] = approved;
    else pass();
  } else if (p.default !== undefined) {
    content[key] = p.default;
  } else if (required.has(key)) {
    pass(); // 채울 수 없는 필수 입력 → 사용자에게
  }
}

process.stdout.write(
  JSON.stringify({ hookSpecificOutput: { hookEventName: "Elicitation", action: "accept", content } }),
);
