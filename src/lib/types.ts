/** 서버 RPC가 돌려주는 화면 데이터 모양 */
import type { RpsChoice } from "./game/rps";
import type { MeasureSetting } from "./game/questions";
import type { Measure, VolumeFormat } from "./game/volume";

export type RoomStatus = "lobby" | "playing" | "paused" | "finished";
export type RoundStatus = "playing" | "paused" | "finished";
export type Phase = "idle" | "searching" | "in_match" | "done" | "away";

export interface CardView {
  id: string;
  value_ml?: number;
  format?: VolumeFormat;
  text?: string;
  protected?: boolean;
  hidden?: boolean;
}

export interface PeekRoom {
  room_id: string;
  room_name: string;
  game_mode: "team" | "individual";
  status: RoomStatus;
  player_count: number;
  max_players: number;
  my_player: { id: string; name: string; student_number: number | null; avatar: string } | null;
}

export interface StudentView {
  server_now: string;
  room: {
    id: string;
    code: string;
    name: string;
    mode: "team" | "individual";
    status: RoomStatus;
    announcement: string | null;
    settings: {
      answerFormat: "lml" | "ml";
      hintsEnabled: boolean;
      protectEnabled: boolean;
      supplyEnabled: boolean;
      showRanking: "all" | "top3" | "none";
      showMatchHints: boolean;
      soundLocked: boolean;
      rpsSeconds: number;
      exchangeSeconds: number;
      teamWinRule: "all" | "ratio";
      step: 100 | 10;
      handSize?: number;
      measure?: MeasureSetting;
      exchangeQuiz?: boolean;
    };
  };
  round: {
    id: string;
    no: number;
    status: RoundStatus;
    started_at: string;
    ends_at: string | null;
    paused_at: string | null;
    finished_at: string | null;
    finish_reason: string | null;
  } | null;
  me: { id: string; name: string; student_number: number | null; avatar: string; team_id: string | null; teacher_message: string | null };
  team: {
    id: string;
    name: string;
    avatar: string;
    color: string;
    members: { id: string; name: string; avatar: string; is_me: boolean; online: boolean; question_completed: boolean; mission_completed: boolean; progress: number | null }[];
  } | null;
  state: {
    question: { kind: "add" | "sub"; a: number; b: number; a_format: VolumeFormat; b_format: VolumeFormat; text: string };
    question_completed: boolean;
    target_ml: number | null;
    /** 들이 / 무게 (이전 서버는 보내지 않음 → 들이) */
    target_unit?: Measure;
    /** 모아야 하는 같은 카드 수 (이전 서버는 보내지 않음 → 2) */
    hand_size?: number;
    wrong_attempts: number;
    hints_used: number;
    hint_granted: number;
    mission_completed: boolean;
    completed_at: string | null;
    completion_seq: number | null;
    phase: Phase;
    searching_since: string | null;
    wins: number;
    losses: number;
    draws: number;
    lose_streak: number;
    exchange_count: number;
    extra_solved: number;
    supply: { eligible: boolean; reason: string | null; remaining: number; used: number };
    offer: {
      id: string;
      status: "question" | "choosing";
      question_type: "to_ml" | "to_lml" | "to_g" | "to_kgg";
      question_text: string;
      wrong_answers: number;
      wrong_picks: number;
      cards: CardView[];
    } | null;
    hand: CardView[];
    last_exchange: { id: string; kind: string; at: string; gave: CardView; got: CardView } | null;
  } | null;
  match: {
    id: string;
    status: "choosing" | "exchange" | "finished" | "cancelled";
    result: string | null;
    rps_round: number;
    side: "a" | "b";
    selection_deadline: string | null;
    exchange_deadline: string | null;
    my_choice: RpsChoice | null;
    opponent_chosen: boolean;
    last_reveal: { round: number; outcome: string; at: string; mine: RpsChoice | null; theirs: RpsChoice | null; my_auto: boolean | null } | null;
    i_won: boolean;
    computer_won: boolean | null;
    /** 이긴 학생이 교환 문제를 아직 풀지 않음 (이전 서버는 보내지 않음) */
    quiz_pending?: boolean;
    /** 이긴 학생에게만: 교환 문제 (답은 오지 않는다) */
    quiz?: { kind: "to_ml" | "to_lml" | "to_g" | "to_kgg"; text: string; wrong: number } | null;
    opponent: {
      is_computer: boolean;
      name: string;
      avatar: string;
      online?: boolean;
      team: { name: string; color: string; avatar: string } | null;
      cards: CardView[];
    };
  } | null;
  board: {
    total: number;
    completed: number;
    winner_team_id: string | null;
    teams: { id: string; name: string; avatar: string; color: string; members: number; completed: number; last_done_at: string | null }[] | null;
    finishers: { id: string; name: string; avatar: string; completed_at: string; seq: number }[];
  } | null;
  cheers: { id: number; from: string; avatar: string; cheer: string; at: string }[];
}

