import Link from "next/link";
import { ArrowLeft, Calculator, Gift, Handshake, PartyPopper, Search, Shield, Swords } from "lucide-react";
import { Animal } from "@/components/art/Animal";
import { RpsIcon } from "@/components/art/Rps";
import { WinterBackdrop } from "@/components/art/Scenery";
import { PotionCard } from "@/components/game/PotionCard";
import { ANIMALS } from "@/lib/game/characters";

const STEPS = [
  { icon: Calculator, title: "① 계산 카드 풀기", body: "내 계산 카드의 들이(L·mL) 또는 무게(kg·g) 덧셈·뺄셈을 풀어요. 답이 바로 내가 모아야 할 물약의 양이에요. 틀려도 괜찮아요! 다시 풀 수 있고, 여러 번 틀리면 힌트가 열려요." },
  { icon: Search, title: "② 친구 만나기", body: "「친구 만나기」를 누르면 대결할 친구를 찾아 줘요. 친구가 없으면 컴퓨터 동물 친구가 와요." },
  { icon: Swords, title: "③ 가위바위보", body: "정해진 시간 안에 가위·바위·보 중 하나를 골라요. 비기면 다시 해요. 시간이 지나면 자동으로 골라져요." },
  { icon: Handshake, title: "④ 카드 바꾸기", body: "이긴 친구는 먼저 단위 바꾸기 문제(예: 3 kg 200 g은 몇 g?)를 맞혀야 해요. 맞히면 상대 카드가 보이고, 가져올 카드 1장과 줄 카드 1장을 골라 바꿔요. 진 친구는 카드를 고를 수 없어요. 바꾸지 않아도 돼요." },
  { icon: PartyPopper, title: "⑤ 미션 완료", body: "내 계산 결과와 같은 양의 카드를 선생님이 정한 수(2~5장, 기본 5장)만큼 모두 모으면 「미션 완료」를 눌러요. 서버가 확인하면 산장으로 돌아가요!" },
];

export default function GuidePage() {
  return (
    <WinterBackdrop snow={false}>
      <main className="mx-auto max-w-5xl px-4 py-6">
        <div className="mb-4 flex items-center gap-3">
          <Link href="/" className="btn btn-paper btn-sm">
            <ArrowLeft size={20} /> 처음으로
          </Link>
          <h1 className="wood wood-sign text-2xl sm:text-3xl">게임 방법</h1>
        </div>

        <section className="parchment mb-5 rounded-3xl p-5">
          <h2 className="mb-2 text-2xl">이야기</h2>
          <p className="leading-relaxed">
            눈보라가 몰아치는 겨울 숲. 숲속 동물 친구들이 산장으로 돌아가려면 <b>따뜻한 물약</b>이 필요해요. 물약 카드에는 들이가 적혀 있는데,
            <b> 1 L 800 mL</b>처럼 적힌 카드도 있고 <b>1800 mL</b>처럼 적힌 카드도 있어요. 두 카드는 들이가 같아요! 무게 카드도 있어요. <b>1 kg 800 g</b>과 <b>1800 g</b>은 무게가 같아요.
            내 계산 결과와 같은 양의 물약 카드를 모두(기본 5장) 모아 산장으로 돌아가요. 단, 숫자가 같아도 mL 카드와 g 카드는 다른 카드예요.
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-4">
            <PotionCard card={{ id: "guide-a", text: "1 L 800 mL" }} />
            <span className="font-display text-4xl text-wood">=</span>
            <PotionCard card={{ id: "guide-b", text: "1800 mL" }} />
            <div className="rounded-2xl bg-white/70 p-3 font-display text-xl">
              1 L = 1000 mL
              <br />
              1 L 800 mL = 1000 mL + 800 mL
              <br />= 1800 mL
            </div>
            <PotionCard card={{ id: "guide-c", text: "1 kg 800 g" }} />
            <span className="font-display text-4xl text-wood">=</span>
            <PotionCard card={{ id: "guide-d", text: "1800 g" }} />
            <div className="rounded-2xl bg-white/70 p-3 font-display text-xl">1 kg = 1000 g</div>
          </div>
        </section>

        <section className="mb-5 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {STEPS.map(({ icon: Icon, title, body }) => (
            <div key={title} className="parchment rounded-3xl p-4">
              <h3 className="mb-1 flex items-center gap-2 text-xl">
                <Icon className="text-wood" /> {title}
              </h3>
              <p className="text-[15px] leading-relaxed">{body}</p>
            </div>
          ))}
          <div className="parchment flex items-center justify-center gap-2 rounded-3xl p-4">
            <RpsIcon choice="scissors" size={64} />
            <RpsIcon choice="rock" size={64} />
            <RpsIcon choice="paper" size={64} />
          </div>
        </section>

        <section className="mb-5 grid gap-4 md:grid-cols-2">
          <div className="parchment rounded-3xl p-4">
            <h3 className="mb-1 flex items-center gap-2 text-xl">
              <Shield className="text-wood" /> 카드 보호
            </h3>
            <p className="text-[15px] leading-relaxed">
              내 계산 결과와 같은 양의 카드를 찾았다면 1장만 보호할 수 있어요. 보호한 카드는 친구가 가져갈 수 없고, 나도 줄 수 없어요.
              가위바위보 중에는 보호 카드를 바꿀 수 없어요.
            </p>
          </div>
          <div className="parchment rounded-3xl p-4">
            <h3 className="mb-1 flex items-center gap-2 text-xl">
              <Gift className="text-wood" /> 보급 상자
            </h3>
            <p className="text-[15px] leading-relaxed">
              여러 번 지거나 오래 바꾸지 못하면 보급 상자가 열려요. 단위 바꾸기 문제를 맞히면 카드 3장 중에서 내 계산 결과와 같은 카드를 골라 가져올 수 있어요.
            </p>
          </div>
        </section>

        <section className="parchment rounded-3xl p-5">
          <h2 className="mb-3 text-2xl">숲속 동물 친구들</h2>
          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6">
            {ANIMALS.map((a) => (
              <li key={a.id} className="flex flex-col items-center rounded-2xl bg-white/60 p-2">
                <Animal id={a.id} size={84} />
                <span className="font-display">{a.name}</span>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </WinterBackdrop>
  );
}
