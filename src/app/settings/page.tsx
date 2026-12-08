import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { SettingsPanel } from "./SettingsPanel";

export default function SettingsPage() {
  return (
    <WinterBackdrop>
      <main className="mx-auto max-w-xl px-4 py-6">
        <div className="mb-4 flex items-center gap-3">
          <Link href="/" className="btn btn-paper btn-sm">
            <ArrowLeft size={20} /> 처음으로
          </Link>
          <h1 className="wood wood-sign text-2xl sm:text-3xl">설정</h1>
        </div>
        <SettingsPanel />
      </main>
    </WinterBackdrop>
  );
}
