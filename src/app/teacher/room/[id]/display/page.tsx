import { Suspense } from "react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { Spinner } from "@/components/ui/kit";
import { RoomClient } from "../RoomClient";

export default function DisplayPage({ params }: PageProps<"/teacher/room/[id]/display">) {
  return (
    <WinterBackdrop>
      <Suspense fallback={<Spinner />}>
        <RoomClient params={params} view="display" />
      </Suspense>
    </WinterBackdrop>
  );
}
