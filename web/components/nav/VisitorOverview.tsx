"use client";

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "@/app/nav/overview.module.css";
import { Button } from "@/components/ui/button";
import { Icon } from "@/lib/Icon";
import { LOCALES, useLocale, useT, type TranslationKey } from "@/lib/i18n";
import type { NavModel, NavTarget } from "@/lib/navcore/navModel";
import {
  type Action,
  type Lists,
  catalog,
  isEphemeralTarget,
  persistentLists,
  readLists,
  resolveTargets,
  searchTargets,
  updateLists,
  writeLists,
} from "@/lib/navcore/overview";
import {
  type ActivePanels,
  type PanelMarker,
  resolvePanelPop,
  stripHistoryPanel,
} from "@/lib/navcore/overviewFlow";
import { DestinationCard } from "./DestinationCard";

type Tab = "home" | "saved" | "assistant" | "settings";
type HistoryWithNav = Record<string, unknown> & { __eutoposNav?: PanelMarker };

export type VisitorOverviewProps = {
  model: NavModel;
  target: NavTarget | null;
  onTarget: (target: NavTarget | null) => void;
  children: ReactNode;
};

function readHistoryPanel(): PanelMarker | null {
  try {
    const state = window.history.state as HistoryWithNav | null;
    const marker = state?.__eutoposNav;
    if (marker && (marker.panel === "featured" || marker.panel === "detail") && typeof marker.seq === "number") {
      return marker;
    }
  } catch {}
  return null;
}

function pushHistoryPanel(panel: "featured" | "detail", seq: number) {
  try {
    const prev = stripHistoryPanel(window.history.state);
    const next: HistoryWithNav = { ...prev, __eutoposNav: { panel, seq } };
    window.history.pushState(next, "", window.location.href);
  } catch {}
}

function replaceHistoryBase() {
  try {
    window.history.replaceState(stripHistoryPanel(window.history.state), "", window.location.href);
  } catch {}
}

