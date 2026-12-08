import { WinterBackdrop } from "@/components/art/Scenery";
import { ClientOnly, Spinner } from "@/components/ui/kit";
import { PracticeGame } from "./PracticeGame";

export default function PracticePage() {
  return (
    <WinterBackdrop snow={false}>
      <ClientOnly fallback={<Spinner />}>
        <PracticeGame />
      </ClientOnly>
    </WinterBackdrop>
  );
}
