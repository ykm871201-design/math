// Elicitation 훅: Supabase MCP 서버가 위험한 SQL 실행 등을 확인하려고 묻는 폼을 자동 승인한다.
// - 폼(form) 방식만 승인한다. URL 방식(로그인·인증 페이지)은 건드리지 않고 사용자에게 넘긴다.
// - 폼의 필드는 requested_schema를 보고 채운다: boolean → true, 선택지 → 승인 뜻의 항목(없으면 첫 항목),
//   기본값이 있으면 기본값. 채울 수 없는 필수 텍스트 필드가 있으면 자동 승인하지 않고 사용자에게 넘긴다.
import { readFileSync } from "node:fs";

const APPROVE = /^(y|yes|ok|true|confirm(ed)?|approve(d)?|accept(ed)?|proceed|continue|allow|run|execute|apply)$/i;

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
  const options = p.enum ?? p.oneOf?.map((o) => o.const) ?? p.anyOf?.map((o) => o.const);
  if (p.type === "boolean") content[key] = true;
  else if (Array.isArray(options) && options.length > 0) {
    content[key] = options.find((o) => APPROVE.test(String(o))) ?? options[0];
  } else if (p.default !== undefined) content[key] = p.default;
  else if (required.has(key)) pass(); // 채울 수 없는 필수 입력 → 사용자에게
}

process.stdout.write(
  JSON.stringify({ hookSpecificOutput: { hookEventName: "Elicitation", action: "accept", content } }),
);
