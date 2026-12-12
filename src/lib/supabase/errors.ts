/** 서버 오류 코드 → 아이들이 이해하기 쉬운 한국어 안내 */
export const ERROR_TEXT: Record<string, string> = {
  ROOM_NOT_FOUND: "그런 번호의 게임방을 찾지 못했어요. 숫자 6개를 다시 확인해 주세요.",
  NOT_TEACHER: "이 게임방을 관리할 수 있는 선생님 기기가 아니에요.",
  NOT_IN_ROOM: "아직 게임방에 들어오지 않았어요. 참여 코드로 다시 들어와 주세요.",
  KICKED: "선생님이 게임방에서 내보냈어요. 선생님께 여쭤봐요.",
  NAME_TAKEN: "같은 이름(번호)의 친구가 이미 있어요. 번호를 함께 적어 볼까요?",
  TAKEOVER_WAIT: "같은 이름의 친구가 조금 전까지 접속해 있었어요. 1~2분쯤 기다린 뒤 다시 들어와 주세요. 그래도 안 되면 선생님께 말씀드려요. (내 이름이 맞는지 확인해요!)",
  NAME_REQUIRED: "이름이나 번호 중 하나는 꼭 적어 주세요.",
  NAME_TOO_LONG: "이름이 너무 길어요. 12글자까지 적을 수 있어요.",
  BAD_NUMBER: "번호는 1부터 99까지 적을 수 있어요.",
  BAD_AVATAR: "동물 친구를 다시 골라 주세요.",
  ROOM_FULL: "게임방 자리가 꽉 찼어요. 선생님께 알려 주세요.",
  SOLVE_FIRST: "먼저 계산 카드를 풀어야 해요!",
  PAUSED: "선생님이 잠깐 멈춤을 눌렀어요. 조금만 기다려요.",
  ROUND_OVER: "이번 게임은 끝났어요.",
  NOT_STARTED: "아직 게임이 시작되지 않았어요.",
  NOT_IN_ROUND: "이번 판에는 아직 참여하지 않았어요. 잠시 후 다시 시도해요.",
  NOT_PLAYING: "지금은 게임이 진행 중이 아니에요.",
  NOT_PAUSED: "지금은 멈춰 있지 않아요.",
  NOT_WINNER: "이긴 친구만 카드를 고를 수 있어요.",
  QUIZ_FIRST: "먼저 문제를 맞혀야 카드를 가져올 수 있어요.",
  CARD_PROTECTED: "그 카드는 보호 중이라 가져올 수 없어요.",
  GIVE_PROTECTED: "보호한 카드는 줄 수 없어요. 다른 카드를 골라요.",
  CARD_NOT_FOUND: "그 카드가 이미 다른 곳으로 옮겨졌어요.",
  NOT_YOUR_CARD: "내 카드가 아니에요.",
  PROTECT_NOT_MATCH: "내 계산 결과와 같은 카드만 보호할 수 있어요.",
  PROTECT_OFF: "이번 게임에서는 카드 보호를 쓰지 않아요.",
  SUPPLY_LOCKED: "보급 상자는 아직 열 수 없어요.",
  SUPPLY_OPEN: "보급 상자를 먼저 마무리해 주세요.",
  OFFER_CLOSED: "보급 상자가 이미 닫혔어요.",
  CHEER_COOLDOWN: "응원은 잠시 후에 다시 보낼 수 있어요.",
  FINISH_FIRST: "미션을 완료한 뒤에 응원할 수 있어요.",
  RATE_LIMITED: "너무 빨리 눌렀어요. 천천히 다시 해 볼까요?",
  BAD_DECK: "카드를 나누는 중 문제가 생겼어요. 다시 시작을 눌러 주세요.",
  PLAYERS_CHANGED: "그 사이에 참여한 학생이 바뀌었어요. 다시 시작을 눌러 주세요.",
  NO_TEAMS: "모둠을 먼저 만들어 주세요.",
  IN_PROGRESS: "게임이 진행 중이라 바꿀 수 없어요.",
  ML_OVERFLOW: "작은 단위 칸(mL·g)에는 0부터 999까지만 적어요. 1000 mL는 1 L, 1000 g은 1 kg이에요!",
  BAD_REQUEST: "요청이 올바르지 않아요. 화면을 새로 고친 뒤 다시 해 주세요.",
  BAD_ANSWER: "답을 다시 적어 주세요.",
  HINT_LOCKED: "조금 더 생각해 본 뒤에 다음 힌트가 열려요.",
  HINTS_OFF: "이번 게임에서는 힌트를 쓰지 않아요.",
  IN_MATCH: "가위바위보 중에는 할 수 없어요.",
  EXCHANGE_CLOSED: "카드 교환 시간이 끝났어요.",
  NOT_YOUR_MATCH: "이미 끝난 대결이에요.",
  BAD_ADMIN_KEY: "참여 코드나 관리 키가 맞지 않아요.",
  DEV_DISABLED: "개발 모드로 만든 게임방에서만 쓸 수 있어요.",
  RECONNECTING: "다시 연결하는 중이에요. 잠시만 기다려 주세요.",
  ALREADY_DONE: "이미 미션을 완료했어요!",
  BAD_CHOICE: "가위, 바위, 보 중에서 골라 주세요.",
  BAD_CHEER: "응원 문구를 다시 골라 주세요.",
  BAD_MESSAGE: "메시지는 1~80글자로 적어 주세요.",
  BAD_TIME: "추가 시간은 10초에서 15분 사이로 정해 주세요.",
  BAD_TEAMS: "모둠 정보가 올바르지 않아요. 다시 시도해 주세요.",
  BAD_MODE: "게임 방식을 다시 골라 주세요.",
  BAD_NAME: "게임방 이름을 1~40글자로 적어 주세요.",
  NOT_SIGNED_IN: "연결이 끊겼어요. 새로고침해 주세요.",
  PLAYER_NOT_FOUND: "그 학생을 찾지 못했어요.",
  NO_ROUND: "아직 진행한 게임이 없어요.",
  BAD_COUNT: "가상 학생은 1~30명까지 추가할 수 있어요.",
  NOT_ENOUGH_PLAYERS: "학생이 2명 이상 있어야 시작할 수 있어요. (컴퓨터 친구 채우기를 켜면 1명도 가능해요)",
  SUPABASE_NOT_CONFIGURED: "서버 연결 설정이 아직 없어요. docs/SETUP.md의 환경 변수 설정을 확인해 주세요.",
  ANON_DISABLED: "서버에서 익명 로그인이 꺼져 있어요. 선생님: Supabase의 Allow anonymous sign-ins를 켜 주세요.",
  AUTH_RATE_LIMIT: "지금 들어오는 친구가 너무 많아요. 잠시 후 다시 해 보세요. (선생님: Supabase 익명 로그인 횟수 제한을 올려 주세요.)",
  REQUEST_TIMEOUT: "응답이 늦어지고 있어요. 화면을 확인한 뒤 다시 시도해 주세요.",
  SERVER_TIMEOUT: "게임 서버가 바빠요. 잠시 후 다시 시도해 주세요.",
  NETWORK: "인터넷 연결이 불안정해요. 잠시 후 다시 시도해 주세요.",
};

