"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { EditorFrame, EditorWidthGate } from "@/components/editor3d/EditorWorkspace";
import { MapSetEditor } from "@/components/mapset/MapSetEditor";
import { MapSetMemberEditor } from "@/components/mapset/MapSetMemberEditor";
import { useT } from "@/lib/i18n";
import Link from "@/lib/Link";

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
  if (edit !== null && edit !== "") {
    const backToLayout = () => router.push(`/mapset/?id=${id}`);
    if (!validPositiveId(edit)) {
      return (
        <EditorFrame>
          <div className="editor-empty">
            <p role="alert" className="error">{t("editor3d.mapset.memberNotFound")}</p>
            <Link className="font-medium underline" href={`/mapset/?id=${id}`}>
              {t("editor3d.mapset.layoutLink")}
            </Link>
          </div>
        </EditorFrame>
      );
    }
    return (
      <EditorWidthGate onBack={backToLayout}>
        <MapSetMemberEditor key={`${id}:${edit}`} mapSetId={Number(id)} entryId={Number(edit)} onBack={backToLayout} />
      </EditorWidthGate>
    );
  }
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
