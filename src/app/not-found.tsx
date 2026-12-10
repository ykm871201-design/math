import Link from "next/link";
import { Animal } from "@/components/art/Animal";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <div className="parchment flex max-w-md flex-col items-center gap-3 rounded-3xl p-6 text-center">
        <Animal id="fox" size={96} mood="wow" />
        <h1 className="font-display text-3xl">길을 잃었어요</h1>
        <p className="text-wood">찾는 화면이 없어요. 주소를 다시 확인하거나 처음 화면으로 돌아가요.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Link href="/" className="btn btn-gold">
            처음으로
          </Link>
          <Link href="/join" className="btn btn-paper">
            참여 코드 넣기
          </Link>
        </div>
      </div>
    </main>
  );
}
