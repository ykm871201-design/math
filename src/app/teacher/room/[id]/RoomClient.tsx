"use client";

import { use } from "react";
import { ClientOnly, ConfigMissing, Spinner } from "@/components/ui/kit";
import { Dashboard } from "@/components/teacher/Dashboard";
import { DisplayBoard } from "@/components/teacher/DisplayBoard";
import { Results } from "@/components/teacher/Results";
import { isSupabaseConfigured } from "@/lib/supabase/client";

export function RoomClient({ params, view }: { params: Promise<{ id: string }>; view: "dashboard" | "display" | "results" }) {
  const { id } = use(params);
  return (
    <ClientOnly fallback={<Spinner />}>
      {!isSupabaseConfigured ? (
        <div className="p-6">
          <ConfigMissing />
        </div>
      ) : view === "dashboard" ? (
        <Dashboard roomId={id} />
      ) : view === "display" ? (
        <DisplayBoard roomId={id} />
      ) : (
        <Results roomId={id} />
      )}
    </ClientOnly>
  );
}
