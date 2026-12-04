"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Editor3D } from "@/components/editor3d/Editor3D";
import { EditorFrame, EditorWidthGate } from "@/components/editor3d/EditorWorkspace";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { usePoll, useSharedPoll } from "@/lib/usePoll";

function AreaEditor({ id, onBack }: { id: string; onBack(): void }) {
  const { data: me } = usePoll(api.me, 60000);
  const { data: health } = useSharedPoll(api.health, 10000);
  const [calVersion, setCalVersion] = useState<number | null>(null);

  useEffect(() => {
    let current = true;
    api.versions().then(
      (all) => {
        if (current) setCalVersion(all.find((v) => v.area_id === id && v.status === "published")?.id ?? null);
      },
      () => { if (current) setCalVersion(null); },
    );
    return () => { current = false; };
  }, [id]);

  const admin = !!me?.is_admin;
  const calibrationHref = admin && calVersion !== null ? `/calibration/?version=${calVersion}` : null;
  const servedVersion = health?.area_id === id ? health.map_version : null;
  return <Editor3D areaId={id} canEdit={admin} servedVersion={servedVersion} calibrationHref={calibrationHref} onBack={onBack} />;
}

function AreaPage() {
  const id = useSearchParams().get("id") ?? "";
  const router = useRouter();
  const t = useT();
  const back = () => router.push("/maps/");
  if (!id) return <p className="error">{t("area.noAreaSelected")}</p>;
  return (
    <EditorWidthGate onBack={back}>
      <AreaEditor key={id} id={id} onBack={back} />
    </EditorWidthGate>
  );
}

function AreaFallback() {
  const t = useT();
  return <EditorFrame><p className="editor-empty" role="status">{t("generic.loading")}</p></EditorFrame>;
}

export default function AreaRoute() {
  // useSearchParams perlu Suspense agar halaman bisa diekspor statis.
  return <Suspense fallback={<AreaFallback />}><AreaPage /></Suspense>;
}
