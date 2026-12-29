"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { ensureSession, supabase } from "./supabase/client";
import { withDeadline } from "./supabase/deadline";
import { GameError, rpc } from "./supabase/rpc";
import { LiveSync } from "./liveSync";

/**
 * 비공개 Broadcast 채널 주제. DB 함수가 realtime.send로 작은 신호를 보낸다.
 * - room:<방 id>   방 전체 변화 (상태, 일시정지, 공지, 진행률, 모둠)
 * - act:<방 id>    교사용 활동 신호 (학생 행동마다)
 * - player:<학생 id> 내 손패·매칭 변화
 */
export type SignalTopic = `room:${string}` | `act:${string}` | `player:${string}`;

interface Options<T> {
  /** 화면 데이터를 다시 받아 오는 함수 (RPC) */
  load: () => Promise<T>;
  /** Realtime 신호 주제 목록 — 신호가 오면 load를 다시 실행 */
  topics: SignalTopic[] | ((data: T | null) => SignalTopic[]);
  /** 놓친 신호를 대비한 보조 확인 주기(ms) */
  pollMs: number;
  /** 첫 알림부터 이 시간 동안 들어온 갱신 요청을 한 번에 처리한다. */
  batchMs?: number;
  /** 버전 변화가 없어도 이 시간이 지나면 다시 불러온다(ms). 남은 시간·보급 대기처럼 시간에 따라 바뀌는 정보용 */
  maxStaleMs?: number;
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
  delayed: boolean;
  refresh: () => void;
  serverNow: () => number;
}

/**
 * Realtime Broadcast 신호를 구독하고, 신호가 오면 화면 데이터를 다시 받아 온다.
 * 매초 전체 데이터를 다시 받는 방식이 아니라 변경이 있을 때만 받는다.
 * 하트비트/보조 확인은 Realtime 연결이 끊겼을 때 놓친 변경을 메우기 위한 것.
 */
