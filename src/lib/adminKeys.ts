"use client";

import { STORAGE_KEYS, storageGetJson, storageSet } from "@/lib/storage";

/** 이 기기에서 만든 게임방의 관리 키 (다른 기기에서 관리 권한을 가져올 때 필요) */
const KEY = STORAGE_KEYS.adminKeys;

/** 저장에 실패하면(저장 불가 기기) false — 화면에서 관리 키를 꼭 적어 두도록 안내한다 */
export function saveAdminKey(roomId: string, code: string, key: string): boolean {
  const all = loadAdminKeys();
  all[roomId] = { code, key };
  return storageSet("local", KEY, JSON.stringify(all));
}

export function loadAdminKeys(): Record<string, { code: string; key: string }> {
  const v = storageGetJson<Record<string, { code: string; key: string }>>("local", KEY, {});
  return v && typeof v === "object" ? v : {};
}