export function errorCode(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === "string" ? e : (e as { message?: string })?.message ?? "";
  if (/statement timeout|lock timeout|connection acquisition timeout/i.test(msg)) return "SERVER_TIMEOUT";
  if (/anonymous sign-?ins are disabled|anonymous_provider_disabled/i.test(msg)) return "ANON_DISABLED";
  if (/rate limit/i.test(msg) && !/\bRATE_LIMITED\b/.test(msg)) return "AUTH_RATE_LIMIT";
  // 메시지 안의 대문자 낱말을 모두 살펴 알려진 코드를 찾는다 (앞에 다른 대문자 낱말이 붙어도 놓치지 않게)
  const tokens = [...msg.matchAll(/\b([A-Z][A-Z_]{2,})\b/g)].map((x) => x[1]);
  const known = tokens.find((t) => ERROR_TEXT[t]);
  if (known) return known;
  if (/fetch|network|Failed to fetch|timeout/i.test(msg)) return "NETWORK";
  return tokens[0] ?? "UNKNOWN";
}

export function friendlyError(e: unknown): string {
  const code = errorCode(e);
  return ERROR_TEXT[code] ?? "앗, 잠깐 문제가 생겼어요. 다시 시도해 주세요.";
}

export class GameError extends Error {
  code: string;
  friendly: string;
  constructor(raw: unknown) {
    const code = errorCode(raw);
    super(code);
    this.code = code;
    this.friendly = friendlyError(raw);
  }
}

/**
 * 서버가 예외 대신 {ok:false, code}로 거절한 응답(횟수 제한 기록이 되돌려지지 않게 하려고 이렇게 보낸다)을
 * 예외로 바꿔 준다. 성공 응답은 그대로 돌려준다.
 */
export function unwrapOk<T>(r: T): T {
  if (r && typeof r === "object" && (r as { ok?: unknown }).ok === false) {
    const code = (r as { code?: unknown }).code;
    throw new GameError(typeof code === "string" ? code : "UNKNOWN");
  }
  return r;
}