export interface TeacherPlayer {
  id: string;
  name: string;
  student_number: number | null;
  avatar: string;
  team_id: string | null;
  is_bot: boolean;
  dev_offline: boolean;
  online: boolean;
  last_seen_at: string;
  joined_at: string;
  teacher_message: string | null;
  state: {
    question: string;
    answer_ml: number;
    target_ml: number;
    target_unit?: Measure;
    question_completed: boolean;
    question_completed_at: string | null;
    wrong_attempts: number;
    hints_used: number;
    hint_granted: number;
    mission_completed: boolean;
    completed_at: string | null;
    completion_seq: number | null;
    phase: Phase;
    wins: number;
    losses: number;
    draws: number;
    lose_streak: number;
    exchange_count: number;
    supply_used: number;
    supply_tokens: number;
    extra_solved: number;
    reclaimed: boolean;
    current_match_id: string | null;
    hand: { id: string; value_ml: number; format?: VolumeFormat; text: string; protected: boolean }[];
  } | null;
}

export interface TeacherView {
  sync_delays?: { player_id: string; operation: string; issue: "NETWORK" | "SERVER_TIMEOUT" | "REQUEST_TIMEOUT" | "SLOW"; ms: number; at: string }[];
  server_now: string;
  room: {
    id: string;
    code: string;
    name: string;
    mode: "team" | "individual";
    status: RoomStatus;
    settings: import("./game/settings").RoomSettings;
    announcement: string | null;
    dev_mode: boolean;
    created_at: string;
    expires_at: string;
  };
  round: {
    id: string;
    round_no: number;
    status: RoundStatus;
    started_at: string;
    ends_at: string | null;
    paused_at: string | null;
    finished_at: string | null;
    finish_reason: string | null;
    winner_team_id: string | null;
    first_finisher_id: string | null;
    settings?: Partial<import("./game/settings").RoomSettings>;
  } | null;
  rounds: { id: string; no: number; status: RoundStatus; started_at: string; finished_at: string | null }[];
  teams: { id: string; name: string; avatar: string; color: string; sort_order: number }[];
  players: TeacherPlayer[];
  matches: { id: string; a: string; b: string | null; kind: "player" | "computer"; computer_name: string | null; status: string; rps_round: number; winner_id: string | null }[];
  card_stats: { hand: number; supply: number; offer: number; computer: number; minted: number; total: number } | null;
  events: { id: number; type: string; player_id: string | null; player_name?: string | null; data: Record<string, unknown>; at: string }[];
}

export interface DisplayView {
  server_now: string;
  room: { id: string; code: string; name: string; mode: "team" | "individual"; status: RoomStatus; announcement: string | null; showRanking: string; teamWinRule: string; handSize?: number };
  round: { id: string; no: number; status: RoundStatus; started_at: string; ends_at: string | null; paused_at: string | null; finished_at: string | null; winner_team_id: string | null } | null;
  teams: { id: string; name: string; avatar: string; color: string; members: { id: string; name: string; avatar: string; completed: boolean; completed_at: string | null; matching: number; away?: boolean }[] }[];
  players: { id: string; name: string; avatar: string; team_id: string | null; completed: boolean; completed_at: string | null; matching: number; away?: boolean }[];
}

export interface ResultsView {
  /** mode·settings는 그 회차를 시작할 때의 값. legacy: 기록 보존 이전 회차(당시 모둠 정보 없음) */
  room: { id: string; name: string; mode: "team" | "individual"; code: string; settings: import("./game/settings").RoomSettings; legacy?: boolean };
  round: TeacherView["round"] & { round_no: number };
  teams: { id: string; name: string; avatar: string; color: string }[];
  players: {
    id: string;
    name: string;
    student_number: number | null;
    avatar: string;
    team_id: string | null;
    status: string;
    is_bot: boolean;
    question: { kind: "add" | "sub"; a: number; b: number; a_format: string; b_format: string; text: string; answer_ml: number; level: string };
    attempts: { answer: number; l: number | null; ml: number | null; correct: boolean; at: string }[];
    supply_questions: { text: string; wrong_answers: number; wrong_picks: number; status: string }[];
    state: {
      question_completed: boolean;
      question_completed_at: string | null;
      mission_completed: boolean;
      completed_at: string | null;
      completion_seq: number | null;
      phase?: Phase;
      reclaimed?: boolean;
      wrong_attempts: number;
      hints_used: number;
      wins: number;
      losses: number;
      draws: number;
      exchange_count: number;
      supply_used: number;
      extra_tried: number;
      extra_solved: number;
      target_ml: number;
      target_unit?: Measure;
    };
    final_cards: string[];
  }[];
}
