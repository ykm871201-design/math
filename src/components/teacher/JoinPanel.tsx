"use client";

import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Copy, Expand } from "lucide-react";
import { Modal, toast } from "@/components/ui/kit";
import type { TeacherView } from "@/lib/types";

export function joinUrl(code: string) {
  return `${window.location.origin}/play/${code}`;
}

export function JoinPanel({ v }: { v: TeacherView }) {
  const [big, setBig] = useState(false);
  const url = joinUrl(v.room.code);
  return (
    <section className="parchment flex flex-col items-center rounded-3xl p-4 text-center">
      <h2 className="text-xl">학생 참여 방법</h2>
      <p className="text-sm text-wood">태블릿 카메라로 QR 코드를 찍거나, 「학생으로 참여하기」에서 코드를 넣어요.</p>
      <button className="my-3 rounded-2xl border-[3px] border-wood-dark bg-white p-3" onClick={() => setBig(true)} aria-label="QR 코드 크게 보기">
        <QRCodeSVG value={url} size={220} marginSize={1} fgColor="#233d5b" />
      </button>
      <div className="font-display text-sm text-wood">참여 코드</div>
      <div className="font-display text-5xl tracking-[0.25em] text-wood-dark">{v.room.code}</div>
      <div className="mt-2 flex w-full items-center gap-1 rounded-xl bg-white/70 px-2 py-1">
        <span className="min-w-0 flex-1 truncate text-sm">{url}</span>
        <button
          className="btn btn-paper btn-sm"
          onClick={() => {
            if (!navigator.clipboard) return toast("이 브라우저에서는 복사할 수 없어요. 주소를 직접 적어 주세요.", "bad");
            navigator.clipboard.writeText(url).then(
              () => toast("주소를 복사했어요.", "good"),
              () => toast("복사하지 못했어요. 주소를 직접 적어 주세요.", "bad"),
            );
          }}
          aria-label="주소 복사"
        >
          <Copy size={16} />
        </button>
      </div>
      <button className="btn btn-blue btn-sm mt-2" onClick={() => setBig(true)}>
        <Expand size={16} /> 크게 보여 주기
      </button>
      <Modal open={big} onClose={() => setBig(false)} wide>
        <div className="flex flex-col items-center gap-3 py-2 text-center">
          <h2 className="text-3xl">{v.room.name}</h2>
          <QRCodeSVG value={url} size={Math.max(160, Math.min(520, typeof window !== "undefined" ? window.innerHeight - 260 : 400))} marginSize={2} fgColor="#233d5b" />
          <div className="font-display text-7xl tracking-[0.25em]">{v.room.code}</div>
          <div className="text-lg">{url}</div>
        </div>
      </Modal>
    </section>
  );
}
