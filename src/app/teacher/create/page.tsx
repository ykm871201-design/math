import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { ClientOnly, Spinner } from "@/components/ui/kit";
import { CreateRoom } from "./CreateRoom";

export default function CreatePage() {
  return (
    <WinterBackdrop snow={false}>
      <main className="mx-auto max-w-3xl px-4 py-6">
        <div className="mb-4 flex items-center gap-3">
          <Link href="/teacher" className="btn btn-paper btn-sm">
            <ArrowLeft size={20} /> 뒤로
          </Link>
          <h1 className="wood wood-sign text-2xl sm:text-3xl">새 게임방 만들기</h1>
        </div>
        <ClientOnly fallback={<Spinner />}>
          <CreateRoom />
        </ClientOnly>
      </main>
    </WinterBackdrop>
  );
}
