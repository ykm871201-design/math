"use client"; // 오류 경계는 클라이언트 컴포넌트여야 한다

import { useEffect } from "react";
import Link from "next/link";
import { Animal } from "@/components/art/Animal";

/** 화면을 그리다 예상하지 못한 오류가 났을 때: 아이도 알아볼 수 있게 안내하고 다시 시도할 수 있게 한다 */
export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="parchment flex max-w-md flex-col items-center gap-3 rounded-3xl p-6 text-center" role="alert">
        <Animal id="owl" size={96} mood="sad" />
        <h1 className="font-display text-3xl">앗, 화면에 문제가 생겼어요</h1>
        <p className="text-wood">잠깐 연결이 흔들렸을 수 있어요. 「다시 시도」를 눌러 보고, 그래도 안 되면 선생님께 알려 주세요.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button className="btn btn-gold" onClick={() => retry()}>
            다시 시도
          </button>
          <Link href="/" className="btn btn-paper">
            처음으로
          </Link>
        </div>
      </div>
    </main>
  );
}
