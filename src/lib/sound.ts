"use client";

import { getPrefs } from "./prefs";

/**
 * 효과음·배경음악을 Web Audio로 직접 만들어 낸다(외부 음원 파일 없음).
 * 기본은 꺼짐. 처음 화면을 터치/클릭한 뒤에만 소리를 낼 수 있다(브라우저 정책).
 * 선생님이 "소리 잠금"을 켜면 학생 기기에서는 소리를 내지 않는다.
 */
export type Sfx =
  | "tap" | "correct" | "wrong" | "search" | "found" | "rps" | "win" | "lose" | "draw"
  | "swap" | "complete" | "fanfare" | "supply" | "cheer" | "tick" | "pause";

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let locked = false; // 교사 소리 잠금
let musicTimer: ReturnType<typeof setInterval> | null = null;

export function setSoundLocked(v: boolean) {
  locked = v;
  if (v) stopMusic();
}

function ac(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!C) return null;
    ctx = new C();
    master = ctx.createGain();
    master.gain.value = 0.35;
    master.connect(ctx.destination);
  }
  return ctx;
}

/** 잠들어 있는(suspended) 또는 iOS에서 끊긴(interrupted) 오디오를 다시 깨운다. */
function wake(c: AudioContext) {
  const st = c.state as AudioContextState | "interrupted";
  if (st === "suspended" || st === "interrupted") void c.resume().catch(() => undefined);
}

let unlockInstalled = false;
let musicStartedByGesture = false;

/**
 * 사용자 동작(터치·키 입력) 때마다 오디오가 멈춰 있으면 다시 깨운다.
 * 탭 전환, 전화 수신(iOS) 등으로 오디오가 멈춘 뒤에도 다음 터치에서 소리가 돌아온다.
 */
export function installAudioUnlock() {
  if (typeof window === "undefined" || unlockInstalled) return;
  unlockInstalled = true;
  const unlock = () => {
    const c = ac();
    if (c) wake(c);
    if (!musicStartedByGesture) {
      musicStartedByGesture = true;
      if (getPrefs().music && !locked) startMusic();
    }
  };
  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && ctx) wake(ctx);
  });
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = "sine", vol = 0.5, glideTo?: number) {
  const c = ac();
  if (!c || !master) return;
  const t = c.currentTime + start;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (glideTo) o.frequency.exponentialRampToValueAtTime(glideTo, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function noise(start: number, dur: number, vol = 0.2, hp = 2000) {
  const c = ac();
  if (!c || !master) return;
  const len = Math.floor(c.sampleRate * dur);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const s = c.createBufferSource();
  s.buffer = buf;
  const f = c.createBiquadFilter();
  f.type = "highpass";
  f.frequency.value = hp;
  const g = c.createGain();
  g.gain.value = vol;
  s.connect(f).connect(g).connect(master);
  s.start(c.currentTime + start);
}

const NOTE = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

export function play(name: Sfx) {
  if (locked || !getPrefs().sound) return;
  const c = ac();
  if (!c) return;
  if (c.state !== "running") {
    wake(c); // 사용자 동작 안에서 불렸다면 다음 소리부터 다시 난다
    return;
  }
  switch (name) {
    case "tap": tone(880, 0, 0.06, "triangle", 0.25); break;
    case "correct": [72, 76, 79, 84].forEach((n, i) => tone(NOTE(n), i * 0.08, 0.25, "triangle", 0.4)); break;
    case "wrong": tone(330, 0, 0.18, "sine", 0.3, 250); tone(262, 0.16, 0.25, "sine", 0.3, 200); break;
    case "search": tone(NOTE(79), 0, 0.12, "sine", 0.2); tone(NOTE(84), 0.14, 0.12, "sine", 0.2); break;
    case "found": [67, 72, 79].forEach((n, i) => tone(NOTE(n), i * 0.06, 0.2, "square", 0.12)); break;
    case "rps": noise(0, 0.08, 0.25, 3000); tone(520, 0, 0.08, "triangle", 0.3); break;
    case "win": [72, 76, 79, 84, 88].forEach((n, i) => tone(NOTE(n), i * 0.07, 0.3, "triangle", 0.35)); break;
    case "lose": [67, 64, 60].forEach((n, i) => tone(NOTE(n), i * 0.12, 0.3, "sine", 0.25)); break;
    case "draw": tone(NOTE(72), 0, 0.15, "triangle", 0.25); tone(NOTE(72), 0.18, 0.15, "triangle", 0.25); break;
    case "swap": tone(600, 0, 0.25, "sine", 0.25, 1200); noise(0.05, 0.2, 0.08, 5000); break;
    case "complete":
      [60, 64, 67, 72, 76, 79, 84].forEach((n, i) => tone(NOTE(n), i * 0.07, 0.4, "triangle", 0.35));
      noise(0.5, 0.6, 0.06, 6000);
      break;
    case "fanfare":
      [[67, 0], [72, 0.15], [76, 0.3], [79, 0.45], [76, 0.6], [79, 0.75], [84, 0.9]].forEach(([n, t]) => tone(NOTE(n), t, 0.35, "square", 0.12));
      break;
    case "supply": tone(NOTE(84), 0, 0.12, "triangle", 0.3); tone(NOTE(91), 0.1, 0.3, "triangle", 0.3); break;
    case "cheer": tone(NOTE(81), 0, 0.1, "sine", 0.25); tone(NOTE(86), 0.09, 0.18, "sine", 0.25); break;
    case "tick": tone(1200, 0, 0.03, "square", 0.08); break;
    case "pause": tone(NOTE(72), 0, 0.25, "sine", 0.3); tone(NOTE(67), 0.2, 0.35, "sine", 0.3); break;
  }
}

/** 오르골 느낌의 아주 작은 배경음악 (반복) */
export function startMusic() {
  if (locked || musicTimer) return;
  const c = ac();
  if (!c) return;
  const melody = [76, 79, 81, 79, 76, 74, 72, 74, 76, 0, 72, 74, 76, 79, 76, 74, 72, 0, 69, 72, 74, 72, 69, 67, 69, 72, 0, 0];
  let i = 0;
  musicTimer = setInterval(() => {
    if (!getPrefs().music || locked) return stopMusic();
    if (c.state !== "running") return;
    const n = melody[i % melody.length];
    if (n) tone(NOTE(n + 12), 0, 0.6, "sine", 0.06);
    if (i % 4 === 0) tone(NOTE([48, 45, 41, 43][Math.floor(i / 4) % 4]), 0, 1.2, "triangle", 0.04);
    i++;
  }, 360);
}

export function stopMusic() {
  if (musicTimer) clearInterval(musicTimer);
  musicTimer = null;
}
