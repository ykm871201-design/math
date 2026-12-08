import { Suspense } from "react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { Spinner } from "@/components/ui/kit";
import { RoomClient } from "../RoomClient";

export default function ResultsPage({ params }: PageProps<"/teacher/room/[id]/results">) {
  return (
    <WinterBackdrop snow={false}>
      <Suspense fallback={<Spinner />}>
        <RoomClient params={params} view="results" />
      </Suspense>
    </WinterBackdrop>
  );
}