export function useLiveView<T extends { server_now?: string }>(opts: Options<T>): LiveView<T> {
  const { enabled = true, maxStaleMs = 15_000 } = opts;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<GameError | null>(null);
  const [offsetMs, setOffsetMs] = useState(0);
  const [slowView, setSlowView] = useState(false);
  const [slowBeat, setSlowBeat] = useState(false);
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
  const [sync] = useState(() => new LiveSync());
  const staleRef = useRef(maxStaleMs);
  useEffect(() => {
    staleRef.current = maxStaleMs;
  }, [maxStaleMs]);
  const alive = useRef(true);
  const offsetRef = useRef(0);

  const batchMs = opts.batchMs ?? 60;
  const doLoad = useCallback(async function load() {
    timer.current = null;
    if (!alive.current) return;
    if (inflight.current) {
      dirty.current = true;
      return;
    }
    inflight.current = true;
    dirty.current = false;
    const snap = sync.beginLoad();
    const t0 = Date.now();
    const slow = setTimeout(() => { if (alive.current) setSlowView(true); }, 2500);
    try {
      const v = await loadRef.current();
      const t1 = Date.now();
      if (!alive.current) return;
      // 재시도·장시간 지연된 표본은 카운트다운 기준을 흔들지 않게 제외한다.
      if (v?.server_now && (t1 - t0 < 2000 || sync.lastOkAt === null)) {
        const off = Date.parse(v.server_now) - (t0 + t1) / 2;
        if (Number.isFinite(off)) {
          offsetRef.current = off;
          setOffsetMs(off);
        }
      }
      sync.loadOk(snap, t1);
      setSlowView(false);
      setData(v);
      setError(null);
    } catch (e) {
      sync.loadFailed();
      const err = e instanceof GameError ? e : new GameError(e);
      if (alive.current) {
        setError(err);
        setSlowView(true);
      }
    } finally {
      clearTimeout(slow);
      inflight.current = false;
      // 실패한 조회 중 받은 신호도 버리지 않는다. 연속 실패 시 재요청 폭주를 막는다.
      if (dirty.current && alive.current && !timer.current) {
        timer.current = setTimeout(() => void load(), sync.failed ? 1200 + Math.random() * 800 : batchMs);
      }
    }
  }, [batchMs, sync]);

  const refresh = useCallback(() => {
    if (!alive.current || timer.current) return;
    if (inflight.current) {
      dirty.current = true;
      return;
    }
    timer.current = setTimeout(() => void doLoad(), batchMs);
  }, [batchMs, doLoad]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  // 처음 불러오기
  useEffect(() => {
    if (enabled) void doLoad();
  }, [enabled, doLoad]);

  // Realtime 구독 (주제마다 비공개 Broadcast 채널 하나)
  const topicList = typeof opts.topics === "function" ? opts.topics(data) : opts.topics;
  const topicKey = topicList.join("|");
  useEffect(() => {
    if (!enabled || !topicKey) return;
    const topics = topicKey.split("|");
    // 다른 방·다른 학생 채널로 바뀌면 예전 버전 번호와 비교하면 안 된다
    sync.reset();
    let chans: RealtimeChannel[] = [];
    let cancelled = false;
    let attempt = 0;
    let gen = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    // sweep: 다시 연결할 때만 같은 주제의 남은 채널까지 지운다.
    // 정리(cleanup)할 때는 내 채널만 지워야, 주제가 겹치는 새 구독의 채널을 지우지 않는다.
    const drop = async (sweep: boolean) => {
      const old = chans;
      chans = [];
      const sb = supabase();
      // 같은 주제의 채널이 남아 있으면 supabase-js가 그 채널을 다시 돌려주므로 먼저 확실히 지운다.
      const stale = sb.getChannels().filter((c) => old.includes(c) || (sweep && topics.some((t) => c.topic === "realtime:" + t)));
      await Promise.all(stale.map((c) => sb.removeChannel(c).catch(() => undefined)));
    };

    // 연결이 끊기면 지수 백오프(1s, 2s, 4s … 최대 30s + 무작위 여유)로 다시 구독한다.
    const scheduleRetry = () => {
      if (cancelled || retryTimer) return;
      const base = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
      attempt += 1;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        void connect();
      }, base + Math.floor(Math.random() * 500));
    };

    const connect = async () => {
      if (cancelled) return;
      const my = ++gen;
      setRealtimeOk(false);
      try {
        await withDeadline(12_000, async (signal) => {
          await drop(true);
          if (cancelled || my !== gen || signal.aborted) return;
          await ensureSession();
          if (cancelled || my !== gen || signal.aborted) return;
          await supabase().realtime.setAuth();
        });
      } catch {
        if (my !== gen) return;
        setRealtimeOk(false);
        scheduleRetry();
        return;
      }
      if (cancelled || my !== gen) return;
      const sb = supabase();
      const ok = new Set<string>();
      chans = topics.map((topic) => {
        const channelName = process.env.NEXT_PUBLIC_MATH_SCHEMA === "math_game" ? "math_game:" + topic : topic;
        const ch = sb.channel(channelName, { config: { private: true } });
        ch.on("broadcast", { event: "sig" }, (msg) => {
          if (cancelled || my !== gen) return;
          const ver = Number((msg.payload as { v?: number } | undefined)?.v ?? 0);
          if (topic.startsWith("player:")) sync.signal("player", ver);
          else if (topic.startsWith("room:")) sync.signal("room", ver);
          refresh();
        });
        ch.subscribe((status) => {
          if (cancelled || my !== gen) return; // 이미 교체된 채널의 소식은 무시
          if (status === "SUBSCRIBED") {
            ok.add(topic);
            if (ok.size === topics.length) {
              attempt = 0;
              if (retryTimer) {
                clearTimeout(retryTimer);
                retryTimer = null;
              }
              setRealtimeOk(true);
              refresh(); // 구독 전 사이에 바뀐 내용 반영
            }
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            ok.delete(topic);
            setRealtimeOk(false);
            scheduleRetry();
          }
        });
        return ch;
      });
    };

    const onOnline = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      attempt = 0;
      void connect();
    };

    void connect();
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      gen += 1;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
      setRealtimeOk(false);
      void drop(false);
    };
  }, [enabled, topicKey, refresh, sync]);

  const realtimeOkRef = useRef(realtimeOk);
  useEffect(() => {
    realtimeOkRef.current = realtimeOk;
  }, [realtimeOk]);

  // 하트비트 / 보조 확인
  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    let inBeat = false;
    let t: ReturnType<typeof setTimeout> | undefined;
    const beat = async () => {
      if (stop || inBeat) return; // 이전 하트비트가 아직 진행 중이면 겹치지 않게
      inBeat = true;
      let retry = false;
      const slow = hbRef.current ? setTimeout(() => { if (!stop) setSlowBeat(true); }, 2500) : undefined;
      try {
        if (hbRef.current) {
          const hb = await hbRef.current();
          if (stop) return;
          setSlowBeat(false);
          sync.heartbeat(hb);
          // 놓친 신호, 실패했던 불러오기, Realtime 끊김, 오래된 화면(시간에 따라 바뀌는 정보) 중 하나면 다시 불러온다
          if (sync.needsRefresh(Date.now(), realtimeOkRef.current, staleRef.current)) refresh();
        } else {
          refresh();
        }
      } catch (e) {
        // 퇴장·강퇴는 삼키지 않고 화면에 알린다. 그 밖의 오류는 다음 주기에 다시.
        const ge = e instanceof GameError ? e : new GameError(e);
        if (!stop) {
          setSlowBeat(true);
          retry = ge.code === "NETWORK" || ge.code === "REQUEST_TIMEOUT";
        }
        if (!stop && alive.current && (ge.code === "KICKED" || ge.code === "NOT_IN_ROOM")) setError(ge);
      } finally {
        clearTimeout(slow);
        inBeat = false;
      }
      if (stop) return;
      clearTimeout(t);
      const delay = retry ? 1500 + Math.random() * 1000 : opts.pollMs;
      t = setTimeout(beat, document.hidden ? opts.pollMs * 2 : delay);
    };
    t = setTimeout(beat, hbRef.current ? 300 : opts.pollMs);
    const onVis = () => {
      if (!document.hidden && !inBeat) {
        clearTimeout(t);
        void beat();
      }
    };
    const onOnline = () => {
      refresh();
      onVis();
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", onOnline);
    return () => {
      stop = true;
      clearTimeout(t);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", onOnline);
    };
  }, [enabled, opts.pollMs, refresh, sync]);

  const serverNow = useCallback(() => Date.now() + offsetRef.current, []);

  return { data, error, offsetMs, realtimeOk, delayed: slowView || slowBeat, refresh, serverNow };
}

