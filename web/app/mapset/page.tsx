"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { EditorFrame, EditorWidthGate } from "@/components/editor3d/EditorWorkspace";
import { MapSetEditor } from "@/components/mapset/MapSetEditor";
import { useT } from "@/lib/i18n";

function MapSetPage() {
  const t = useT();
  const router = useRouter();
  const id = useSearchParams().get("id") ?? "";
  const back = () => router.push("/mapsets/");
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
    return <p role="alert" className="error">{t("editor3d.mapset.invalidId")}</p>;
  }
  return (
    <EditorWidthGate onBack={back}>
      <MapSetEditor key={id} id={Number(id)} onBack={back} />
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
