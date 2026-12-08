import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { JoinCode } from "./JoinCode";

export default function JoinPage() {
  return (
    <WinterBackdrop>
      <main className="mx-auto flex min-h-dvh max-w-lg flex-col items-center px-4 py-6">
        <div className="mb-6 flex w-full items-center gap-3">
          <Link href="/" className="btn btn-paper btn-sm">
            <ArrowLeft size={20} /> 처음으로
          </Link>
          <h1 className="wood wood-sign text-2xl">학생으로 참여하기</h1>
        </div>
        <JoinCode />
      </main>
    </WinterBackdrop>
  );
}