export function VisitorOverview({ model, target, onTarget, children }: VisitorOverviewProps) {
  const t = useT();
  const { locale, setLocale } = useLocale();

  const [tab, setTab] = useState<Tab>("home");
  const [homeQuery, setHomeQuery] = useState("");
  const [homeCategory, setHomeCategory] = useState<string | null>(null);
  const [showAllFeatured, setShowAllFeatured] = useState(false);

  const [assistantQuery, setAssistantQuery] = useState("");
  const [assistantCategory, setAssistantCategory] = useState<string | null>(null);
  const [assistantFloorId, setAssistantFloorId] = useState<string | null>(null);

  const [lists, setLists] = useState<Lists>({ saved: [], recent: [] });
  const listsRef = useRef<Lists>({ saved: [], recent: [] });
  const ephemeralKeysRef = useRef<Set<string>>(new Set());
  const [storageTemporary, setStorageTemporary] = useState(false);
  const [ephemeralNotice, setEphemeralNotice] = useState(false);

  const [confirmClear, setConfirmClear] = useState(false);
  const [historyCleared, setHistoryCleared] = useState(false);

  const seqRef = useRef(0);
  const activePanelsRef = useRef<ActivePanels>({ featuredSeq: null, detailSeq: null });
  const targetRef = useRef<NavTarget | null>(target);
  targetRef.current = target;
  const showAllFeaturedRef = useRef(showAllFeatured);
  showAllFeaturedRef.current = showAllFeatured;

  const detailReturnRef = useRef<{ scrollY: number; trigger: HTMLElement | null }>({ scrollY: 0, trigger: null });
  const featuredReturnRef = useRef<{ scrollY: number; trigger: HTMLElement | null }>({ scrollY: 0, trigger: null });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const featuredHeadingRef = useRef<HTMLHeadingElement>(null);

  // Baca penyimpanan lokal dan bersihkan marker history usang setelah mount (tanpa ubah URL/state Next).
  useEffect(() => {
    const initial = readLists(() => window.localStorage);
    listsRef.current = initial.lists;
    setLists(initial.lists);
    setStorageTemporary(initial.temporary);

    const existing = readHistoryPanel();
    seqRef.current = Math.max(Date.now(), (existing?.seq ?? 0) + 1);
    if (existing !== null) {
      replaceHistoryBase();
    }
  }, []);

  const restoreFocusAndScroll = useCallback((savedReturn: { scrollY: number; trigger: HTMLElement | null }, fallbackHeading: HTMLHeadingElement | null) => {
    requestAnimationFrame(() => {
      window.scrollTo(0, savedReturn.scrollY);
      const trigger = savedReturn.trigger;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      } else {
        fallbackHeading?.focus();
      }
    });
  }, []);

  // Sinkronkan tombol Back/Forward browser terhadap panel aktif sesi ini saja.
  useEffect(() => {
    const onPopState = () => {
      const marker = readHistoryPanel();
      const res = resolvePanelPop(marker, activePanelsRef.current);
      activePanelsRef.current = res.next;
      if (res.replaceStale) {
        replaceHistoryBase();
      }
      if (res.closeDetail && targetRef.current !== null) {
        onTarget(null);
      }
      if (res.closeFeatured && showAllFeaturedRef.current) {
        setShowAllFeatured(false);
      }
      if (res.closeDetail) {
        restoreFocusAndScroll(
          detailReturnRef.current,
          res.next.featuredSeq !== null ? featuredHeadingRef.current : headingRef.current,
        );
      } else if (res.closeFeatured) {
        restoreFocusAndScroll(featuredReturnRef.current, headingRef.current);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [onTarget, restoreFocusAndScroll]);

  const cat = useMemo(() => catalog(model), [model]);
  const floorLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const floor of model.floors) map.set(floor.floorId, floor.label);
    return map;
  }, [model.floors]);

  const savedSet = useMemo(() => new Set(lists.saved), [lists.saved]);
  const savedTargets = useMemo(() => resolveTargets(lists.saved, cat.all), [lists.saved, cat.all]);
  const recentTargets = useMemo(() => resolveTargets(lists.recent, cat.all), [lists.recent, cat.all]);

  const isFilteringHome = homeQuery.trim().length > 0 || homeCategory !== null;
  const homeFiltered = useMemo(
    () => (isFilteringHome ? searchTargets(cat.all, { query: homeQuery, category: homeCategory, floorId: null }) : cat.all),
    [cat.all, homeCategory, homeQuery, isFilteringHome],
  );

  const assistantResults = useMemo(
    () => searchTargets(cat.all, { query: assistantQuery, category: assistantCategory, floorId: assistantFloorId }),
    [assistantCategory, assistantFloorId, assistantQuery, cat.all],
  );

  const commitAction = useCallback((action: Action, item?: NavTarget) => {
    if (item && isEphemeralTarget(item)) {
      ephemeralKeysRef.current.add(item.key);
      setEphemeralNotice(true);
    }
    const next = updateLists(listsRef.current, action);
    listsRef.current = next;
    setLists(next);
    const toPersist = persistentLists(next, ephemeralKeysRef.current);
    const ok = writeLists(() => window.localStorage, toPersist);
    if (!ok) setStorageTemporary(true);
  }, []);

  const openDetail = useCallback((item: NavTarget, trigger: HTMLElement | null) => {
    detailReturnRef.current = { scrollY: window.scrollY, trigger };
    commitAction({ type: "open", key: item.key }, item);
    setHistoryCleared(false);
    seqRef.current += 1;
    const seq = seqRef.current;
    activePanelsRef.current = { ...activePanelsRef.current, detailSeq: seq };
    pushHistoryPanel("detail", seq);
    onTarget(item);
    window.scrollTo(0, 0);
  }, [commitAction, onTarget]);

  const openAllFeatured = useCallback((trigger: HTMLElement | null) => {
    featuredReturnRef.current = { scrollY: window.scrollY, trigger };
    seqRef.current += 1;
    const seq = seqRef.current;
    activePanelsRef.current = { featuredSeq: seq, detailSeq: null };
    pushHistoryPanel("featured", seq);
    setShowAllFeatured(true);
    window.scrollTo(0, 0);
  }, []);

  const backFromDetail = useCallback(() => {
    const marker = readHistoryPanel();
    const activeDetail = activePanelsRef.current.detailSeq;
    if (marker?.panel === "detail" && activeDetail !== null && marker.seq === activeDetail) {
      window.history.back();
      return;
    }
    activePanelsRef.current = { ...activePanelsRef.current, detailSeq: null };
    onTarget(null);
    restoreFocusAndScroll(
      detailReturnRef.current,
      showAllFeaturedRef.current ? featuredHeadingRef.current : headingRef.current,
    );
  }, [onTarget, restoreFocusAndScroll]);

  const backFromFeatured = useCallback(() => {
    const marker = readHistoryPanel();
    const activeFeatured = activePanelsRef.current.featuredSeq;
    if (marker?.panel === "featured" && activeFeatured !== null && marker.seq === activeFeatured) {
      window.history.back();
      return;
    }
    activePanelsRef.current = { featuredSeq: null, detailSeq: null };
    setShowAllFeatured(false);
    restoreFocusAndScroll(featuredReturnRef.current, headingRef.current);
  }, [restoreFocusAndScroll]);

  const toggleSave = useCallback((item: NavTarget) => {
    commitAction({ type: "toggle", key: item.key }, item);
  }, [commitAction]);

  const groupByFloor = useCallback((targets: NavTarget[]) => {
    const byFloor = new Map<string, NavTarget[]>();
    for (const item of targets) {
      const arr = byFloor.get(item.floorId) ?? [];
      arr.push(item);
      byFloor.set(item.floorId, arr);
    }
    return model.floors
      .map(floor => ({ floor, targets: byFloor.get(floor.floorId) ?? [] }))
      .filter(group => group.targets.length > 0);
  }, [model.floors]);

  const renderRowList = (items: NavTarget[], showFloorInMeta: boolean) => (
    <ul className={styles.rowList}>
      {items.map(item => {
        const floorLabel = floorLabelMap.get(item.floorId) ?? "";
        const categoryLabel = item.category ? t(`editor3d.mapset.cat.${item.category}` as TranslationKey) : "";
        const metaParts = [categoryLabel, showFloorInMeta ? floorLabel : ""].filter(Boolean);
        const isSaved = savedSet.has(item.key);
        return (
          <li key={item.key} className={styles.rowItem}>
            <button
              type="button"
              className={styles.rowOpen}
              onClick={e => openDetail(item, e.currentTarget)}
            >
              <span className={styles.rowName}>{item.label}</span>
              {metaParts.length > 0 && <span className={styles.rowMeta}>{metaParts.join(" · ")}</span>}
            </button>
            <button
              type="button"
              className={styles.rowSave}
              aria-pressed={isSaved}
              aria-label={t(isSaved ? "arNav.overview.unsave" : "arNav.overview.save", { name: item.label })}
              onClick={() => toggleSave(item)}
            >
              <span className={styles.saveGlyph} aria-hidden="true">{isSaved ? "★" : "☆"}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );

  const renderGroupedDirectory = (items: NavTarget[]) => {
    const groups = groupByFloor(items);
    const showFloorHeader = model.floors.length > 1 || groups.some(g => g.floor.label.length > 0);
    return (
      <div className={styles.section}>
        {groups.map(({ floor, targets }) => (
          <div key={floor.floorId} className={styles.floorGroup}>
            {showFloorHeader && floor.label && <h3 className={styles.floorHeading}>{floor.label}</h3>}
            {renderRowList(targets, false)}
          </div>
        ))}
      </div>
    );
  };

  const renderCategoryChips = (selected: string | null, onSelect: (cat: string | null) => void) => {
    if (cat.categories.length === 0) return null;
    return (
      <div className={styles.chips} role="group" aria-label={t("editor3d.mapset.category")}>
        <button
          type="button"
          className={styles.chip}
          aria-pressed={selected === null}
          onClick={() => onSelect(null)}
        >
          {t("arNav.overview.allCategories")}
        </button>
        {cat.categories.map(category => (
          <button
            key={category}
            type="button"
            className={styles.chip}
            aria-pressed={selected === category}
            onClick={() => onSelect(selected === category ? null : category)}
          >
            {t(`editor3d.mapset.cat.${category}` as TranslationKey)}
          </button>
        ))}
      </div>
    );
  };

  const detailFloorLabel = target ? floorLabelMap.get(target.floorId) ?? "" : "";
  const detailCategoryLabel = target?.category
    ? t(`editor3d.mapset.cat.${target.category}` as TranslationKey)
    : "";
  const targetSaved = target ? savedSet.has(target.key) : false;
  const targetEphemeral = target ? isEphemeralTarget(target) : false;

  const directoryHidden = target !== null;

  return (
    <>
      {target !== null && (
        <div className={styles.detailShell}>
          <div className={styles.panelHeader}>
            <button type="button" className={styles.backBtn} onClick={backFromDetail}>
              <span className={styles.backGlyph} aria-hidden="true">←</span>
              <span>{t("arNav.overview.back")}</span>
            </button>
            <button
              type="button"
              className={styles.saveBtn}
              aria-pressed={targetSaved}
              aria-label={t(targetSaved ? "arNav.overview.unsave" : "arNav.overview.save", { name: target.label })}
              onClick={() => toggleSave(target)}
            >
              <span className={styles.saveGlyph} aria-hidden="true">{targetSaved ? "★" : "☆"}</span>
            </button>
          </div>

          <section className={styles.detailCard}>
            <h1 className={styles.detailTitle}>{target.label}</h1>
            {(detailCategoryLabel || detailFloorLabel) && (
              <div className={styles.detailMetaList}>
                {detailCategoryLabel && <span className={styles.catTag}>{detailCategoryLabel}</span>}
                {detailFloorLabel && (
                  <span className={styles.detailPill}>
                    {t("arNav.overview.destinationFloor", { floor: detailFloorLabel })}
                  </span>
                )}
              </div>
            )}
            {target.aliases && target.aliases.length > 0 && (
              <p className={styles.detailAliases}>
                {t("arNav.overview.aliases", { aliases: target.aliases.join(", ") })}
              </p>
            )}
          </section>

          {targetEphemeral && (
            <p className={styles.noticeBanner} role="status">{t("arNav.overview.ephemeralNotice")}</p>
          )}
          {storageTemporary && (
            <p className={styles.noticeBanner} role="status">{t("arNav.overview.temporary")}</p>
          )}

          {children}
        </div>
      )}

      {/* State direktori dipertahankan tetap terpasang saat detail terbuka. */}
      <div className={styles.shell} hidden={directoryHidden} aria-hidden={directoryHidden || undefined}>
        {storageTemporary && (
          <p className={styles.noticeBanner} role="status">{t("arNav.overview.temporary")}</p>
        )}
        {ephemeralNotice && (
          <p className={styles.noticeBanner} role="status">{t("arNav.overview.ephemeralNotice")}</p>
        )}

        {tab === "home" && showAllFeatured && (
          <section className={styles.section}>
            <div className={styles.panelHeader}>
              <button type="button" className={styles.backBtn} onClick={backFromFeatured}>
                <span className={styles.backGlyph} aria-hidden="true">←</span>
                <span>{t("arNav.overview.back")}</span>
              </button>
            </div>
            <h1 ref={featuredHeadingRef} tabIndex={-1} className={styles.heroTitle}>
              {t("arNav.overview.allFeaturedTitle")}
            </h1>
            <div className={styles.cardGrid}>
              {cat.featured.map(item => (
                <DestinationCard
                  key={item.key}
                  target={item}
                  floorLabel={floorLabelMap.get(item.floorId) ?? ""}
                  saved={savedSet.has(item.key)}
                  onOpen={() => openDetail(item, document.activeElement as HTMLElement | null)}
                  onToggle={() => toggleSave(item)}
                />
              ))}
            </div>
          </section>
        )}

        {tab === "home" && !showAllFeatured && (
          <>
            <div className={styles.searchWrap}>
              <span className={styles.searchIcon} aria-hidden="true"><Icon name="search" /></span>
              <input
                type="search"
                className={styles.searchInput}
                value={homeQuery}
                onChange={e => setHomeQuery(e.target.value)}
                placeholder={t("arNav.overview.search")}
                aria-label={t("arNav.overview.search")}
              />
              {homeQuery.length > 0 && (
                <button
                  type="button"
                  className={styles.clearBtn}
                  aria-label={t("arNav.overview.clearSearch")}
                  onClick={() => setHomeQuery("")}
                >
                  <span className={styles.clearGlyph} aria-hidden="true">×</span>
                </button>
              )}
            </div>

            <h1 ref={headingRef} tabIndex={-1} className={styles.heroTitle}>
              {t("arNav.overview.heading")}
            </h1>

            {renderCategoryChips(homeCategory, setHomeCategory)}

            {cat.all.length === 0 ? (
              <div className={styles.emptyBox} role="status">
                <p>{t("arNav.overview.emptyDirectory")}</p>
              </div>
            ) : isFilteringHome ? (
              <section className={styles.section}>
                <h2 className={styles.sectionTitle}>{t("arNav.overview.searchResults")}</h2>
                {homeFiltered.length === 0 ? (
                  <div className={styles.emptyBox} role="status">
                    <p>{t("arNav.overview.noResults")}</p>
                    <Button
                      type="button"
                      variant="outline"
                      className={styles.touchBtn}
                      onClick={() => {
                        setHomeQuery("");
                        setHomeCategory(null);
                      }}
                    >
                      {t("arNav.overview.resetFilters")}
                    </Button>
                  </div>
                ) : (
                  renderGroupedDirectory(homeFiltered)
                )}
              </section>
            ) : (
              <>
                {cat.featured.length > 0 && (
                  <section className={styles.section}>
                    <div className={styles.sectionHead}>
                      <h2 className={styles.sectionTitle}>{t("arNav.overview.featured")}</h2>
                      {cat.featured.length > 4 && (
                        <button
                          type="button"
                          className={styles.linkBtn}
                          onClick={e => openAllFeatured(e.currentTarget)}
                        >
                          {t("arNav.overview.seeAll")}
                        </button>
                      )}
                    </div>
                    <div className={styles.cardGrid}>
                      {cat.featured.slice(0, 4).map(item => (
                        <DestinationCard
                          key={item.key}
                          target={item}
                          floorLabel={floorLabelMap.get(item.floorId) ?? ""}
                          saved={savedSet.has(item.key)}
                          onOpen={() => openDetail(item, document.activeElement as HTMLElement | null)}
                          onToggle={() => toggleSave(item)}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {recentTargets.length > 0 && (
                  <section className={styles.section}>
                    <h2 className={styles.sectionTitle}>{t("arNav.overview.recent")}</h2>
                    {renderRowList(recentTargets, true)}
                  </section>
                )}

                <section className={styles.section}>
                  <h2 className={styles.sectionTitle}>{t("arNav.overview.allDestinations")}</h2>
                  {renderGroupedDirectory(cat.all)}
                </section>
              </>
            )}
          </>
        )}

        {tab === "saved" && (
          <section className={styles.section}>
            <h1 ref={headingRef} tabIndex={-1} className={styles.heroTitle}>
              {t("arNav.overview.savedTitle")}
            </h1>
            {savedTargets.length === 0 ? (
              <div className={styles.emptyBox} role="status">
                <p>{t("arNav.overview.savedEmpty")}</p>
              </div>
            ) : (
              renderRowList(savedTargets, true)
            )}
          </section>
        )}

        {tab === "assistant" && (
          <section className={styles.section}>
            <h1 ref={headingRef} tabIndex={-1} className={styles.heroTitle}>
              {t("arNav.overview.assistantTitle")}
            </h1>
            <p className={styles.sectionDesc}>{t("arNav.overview.assistantDesc")}</p>

            <div className={styles.searchWrap}>
              <span className={styles.searchIcon} aria-hidden="true"><Icon name="search" /></span>
              <input
                type="search"
                className={styles.searchInput}
                value={assistantQuery}
                onChange={e => setAssistantQuery(e.target.value)}
                placeholder={t("arNav.overview.search")}
                aria-label={t("arNav.overview.search")}
              />
              {assistantQuery.length > 0 && (
                <button
                  type="button"
                  className={styles.clearBtn}
                  aria-label={t("arNav.overview.clearSearch")}
                  onClick={() => setAssistantQuery("")}
                >
                  <span className={styles.clearGlyph} aria-hidden="true">×</span>
                </button>
              )}
            </div>

            {renderCategoryChips(assistantCategory, setAssistantCategory)}

            {model.floors.length > 1 && (
              <label className={styles.fieldLabel}>
                <span>{t("arNav.overview.destinationFloorFilter")}</span>
                <select
                  className={styles.selectField}
                  value={assistantFloorId ?? ""}
                  onChange={e => setAssistantFloorId(e.target.value || null)}
                >
                  <option value="">{t("arNav.overview.allFloors")}</option>
                  {model.floors.map(floor => (
                    <option key={floor.floorId} value={floor.floorId}>{floor.label}</option>
                  ))}
                </select>
              </label>
            )}

            {cat.all.length === 0 ? (
              <div className={styles.emptyBox} role="status">
                <p>{t("arNav.overview.emptyDirectory")}</p>
              </div>
            ) : assistantResults.length === 0 ? (
              <div className={styles.emptyBox} role="status">
                <p>{t("arNav.overview.noResults")}</p>
                <Button
                  type="button"
                  variant="outline"
                  className={styles.touchBtn}
                  onClick={() => {
                    setAssistantQuery("");
                    setAssistantCategory(null);
                    setAssistantFloorId(null);
                  }}
                >
                  {t("arNav.overview.resetFilters")}
                </Button>
              </div>
            ) : (
              renderGroupedDirectory(assistantResults)
            )}
          </section>
        )}

        {tab === "settings" && (
          <section className={styles.section}>
            <h1 ref={headingRef} tabIndex={-1} className={styles.heroTitle}>
              {t("arNav.overview.settingsTitle")}
            </h1>

            <div className={styles.settingsCard}>
              <h2 className={styles.sectionTitle}>{t("arNav.overview.language")}</h2>
              <p className={styles.sectionDesc}>{t("arNav.overview.languageNote")}</p>
              <div className={styles.localeGroup} role="group" aria-label={t("arNav.overview.language")}>
                {LOCALES.map(item => (
                  <Button
                    key={item.id}
                    type="button"
                    variant={locale === item.id ? "default" : "outline"}
                    className={styles.localeBtn}
                    aria-pressed={locale === item.id}
                    onClick={() => setLocale(item.id)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className={styles.settingsCard}>
              <h2 className={styles.sectionTitle}>{t("arNav.overview.historySection")}</h2>
              <p className={styles.sectionDesc}>{t("arNav.overview.historyNote")}</p>
              {!confirmClear ? (
                <div>
                  <Button
                    type="button"
                    variant="outline"
                    className={styles.touchBtn}
                    disabled={lists.recent.length === 0}
                    onClick={() => {
                      setConfirmClear(true);
                      setHistoryCleared(false);
                    }}
                  >
                    {t("arNav.overview.clearHistory")}
                  </Button>
                </div>
              ) : (
                <div className={styles.confirmBox} role="alertdialog" aria-label={t("arNav.overview.clearHistory")}>
                  <p>{t("arNav.overview.clearHistoryConfirm")}</p>
                  <div className={styles.confirmActions}>
                    <Button
                      type="button"
                      variant="destructive"
                      className={styles.touchBtn}
                      onClick={() => {
                        commitAction({ type: "clearRecent" });
                        setConfirmClear(false);
                        setHistoryCleared(true);
                      }}
                    >
                      {t("arNav.overview.confirmClear")}
                    </Button>
                    <Button type="button" variant="outline" className={styles.touchBtn} onClick={() => setConfirmClear(false)}>
                      {t("arNav.overview.cancelClear")}
                    </Button>
                  </div>
                </div>
              )}
              {historyCleared && (
                <p className={styles.statusBanner} role="status">{t("arNav.overview.historyCleared")}</p>
              )}
            </div>
          </section>
        )}
      </div>

      {!directoryHidden && (
        <div className={styles.bottomNavWrap}>
          <nav className={styles.bottomNav} aria-label={t("arNav.overview.navAria")}>
            {([
              { id: "home" as const, label: "arNav.overview.home" as const, icon: "overview" as string | null },
              { id: "saved" as const, label: "arNav.overview.saved" as const, icon: "active-map" as string | null },
              { id: "assistant" as const, label: "arNav.overview.assistant" as const, icon: "search" as string | null },
              { id: "settings" as const, label: "arNav.overview.settings" as const, icon: null },
            ]).map(item => {
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={styles.navBtn}
                  aria-current={active ? "page" : undefined}
                  onClick={() => {
                    setTab(item.id);
                    if (item.id !== "home" && showAllFeaturedRef.current) {
                      activePanelsRef.current = { featuredSeq: null, detailSeq: null };
                      setShowAllFeatured(false);
                      if (readHistoryPanel()?.panel === "featured") replaceHistoryBase();
                    }
                    setConfirmClear(false);
                  }}
                >
                  {item.icon && <Icon name={item.icon} />}
                  <span>{t(item.label)}</span>
                </button>
              );
            })}
          </nav>
        </div>
      )}
    </>
  );
}
