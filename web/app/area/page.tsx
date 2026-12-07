"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Editor3D } from "@/components/editor3d/Editor3D";
import { EditorFrame, EditorWidthGate } from "@/components/editor3d/EditorWorkspace";
import { api, mapsetApi, type AreaMapSet } from "@/lib/api";
import Link from "@/lib/Link";
import { useT } from "@/lib/i18n";
import { usePoll, useSharedPoll } from "@/lib/usePoll";

function AreaEditor({ id, onBack }: { id: string; onBack(): void }) {
  const { data: me } = usePoll(api.me, 60000);
  const { data: health } = useSharedPoll(api.health, 10000);
  const [calVersion, setCalVersion] = useState<number | null>(null);
  const [membership, setMembership] = useState<AreaMapSet | null>(null);
  const t = useT();

  useEffect(() => {
    let current = true;
    api.versions().then(
      (all) => {
        if (current) setCalVersion(all.find((v) => v.area_id === id && v.status === "published")?.id ?? null);
      },
      () => { if (current) setCalVersion(null); },
    );
    mapsetApi.areaMapSet(id).then(
      (group) => { if (current) setMembership(group); },
      () => { if (current) setMembership(null); },
    );
    return () => { current = false; };
  }, [id]);

  const admin = !!me?.is_admin;
  const calibrationHref = admin && calVersion !== null ? `/calibration/?version=${calVersion}` : null;
  const servedVersion = health?.area_id === id ? health.map_version : null;
  return <Editor3D areaId={id} canEdit={admin} servedVersion={servedVersion} calibrationHref={calibrationHref} onBack={onBack}
    mapSetBanner={membership && <p className="shrink-0 max-w-[25rem] rounded bg-accent px-2 py-1 text-xs leading-tight">
      {t("editor3d.mapset.areaBanner", { name: membership.name })}{" "}
      <Link className="font-medium underline" href={`/mapset/?id=${membership.id}`}>{t("editor3d.mapset.openEditor")}</Link>
    </p>} />;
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
