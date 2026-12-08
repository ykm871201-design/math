"use client";

/** 이 기기에서 만든 게임방의 관리 키 (다른 기기에서 관리 권한을 가져올 때 필요) */
const KEY = "potion-admin-keys";

export function saveAdminKey(roomId: string, code: string, key: string) {
  const all = loadAdminKeys();
  all[roomId] = { code, key };
  localStorage.setItem(KEY, JSON.stringify(all));
}

export function loadAdminKeys(): Record<string, { code: string; key: string }> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}
