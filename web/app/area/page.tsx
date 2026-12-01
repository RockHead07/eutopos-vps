"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Editor3D } from "@/components/editor3d/Editor3D";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import Link from "@/lib/Link";
import { PageHead } from "@/lib/PageHead";
import { usePoll } from "@/lib/usePoll";

function AreaPage() {
  const id = useSearchParams().get("id") ?? "";
  const { data: me } = usePoll(api.me, 60000);
  const admin = !!me?.is_admin;
  const t = useT();
  const [calVersion, setCalVersion] = useState<number | null>(null); // versi terbit, untuk tautan kalibrasi

  useEffect(() => {
    if (!id) return;
    api.versions().then(
      (all) => setCalVersion(all.find((v) => v.area_id === id && v.status === "published")?.id ?? null),
      () => setCalVersion(null),
    );
  }, [id]);

  if (!id) return <p className="error">{t("area.noAreaSelected")}</p>;

  return (
    <>
      <PageHead
        crumbs={[{ label: t("nav.mapVersions"), href: "/maps/" }, { label: id }]}
        title={t("area.pageTitle", { id })}
      >
        <p className="text-xs text-muted-foreground mt-1">
          {t("area.pageDesc")}
          {admin && calVersion !== null && (
            <>
              {" "}
              <Link className="underline" href={`/calibration/?version=${calVersion}`}>
                {t("cal.openArea")}
              </Link>
            </>
          )}
        </p>
      </PageHead>
      <Editor3D key={id} areaId={id} canEdit={admin} />
    </>
  );
}

function AreaFallback() {
  const t = useT();
  return <p className="muted">{t("generic.loading")}</p>;
}

export default function AreaRoute() {
  // useSearchParams wajib di dalam Suspense pada static export (tanpa ini next build gagal).
  return (
    <Suspense fallback={<AreaFallback />}>
      <AreaPage />
    </Suspense>
  );
}
