import { Suspense } from "react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { Spinner } from "@/components/ui/kit";
import { PlayEntry } from "@/components/student/PlayEntry";

export default function PlayPage({ params }: PageProps<"/play/[code]">) {
  return (
    <WinterBackdrop snow={false}>
      <Suspense fallback={<Spinner />}>
        <PlayEntry params={params} />
      </Suspense>
    </WinterBackdrop>
  );
}
