"use client";

import styles from "@/app/nav/overview.module.css";
import { useT, type TranslationKey } from "@/lib/i18n";
import type { NavTarget } from "@/lib/navcore/navModel";

export type DestinationCardProps = {
  target: NavTarget;
  floorLabel: string;
  saved: boolean;
  onOpen: () => void;
  onToggle: () => void;
};

export function DestinationCard({ target, floorLabel, saved, onOpen, onToggle }: DestinationCardProps) {
  const t = useT();
  const categoryLabel = target.category
    ? t(`editor3d.mapset.cat.${target.category}` as TranslationKey)
    : "";

  return (
    <article className={styles.card}>
      <div className={styles.cardTop}>
        {categoryLabel ? (
          <span className={styles.catTag}>{categoryLabel}</span>
        ) : (
          <span className={styles.catTagEmpty} aria-hidden="true" />
        )}
        <button
          type="button"
          className={styles.saveBtn}
          aria-pressed={saved}
          aria-label={t(saved ? "arNav.overview.unsave" : "arNav.overview.save", { name: target.label })}
          onClick={onToggle}
        >
          <span className={styles.saveGlyph} aria-hidden="true">{saved ? "★" : "☆"}</span>
        </button>
      </div>

      <div className={styles.cardBody}>
        <h3 className={styles.cardName}>{target.label}</h3>
        {floorLabel && <p className={styles.cardFloor}>{floorLabel}</p>}
      </div>

      <button type="button" className={styles.cardAction} onClick={onOpen}>
        {t("arNav.overview.details")}
      </button>
    </article>
  );
}
