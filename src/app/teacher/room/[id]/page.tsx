import { Suspense } from "react";
import { WinterBackdrop } from "@/components/art/Scenery";
import { Spinner } from "@/components/ui/kit";
import { RoomClient } from "./RoomClient";

export default function TeacherRoomPage({ params }: PageProps<"/teacher/room/[id]">) {
  return (
    <WinterBackdrop snow={false}>
      <Suspense fallback={<Spinner />}>
        <RoomClient params={params} view="dashboard" />
      </Suspense>
    </WinterBackdrop>
  );
}
