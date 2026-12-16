"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Editor3D } from "@/components/editor3d/Editor3D";
import { EditorFrame, EditorWidthGate } from "@/components/editor3d/EditorWorkspace";
import { api, mapsetApi, type AreaMapSet, type Version } from "@/lib/api";
import Link from "@/lib/Link";
import { useT } from "@/lib/i18n";
import { usePoll, useSharedPoll } from "@/lib/usePoll";

function AreaEditor({ id, onBack }: { id: string; onBack(): void }) {
  const { data: me } = usePoll(api.me, 60000);
  const { data: health } = useSharedPoll(api.health, 10000);
  const [published, setPublished] = useState<Pick<Version, "id" | "version"> | null>(null);
  const router = useRouter();
  const [membership, setMembership] = useState<AreaMapSet | null>();
  const [error, setError] = useState("");
  const t = useT();

  useEffect(() => {
    let current = true;
    api.versions().then(
      (all) => {
        if (current) setPublished(all.find((v) => v.area_id === id && v.status === "published") ?? null);
      },
      () => { if (current) setPublished(null); },
    );
    mapsetApi.areaMapSet(id).then(
      (group) => {
        if (!current) return;
        if (group?.managed) router.replace(`/mapset/?id=${group.id}${group.floor_id ? "&floor=" + group.floor_id : ""}`);
        else setMembership(group);
      },
      e => { if (current) setError(e.message); },
    );
    return () => { current = false; };
  }, [id, router]);

  if (error) return <EditorFrame><p className="editor-empty" role="alert">{error}</p></EditorFrame>;
  if (membership === undefined) return <AreaFallback />;

  const admin = !!me?.is_admin;
  const calibrationHref = admin && published ? `/calibration/?version=${published.id}` : null;
  const servedVersion = health?.area_id === id ? health.map_version : published?.version ?? null;
  return <Editor3D areaId={id} canEdit={admin} servedVersion={servedVersion} calibrationHref={calibrationHref} onBack={onBack}
    mapSetBanner={membership && <p className="max-w-[25rem] rounded bg-accent px-2 py-1 text-xs leading-tight [overflow-wrap:anywhere]">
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