/** 남은 초 (마감·멈춘 시각이 잘못된 값이면 null) */
export function secondsLeft(deadline: string | null | undefined, now: number, frozenAt?: string | null): number | null {
  if (!deadline) return null;
  const end = Date.parse(deadline);
  const at = frozenAt ? Date.parse(frozenAt) : now;
  if (!Number.isFinite(end) || !Number.isFinite(at)) return null;
  return Math.max(0, Math.ceil((end - at) / 1000));
}

/** 서버 시각 기준 남은 초. 0이 되면 다시 그리기를 멈춘다. */
export function useCountdown(deadline: string | null | undefined, serverNow: () => number, frozenAt?: string | null): number | null {
  const [, setTick] = useState(0);
  const left = secondsLeft(deadline, serverNow(), frozenAt);
  const running = !!deadline && !frozenAt && left !== null && left > 0;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTick((x) => x + 1), 250);
    return () => clearInterval(id);
  }, [running, deadline]);
  return left;
}

/** 마감 시각이 지나면 한 번 서버 정비(tick)를 요청하고 다시 불러온다. */
export function useDeadlineTick(roomId: string | null, deadline: string | null | undefined, serverNow: () => number, onDone: () => void) {
  useEffect(() => {
    if (!roomId || !deadline) return;
    let alive = true;
    // 반 전체가 같은 순간에 tick을 보내지 않도록 200~1500ms 무작위로 흩어 보낸다.
    const jitter = 200 + Math.floor(Math.random() * 1300);
    const ms = Date.parse(deadline) - serverNow() + jitter;
    let t: ReturnType<typeof setTimeout>;
    // 다른 처리가 서버 잠금을 쥐고 있으면(busy) 잠깐 뒤 다섯 번까지 다시 요청한다.
    const run = async (tries: number) => {
      let busy = false;
      try {
        const res = await rpc<{ busy?: boolean }>("tick", { p_room_id: roomId });
        busy = !!res?.busy;
      } catch {
        /* 하트비트가 다시 처리 */
      }
      if (!alive) return;
      if (busy && tries < 5) {
        t = setTimeout(() => void run(tries + 1), 400 + Math.floor(Math.random() * 600));
        return;
      }
      onDone();
    };
    t = setTimeout(() => void run(0), Math.max(jitter, ms));
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [roomId, deadline, serverNow, onDone]);
}
