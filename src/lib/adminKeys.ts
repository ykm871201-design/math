"use client";

import { STORAGE_KEYS, storageGetJson, storageSet } from "@/lib/storage";

/** 이 기기에서 만든 게임방의 관리 키 (다른 기기에서 관리 권한을 가져올 때 필요) */
const KEY = STORAGE_KEYS.adminKeys;

export type AdminKeys = Record<string, { code: string; key: string }>;

/** 저장된 값이 깨졌거나(배열·문자열 등) 항목 모양이 다르면 그 부분은 버린다 */
export function sanitizeAdminKeys(v: unknown): AdminKeys {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: AdminKeys = {};
  for (const [id, e] of Object.entries(v as Record<string, unknown>)) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    const { code, key } = e as { code?: unknown; key?: unknown };
    if (typeof code === "string" && typeof key === "string" && code && key) out[id] = { code, key };
  }
  return out;
}

export function loadAdminKeys(): AdminKeys {
  return sanitizeAdminKeys(storageGetJson<unknown>("local", KEY, {}));
}

/** 저장에 실패하면(저장 불가 기기) false — 화면에서 관리 키를 꼭 적어 두도록 안내한다 */
export function saveAdminKey(roomId: string, code: string, key: string): boolean {
  const all = loadAdminKeys();
  all[roomId] = { code, key };
  return storageSet("local", KEY, JSON.stringify(all));
}

export function removeAdminKey(roomId: string): void {
  const all = loadAdminKeys();
  if (!(roomId in all)) return;
  delete all[roomId];
  storageSet("local", KEY, JSON.stringify(all));
}

/**
 * 이 기기에 관리 키는 남아 있지만 지금 로그인(익명 계정)에는 연결되지 않은 게임방.
 * 접속 정보를 지우면 계정이 바뀌어 「내 게임방」 목록에서 사라지므로, 여기서 한 번에 다시 가져올 수 있게 한다.
 */
export function restorableRooms(saved: AdminKeys, myRoomIds: Iterable<string>): { roomId: string; code: string; key: string }[] {
  const mine = new Set(myRoomIds);
  return Object.entries(saved)
    .filter(([id]) => !mine.has(id))
    .map(([roomId, e]) => ({ roomId, ...e }));
}
