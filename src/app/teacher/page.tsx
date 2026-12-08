import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { ClientOnly, Spinner } from "@/components/ui/kit";
import { TeacherHome } from "./TeacherHome";

export default function TeacherPage() {
  return (
    <WinterBackdrop>
      <main className="mx-auto max-w-4xl px-4 py-6">
        <div className="mb-4 flex items-center gap-3">
          <Link href="/" className="btn btn-paper btn-sm">
            <ArrowLeft size={20} /> 처음으로
          </Link>
          <h1 className="wood wood-sign text-2xl sm:text-3xl">선생님 공간</h1>
        </div>
        <ClientOnly fallback={<Spinner />}>
          <TeacherHome />
        </ClientOnly>
      </main>
    </WinterBackdrop>
  );
}
