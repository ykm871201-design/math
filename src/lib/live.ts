"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { ensureSession, supabase } from "./supabase/client";
import { GameError, rpc } from "./supabase/rpc";

export interface SignalSub {
  table: "room_signals" | "room_activity" | "player_signals";
  filter: string; // 예: room_id=eq.xxx
}

interface Options<T> {
  /** 화면 데이터를 다시 받아 오는 함수 (RPC) */
  load: () => Promise<T>;
  /** Realtime 신호 구독 목록 — 신호가 오면 load를 다시 실행 */
  subs: SignalSub[] | ((data: T | null) => SignalSub[]);
  /** 놓친 신호를 대비한 보조 확인 주기(ms) */
  pollMs: number;
  /** 학생용: 하트비트 RPC (접속 유지 + 서버 정비 + 버전 확인) */
  heartbeat?: () => Promise<{ room_version: number; player_version: number | null }>;
  enabled?: boolean;
}

export interface LiveView<T> {
  data: T | null;
  error: GameError | null;
  /** 서버 시각 - 내 기기 시각 (ms) */
  offsetMs: number;
  realtimeOk: boolean;
  refresh: () => void;
  serverNow: () => number;
}

/**
 * Realtime 신호(작은 버전 행)를 구독하고, 신호가 오면 화면 데이터를 다시 받아 온다.
 * 매초 전체 데이터를 다시 받는 방식이 아니라 변경이 있을 때만 받는다.
 * 하트비트/보조 확인은 Realtime 연결이 끊겼을 때 놓친 변경을 메우기 위한 것.
 */
export function useLiveView<T extends { server_now?: string }>(opts: Options<T>): LiveView<T> {
  const { enabled = true } = opts;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<GameError | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [realtimeOk, setRealtimeOk] = useState(false);

  const loadRef = useRef(opts.load);
  const hbRef = useRef(opts.heartbeat);
  useEffect(() => {
    loadRef.current = opts.load;
    hbRef.current = opts.heartbeat;
  });

  const inflight = useRef(false);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seen = useRef({ room: -1, player: -1 });
  const alive = useRef(true);

  const doLoad = useCallback(async () => {
    if (inflight.current) {
      dirty.current = true;
      return;
    }
    inflight.current = true;
    try {
      do {
        dirty.current = false;
        const t0 = Date.now();
        const v = await loadRef.current();
        const t1 = Date.now();
        if (!alive.current) return;
        if (v && v.server_now) setOffsetMs(Date.parse(v.server_now) - (t0 + t1) / 2);
        setData(v);
        setError(null);
      } while (dirty.current && alive.current);
    } catch (e) {
      if (alive.current) setError(e instanceof GameError ? e : new GameError(e));
    } finally {
      inflight.current = false;
    }
  }, []);

  const refresh = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void doLoad(), 60);
  }, [doLoad]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  // 처음 불러오기
  useEffect(() => {
    if (enabled) void doLoad();
  }, [enabled, doLoad]);

  // Realtime 구독
  const subList = typeof opts.subs === "function" ? opts.subs(data) : opts.subs;
  const subKey = subList.map((s) => s.table + ":" + s.filter).join("|");
  useEffect(() => {
    if (!enabled || !subKey) return;
    let ch: RealtimeChannel | null = null;
    let cancelled = false;
    (async () => {
      await ensureSession();
      if (cancelled) return;
      const sb = supabase();
      ch = sb.channel("sig-" + Math.random().toString(36).slice(2));
      for (const s of subKey.split("|")) {
        const [table, filter] = s.split(":");
        ch.on("postgres_changes", { event: "*", schema: "public", table, filter }, (p) => {
          const ver = Number((p.new as { version?: number })?.version ?? 0);
          if (table === "player_signals") seen.current.player = Math.max(seen.current.player, ver);
          else if (table === "room_signals") seen.current.room = Math.max(seen.current.room, ver);
          refresh();
        });
      }
      ch.subscribe((status) => {
        if (cancelled) return;
        if (status === "SUBSCRIBED") {
          setRealtimeOk(true);
          refresh(); // 구독 전 사이에 바뀐 내용 반영
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          setRealtimeOk(false);
        }
      });
    })().catch(() => setRealtimeOk(false));
    return () => {
      cancelled = true;
      if (ch) void supabase().removeChannel(ch);
    };
  }, [enabled, subKey, refresh]);

  const realtimeOkRef = useRef(realtimeOk);
  useEffect(() => {
    realtimeOkRef.current = realtimeOk;
  }, [realtimeOk]);

  // 하트비트 / 보조 확인
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout>;
    const beat = async () => {
      if (stop) return;
      try {
        if (hbRef.current) {
          const hb = await hbRef.current();
          const missedRoom = hb.room_version > seen.current.room;
          const missedPlayer = hb.player_version != null && hb.player_version > seen.current.player;
          seen.current.room = Math.max(seen.current.room, hb.room_version);
          if (hb.player_version != null) seen.current.player = Math.max(seen.current.player, hb.player_version);
          if (missedRoom || missedPlayer || !realtimeOkRef.current) refresh();
        } else {
          refresh();
        }
      } catch {
        /* 다음 주기에 다시 */
      }
      t = setTimeout(beat, document.hidden ? opts.pollMs * 2 : opts.pollMs);
    };
    t = setTimeout(beat, hbRef.current ? 300 : opts.pollMs);
    const onVis = () => {
      if (!document.hidden) {
        clearTimeout(t);
        void beat();
      }
    };
    const onOnline = () => refresh();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", onOnline);
    return () => {
      stop = true;
      clearTimeout(t);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onOnline);
    };
  }, [enabled, opts.pollMs, refresh]);

  const offsetRef = useRef(offsetMs);
  useEffect(() => {
    offsetRef.current = offsetMs;
  }, [offsetMs]);
  const serverNow = useCallback(() => Date.now() + offsetRef.current, []);

  return { data, error, offsetMs, realtimeOk, refresh, serverNow };
}

/** 서버 시각 기준 남은 초. 1초마다 다시 그린다. */
export function useCountdown(deadline: string | null | undefined, serverNow: () => number, frozenAt?: string | null): number | null {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!deadline || frozenAt) return;
    const id = setInterval(() => setTick((x) => x + 1), 250);
    return () => clearInterval(id);
  }, [deadline, frozenAt]);
  if (!deadline) return null;
  const end = Date.parse(deadline);
  const now = frozenAt ? Date.parse(frozenAt) : serverNow();
  return Math.max(0, Math.ceil((end - now) / 1000));
}

/** 마감 시각이 지나면 한 번 서버 정비(tick)를 요청하고 다시 불러온다. */
export function useDeadlineTick(roomId: string | null, deadline: string | null | undefined, serverNow: () => number, onDone: () => void) {
  useEffect(() => {
    if (!roomId || !deadline) return;
    const ms = Date.parse(deadline) - serverNow() + 400;
    const t = setTimeout(async () => {
      try {
        await rpc("tick", { p_room_id: roomId });
      } catch {
        /* 하트비트가 다시 처리 */
      }
      onDone();
    }, Math.max(200, ms));
    return () => clearTimeout(t);
  }, [roomId, deadline, serverNow, onDone]);
}
