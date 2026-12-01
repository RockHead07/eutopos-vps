import { useT } from "@/lib/i18n";

/** Panel foto scan terdekat dari titik yang diklik di viewport, dengan arah kamera dari header `x-heading-deg`. */
export function PhotoPanel({ photo, error }: {
  photo: { url: string; heading: string | null } | null;
  error: string | null;
}) {
  const t = useT();
  return (
    <aside aria-label={t("area.scanPhoto")} className="min-w-0 space-y-3 rounded-md border border-border p-3">
      <h2 className="text-sm font-semibold">{t("area.scanPhoto")}</h2>
      {error && <p role="alert" className="error text-xs">{error}</p>}
      {photo ? <>
        <img src={photo.url} alt={t("area.scanPhotoAlt")} className="w-full rounded-md" />
        {photo.heading && <p className="text-xs text-muted-foreground">
          {t("area.cameraFacing", { heading: photo.heading })}
        </p>}
      </> : !error && <p className="text-xs text-muted-foreground">{t("area.clickMapSeePhoto")}</p>}
    </aside>
  );
}
