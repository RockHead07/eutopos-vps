import { Camera } from "lucide-react";
import { useFormatNumber, useT, type TranslationKey } from "@/lib/i18n";

/** Panel foto scan terdekat, dengan arah kamera dari header x-heading-deg. */
export function PhotoPanel({ photo, error }: {
  photo: { url: string; heading: number | null } | null;
  error: TranslationKey | null;
}) {
  const t = useT();
  const format = useFormatNumber();
  return (
    <aside className="editor-panel-content" aria-label={t("editor3d.ui.photo")}>
      <h2 className="editor-panel-heading"><Camera aria-hidden="true" />{t("editor3d.ui.photo")}</h2>
      <div className="editor-form">
        {error && <p role="alert" className="editor-panel-error">{t(error)}</p>}
        {photo ? (
          <>
            <img src={photo.url} alt={t("area.scanPhotoAlt")} className="editor-scan-photo" />
            {photo.heading !== null && <p className="text-muted-foreground">{t("area.cameraFacing", { heading: format(photo.heading, 1) })}</p>}
          </>
        ) : !error && <p className="text-muted-foreground">{t("area.clickMapSeePhoto")}</p>}
      </div>
    </aside>
  );
}
