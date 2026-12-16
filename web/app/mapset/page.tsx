"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { EditorFrame, EditorWidthGate } from "@/components/editor3d/EditorWorkspace";
import { MapSetEditor } from "@/components/mapset/MapSetEditor";
import { mapsetApi } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { usePoll } from "@/lib/usePoll";

function Legacy({ id, entry }: { id: number; entry: number }) {
  const router = useRouter();
  const { data, error } = usePoll(() => mapsetApi.get(id), 30000, [id]);
  useEffect(() => {
    if (!data) return;
    const floor = data.entries.find(e => e.id === entry)?.floor_id;
    router.replace(`/mapset/?id=${id}${floor ? "&floor=" + floor : ""}`);
  }, [data, id, entry, router]);
  return error ? <p role="alert">{error}</p> : <Loading />;
}

function validPositiveId(value: string): boolean {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

function MapSetPage() {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const edit = params.get("edit");
  const back = () => router.push("/mapsets/");
  if (!validPositiveId(id)) {
    return <p role="alert" className="error">{t("editor3d.mapset.invalidId")}</p>;
  }
  if (edit) return <Legacy id={Number(id)} entry={Number(edit)} />;
  return (
    <EditorWidthGate onBack={back}>
      <MapSetEditor key={id} id={Number(id)} initialFloor={params.get("floor")} onBack={back} />
    </EditorWidthGate>
  );
}

function Loading() {
  const t = useT();
  return <EditorFrame><p className="editor-empty" role="status">{t("generic.loading")}</p></EditorFrame>;
}

export default function MapSetRoute() {
  return <Suspense fallback={<Loading />}><MapSetPage /></Suspense>;
}
