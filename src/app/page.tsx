import Link from "next/link";
import { BookOpen, Dumbbell, GraduationCap, Settings, Users } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { Potion } from "@/components/art/Potion";
import { Cabin, Lantern, WinterBackdrop } from "@/components/art/Scenery";

const MENU = [
  { href: "/join", label: "학생으로 참여하기", icon: Users, cls: "btn-gold btn-lg" },
  { href: "/teacher", label: "선생님으로 시작하기", icon: GraduationCap, cls: "btn-blue btn-lg" },
  { href: "/practice", label: "혼자 연습하기", icon: Dumbbell, cls: "btn-green btn-lg" },
];

export default function Home() {
  return (
    <WinterBackdrop>
      <main className="mx-auto flex min-h-dvh max-w-6xl flex-col items-center justify-center gap-6 px-4 py-8 lg:flex-row lg:gap-12">
        <section className="flex flex-col items-center text-center">
          <div className="relative">
            <Lantern size={34} className="absolute -left-10 top-2 hidden sm:block" />
            <Lantern size={34} className="absolute -right-10 top-2 hidden sm:block" />
            <h1 className="wood wood-sign px-8 py-4 text-3xl leading-snug sm:text-5xl">
              눈보라 산장의
              <br />
              <span className="text-gold">물약 대작전</span>
            </h1>
          </div>
          <p className="parchment mt-4 rounded-full px-6 py-2 font-display text-xl text-wood-dark sm:text-2xl">양이 같은 카드, 모아! 모아!</p>
          <div className="relative mt-4 w-[min(92vw,460px)]">
            <Cabin className="w-full drop-shadow-xl" />
            <div className="absolute -bottom-2 left-0 flex w-full justify-between px-2">
              <Animal id="fox" size={96} mood="happy" className="animate-float" />
              <Potion seed="menu-a" size={44} className="mt-8" />
              <Animal id="rabbit" size={88} className="animate-float [animation-delay:-1s]" />
              <Potion seed="menu-q" size={40} className="mt-9" />
              <Animal id="bear" size={96} mood="happy" className="animate-float [animation-delay:-2s]" />
            </div>
          </div>
          <p className="relative mt-6 max-w-md rounded-2xl bg-night-dark/70 px-4 py-2 text-sm text-parchment">
            눈보라에 갇힌 숲속 친구들! 들이(L·mL)와 무게(kg·g) 계산으로 내 물약을 찾고, 같은 양의 물약 카드를 모아 산장으로 돌아가요.
          </p>
        </section>

        <nav className="flex w-full max-w-sm flex-col gap-4" aria-label="주 메뉴">
          {MENU.map(({ href, label, icon: Icon, cls }) => (
            <Link key={href} href={href} className={`btn ${cls} w-full`}>
              <Icon size={28} />
              {label}
            </Link>
          ))}
          <div className="grid grid-cols-2 gap-4">
            <Link href="/guide" className="btn btn-wood w-full">
              <BookOpen size={22} /> 게임 방법
            </Link>
            <Link href="/settings" className="btn btn-wood w-full">
              <Settings size={22} /> 설정
            </Link>
          </div>
          <p className="text-center text-xs text-parchment/70">3학년 2학기 수학 5단원 · 들이와 무게</p>
        </nav>
      </main>
    </WinterBackdrop>
  );
}
